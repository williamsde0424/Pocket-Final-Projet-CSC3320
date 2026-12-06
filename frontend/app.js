const API_BASE = "/api";
const CACHE_KEY = "pocket_db_items_cache_v2";
const META_CACHE_KEY = "pocket_db_meta_cache_v2";
const QUEUE_KEY = "pocket_pending_ops_v2";

const UPC_CATALOG = {
  "884116333420": {
    name: "Dell 27-inch 4K Monitor",
    category: "Electronics",
    color: "Black",
    description: "Resolved via UPC sync."
  },
  "019425272133": {
    name: "USB-C Thunderbolt Dock",
    category: "Electronics",
    color: "Black",
    description: "Desktop docking station."
  },
  "045496590086": {
    name: "Mechanical Keyboard",
    category: "Electronics",
    color: "White",
    description: "Wireless mechanical keyboard."
  },
  "012345678905": {
    name: "HDMI 2.1 Braided Cable",
    category: "Electronics",
    color: "Black",
    description: "Display cable."
  }
};

let state = {
  isOnline: navigator.onLine,
  isSyncing: false,
  bannerDismissedNotice: false,
  activeScreen: "home",
  expandedLocation: null,
  selectedItemId: null,
  quickUpdateItemId: null,
  items: [],
  allItems: [],
  locations: [],
  categories: [],
  pendingQueue: loadQueue(),
  lastSearchTiming: null,
  searchMetrics: []
};

let nameSearchDebounceTimer = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeImageUrl(url) {
  const trimmed = String(url ?? "").trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("data:image/")
  ) {
    return trimmed;
  }
  return "";
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, val) {
  localStorage.setItem(key, JSON.stringify(val));
}

function loadQueue() {
  return readJson(QUEUE_KEY, []);
}

function saveQueue() {
  writeJson(QUEUE_KEY, state.pendingQueue);
}

function recordSearchTiming(endpointLabel, durationMs, resultCount, source) {
  const entry = {
    endpoint: endpointLabel,
    durationMs: Number(durationMs.toFixed(2)),
    resultCount,
    source,
    timestamp: new Date().toISOString()
  };
  state.lastSearchTiming = entry;
  state.searchMetrics.push(entry);
  if (state.searchMetrics.length > 50) {
    state.searchMetrics.shift();
  }
  console.log("[Pocket Search Timing]", entry);
  updateSearchTimingDisplay();
}

function ensureSearchTimingElement() {
  const searchScreen = document.getElementById("screen-search");
  const resultsList = document.getElementById("search-results-list");
  if (!searchScreen || !resultsList) return null;

  let timingEl = document.getElementById("search-timing-readout");
  if (!timingEl) {
    timingEl = document.createElement("div");
    timingEl.id = "search-timing-readout";
    timingEl.style.fontSize = "0.76rem";
    timingEl.style.color = "#475569";
    timingEl.style.padding = "4px 6px";
    timingEl.style.background = "#f1f5f9";
    timingEl.style.borderRadius = "4px";
    timingEl.textContent = "Search time: -- ms";
    searchScreen.insertBefore(timingEl, resultsList);
  }
  return timingEl;
}

function updateSearchTimingDisplay() {
  const timingEl = ensureSearchTimingElement();
  if (!timingEl) return;

  if (!state.lastSearchTiming) {
    timingEl.textContent = "Search time: -- ms";
    return;
  }

  const { durationMs, endpoint, resultCount, source } = state.lastSearchTiming;
  timingEl.textContent = `Search time: ${durationMs} ms · ${endpoint} (${source}, ${resultCount} shown)`;
}

async function fetchAllItemsEndpoint() {
  const start = performance.now();
  const res = await fetch(`${API_BASE}/items`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  const durationMs = performance.now() - start;
  return {
    items: rows.map((row) => ({ ...row, status: "Synced" })),
    durationMs,
    endpoint: "GET /api/items"
  };
}

async function fetchCategoryItemsEndpoint(category) {
  const start = performance.now();
  const res = await fetch(`${API_BASE}/items/category/${encodeURIComponent(category)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  const durationMs = performance.now() - start;
  return {
    items: rows.map((row) => ({ ...row, status: "Synced" })),
    durationMs,
    endpoint: `GET /api/items/category/${category}`
  };
}

async function fetchItemByNameEndpoint(name) {
  const start = performance.now();
  const res = await fetch(`${API_BASE}/items/name/${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  const durationMs = performance.now() - start;
  return {
    items: rows.map((row) => ({ ...row, status: "Synced" })),
    durationMs,
    endpoint: `GET /api/items/name/${name}`
  };
}

async function fetchInventoryFromBackend(categoryFilter = "All") {
  const cachedItems = readJson(CACHE_KEY, []);
  const cachedMeta = readJson(META_CACHE_KEY, { locations: [], categories: [] });
  state.allItems = cachedItems;
  state.items = cachedItems;
  state.locations = cachedMeta.locations || [];
  state.categories = cachedMeta.categories || [];

  if (!state.isOnline) {
    applyQueueOverlays();
    renderCurrentScreen();
    return;
  }

  try {
    const metaPromise = fetch(`${API_BASE}/meta`).then((r) => {
      if (!r.ok) throw new Error(`Meta HTTP ${r.status}`);
      return r.json();
    });

    const itemsPromise =
      categoryFilter && categoryFilter !== "All"
        ? fetchCategoryItemsEndpoint(categoryFilter)
        : fetchAllItemsEndpoint();

    const [itemsResult, dbMeta] = await Promise.all([itemsPromise, metaPromise]);

    if (!categoryFilter || categoryFilter === "All") {
      state.allItems = itemsResult.items;
      writeJson(CACHE_KEY, state.allItems);
    }

    state.items = itemsResult.items;
    state.locations = dbMeta.locations || [];
    state.categories = dbMeta.categories || [];
    writeJson(META_CACHE_KEY, {
      locations: state.locations,
      categories: state.categories
    });

    populateSelectors();
    applyQueueOverlays();
    renderCurrentScreen();
  } catch (err) {
    console.warn("Backend fetch failed; using cached snapshot:", err);
    applyQueueOverlays();
    renderCurrentScreen();
  }
}

async function runSearchWithEndpoints() {
  const rawQuery = document.getElementById("search-query").value.trim();
  const catFilter = document.getElementById("filter-category").value;
  const colorFilter = document.getElementById("filter-color").value;
  const queryLower = rawQuery.toLowerCase();

  let baseItems = [...state.items];
  let endpointUsed = state.isOnline
    ? catFilter && catFilter !== "All"
      ? `GET /api/items/category/${catFilter}`
      : "GET /api/items"
    : "Local Cache";
  let sourceLabel = state.isOnline ? "API" : "Offline Cache";
  let elapsedMs = 0;

  const start = performance.now();

  if (state.isOnline) {
    try {
      if (rawQuery) {
        const nameResult = await fetchItemByNameEndpoint(rawQuery);
        elapsedMs = nameResult.durationMs;
        endpointUsed = nameResult.endpoint;

        if (nameResult.items.length > 0) {
          baseItems = nameResult.items;
          sourceLabel = "Exact Name API";
        } else {
          // Exact match route returns [] for partial queries; query all/category items and filter
          const fallbackResult =
            catFilter && catFilter !== "All"
              ? await fetchCategoryItemsEndpoint(catFilter)
              : await fetchAllItemsEndpoint();
          elapsedMs += fallbackResult.durationMs;
          endpointUsed = `${nameResult.endpoint} -> ${fallbackResult.endpoint}`;
          baseItems = fallbackResult.items;
          sourceLabel = "Partial Match Fallback";
        }
      } else if (catFilter && catFilter !== "All") {
        const catResult = await fetchCategoryItemsEndpoint(catFilter);
        elapsedMs = catResult.durationMs;
        endpointUsed = catResult.endpoint;
        baseItems = catResult.items;
        sourceLabel = "Category API";
      } else {
        const allResult = await fetchAllItemsEndpoint();
        elapsedMs = allResult.durationMs;
        endpointUsed = allResult.endpoint;
        baseItems = allResult.items;
        sourceLabel = "All Items API";
      }
    } catch (err) {
      console.warn("Search endpoint failed; falling back to local items:", err);
      elapsedMs = performance.now() - start;
      baseItems = state.allItems.length > 0 ? [...state.allItems] : [...state.items];
      sourceLabel = "Fallback Cache";
    }
  } else {
    baseItems = state.allItems.length > 0 ? [...state.allItems] : [...state.items];
    elapsedMs = performance.now() - start;
  }

  // Apply pending offline queue overlays on top of retrieved items
  state.items = baseItems;
  applyQueueOverlays();

  const filtered = state.items.filter((item) => {
    const matchesText =
      !queryLower ||
      (item.name || "").toLowerCase().includes(queryLower) ||
      (item.primary_location || "").toLowerCase().includes(queryLower) ||
      (item.sublocation || "").toLowerCase().includes(queryLower) ||
      (item.description || "").toLowerCase().includes(queryLower);

    const matchesCategory =
      !catFilter ||
      catFilter === "All" ||
      !item.category ||
      item.category === catFilter;

    const matchesColor =
      !colorFilter ||
      colorFilter === "All" ||
      (item.color || "").toLowerCase() === colorFilter.toLowerCase();

    return matchesText && matchesCategory && matchesColor;
  });

  renderSearchResultsList(filtered);
  recordSearchTiming(endpointUsed, elapsedMs, filtered.length, sourceLabel);
}

function applyQueueOverlays() {
  for (const op of state.pendingQueue) {
    if (op.type === "CREATE") {
      if (!state.items.some((i) => i.item_id === op.tempId)) {
        state.items.unshift({
          item_id: op.tempId,
          ...op.payload,
          status: "Sync Pending"
        });
      }
    } else if (op.type === "UPDATE") {
      state.items = state.items.map((item) =>
        String(item.item_id) === String(op.id)
          ? { ...item, ...op.payload, status: "Sync Pending" }
          : item
      );
    } else if (op.type === "DELETE") {
      state.items = state.items.filter((item) => String(item.item_id) !== String(op.id));
    }
  }
}

async function createItem(payload) {
  if (state.isOnline) {
    try {
      const res = await fetch(`${API_BASE}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error("Create failed");
      await fetchInventoryFromBackend();
      showToast("Saved to database");
      return;
    } catch {
      // Fallback to queue
    }
  }

  const tempId = `local-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  state.pendingQueue.push({ type: "CREATE", tempId, payload });
  saveQueue();
  applyQueueOverlays();
  renderCurrentScreen();
  showToast("Saved Offline (Sync Pending)");
}

async function updateItem(itemId, payload) {
  if (state.isOnline && !String(itemId).startsWith("local-")) {
    try {
      const res = await fetch(`${API_BASE}/items/${itemId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error("Update failed");
      await fetchInventoryFromBackend();
      showToast("Updated in database");
      return;
    } catch {
      // Fallback to queue
    }
  }

  state.pendingQueue.push({ type: "UPDATE", id: itemId, payload });
  saveQueue();
  applyQueueOverlays();
  renderCurrentScreen();
  showToast("Updated Offline (Sync Pending)");
}

async function deleteItem(itemId) {
  if (state.isOnline && !String(itemId).startsWith("local-")) {
    try {
      const res = await fetch(`${API_BASE}/items/${itemId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      await fetchInventoryFromBackend();
      showToast("Deleted from database");
      return;
    } catch {
      // Fallback to queue
    }
  }

  state.pendingQueue = state.pendingQueue.filter(
    (op) => !(op.type === "CREATE" && op.tempId === itemId)
  );
  state.pendingQueue.push({ type: "DELETE", id: itemId });
  saveQueue();
  applyQueueOverlays();
  renderCurrentScreen();
  showToast("Deleted Offline (Sync Pending)");
}

async function flushQueue() {
  if (!state.isOnline || state.pendingQueue.length === 0) return;

  state.isSyncing = true;
  renderBanners();

  const remaining = [];
  for (const op of state.pendingQueue) {
    try {
      if (op.type === "CREATE") {
        const res = await fetch(`${API_BASE}/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(op.payload)
        });
        if (!res.ok) throw new Error();
      } else if (op.type === "UPDATE" && !String(op.id).startsWith("local-")) {
        const res = await fetch(`${API_BASE}/items/${op.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(op.payload)
        });
        if (!res.ok) throw new Error();
      } else if (op.type === "DELETE" && !String(op.id).startsWith("local-")) {
        const res = await fetch(`${API_BASE}/items/${op.id}`, { method: "DELETE" });
        if (!res.ok) throw new Error();
      }
    } catch {
      remaining.push(op);
    }
  }

  state.pendingQueue = remaining;
  saveQueue();
  state.isSyncing = false;
  state.bannerDismissedNotice = remaining.length === 0;
  await fetchInventoryFromBackend();
  showToast("Synced queued changes");
}

function populateSelectors() {
  const filterCat = document.getElementById("filter-category");
  const prevCat = filterCat.value || "All";
  filterCat.innerHTML =
    `<option value="All">All</option>` +
    state.categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  filterCat.value = [...filterCat.options].some((o) => o.value === prevCat) ? prevCat : "All";

  document.getElementById("category-options").innerHTML = state.categories
    .map((c) => `<option value="${escapeHtml(c)}"></option>`)
    .join("");

  const locNames = [
    ...new Set([
      ...state.locations.map((l) => l.name),
      ...state.items.map((i) => i.primary_location).filter(Boolean)
    ])
  ];

  document.getElementById("location-options").innerHTML = locNames
    .map((n) => `<option value="${escapeHtml(n)}"></option>`)
    .join("");

  document.getElementById("qu-select-location").innerHTML = locNames
    .map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
    .join("");

  const subNames = [
    ...new Set([
      ...state.locations.flatMap((l) => (l.sublocations || []).map((s) => s.name)),
      ...state.items.map((i) => i.sublocation).filter(Boolean)
    ])
  ];

  document.getElementById("sublocation-options").innerHTML = subNames
    .map((s) => `<option value="${escapeHtml(s)}"></option>`)
    .join("");
}

const SCREEN_TITLES = {
  home: "Home",
  search: "Search",
  detail: "Item Detail",
  form: "Add / Edit Item",
  scanner: "Scan Barcode"
};

function navigateTo(screenName) {
  state.activeScreen = screenName;
  document.getElementById("screen-title").textContent = SCREEN_TITLES[screenName] || "Pocket";

  document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
  document.getElementById(`screen-${screenName}`)?.classList.add("active");

  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.target === screenName);
  });

  renderCurrentScreen();
}

function renderCurrentScreen() {
  renderBanners();
  if (state.activeScreen === "home") renderHome();
  if (state.activeScreen === "search") renderSearch();
  if (state.activeScreen === "detail") renderDetail();
}

function renderBanners() {
  const container = document.getElementById("status-banner-area");
  if (state.activeScreen === "scanner") {
    container.innerHTML = "";
    return;
  }

  if (!state.isOnline) {
    container.innerHTML = `<div class="banner banner-offline">⚠️ OFFLINE MODE — changes queued locally.</div>`;
  } else if (state.isSyncing) {
    container.innerHTML = `<div class="banner banner-syncing">🔄 Syncing queued changes to pocket_db...</div>`;
  } else if (state.bannerDismissedNotice) {
    container.innerHTML = `<div class="banner banner-dismissed">Offline banner dismissed · Connected to DB</div>`;
  } else {
    container.innerHTML = "";
  }
}

function renderHome() {
  const container = document.getElementById("location-groups-container");
  const locationNames = [
    ...new Set([
      ...state.locations.map((l) => l.name),
      ...state.items.map((i) => i.primary_location).filter(Boolean)
    ])
  ];

  if (locationNames.length === 0) {
    container.innerHTML = `<p style="text-align:center;color:#64748b;padding:24px;">No locations or items found in database.</p>`;
    return;
  }

  container.innerHTML = locationNames
    .map((loc) => {
      const locItems = state.items.filter((i) => i.primary_location === loc);
      const pendingCount = locItems.filter((i) => i.status === "Sync Pending").length;
      const isExpanded = state.expandedLocation === loc;
      const safeLoc = escapeHtml(loc);

      const subtitle =
        pendingCount > 0
          ? `${locItems.length} item${locItems.length === 1 ? "" : "s"} · Sync Pending (${pendingCount})`
          : `${locItems.length} item${locItems.length === 1 ? "" : "s"} · From DB`;

      const drawerHtml = isExpanded
        ? `<div class="location-items-drawer">
            ${
              locItems.length === 0
                ? `<div class="mini-item-row"><span>No items in ${safeLoc}</span></div>`
                : locItems
                    .map(
                      (item) => `
                  <div class="mini-item-row" data-item-id="${escapeHtml(item.item_id)}">
                    <div>
                      <strong>${escapeHtml(item.name)}</strong>
                      <div style="font-size:0.74rem;color:#475569;">
                        ${item.status === "Sync Pending" ? "☁ Sync Pending" : "✓ Synced"} · ${
                        escapeHtml(item.sublocation || "No sublocation")
                      }
                      </div>
                    </div>
                    <button class="quick-update-link" data-qu-id="${escapeHtml(item.item_id)}">Quick Update</button>
                  </div>`
                    )
                    .join("")
            }
          </div>`
        : "";

      return `
        <div class="location-card ${pendingCount > 0 ? "has-pending" : ""}" data-loc="${safeLoc}">
          <h3>${safeLoc}</h3>
          <p>${escapeHtml(subtitle)}</p>
          ${drawerHtml}
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".location-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const quBtn = e.target.closest("[data-qu-id]");
      if (quBtn) {
        e.stopPropagation();
        openQuickUpdateModal(quBtn.dataset.quId);
        return;
      }

      const itemRow = e.target.closest("[data-item-id]");
      if (itemRow) {
        e.stopPropagation();
        state.selectedItemId = itemRow.dataset.itemId;
        navigateTo("detail");
        return;
      }

      const loc = card.dataset.loc;
      state.expandedLocation = state.expandedLocation === loc ? null : loc;
      renderHome();
    });
  });
}

function renderSearchResultsList(filtered) {
  const list = document.getElementById("search-results-list");
  if (!list) return;

  if (filtered.length === 0) {
    list.innerHTML = `<p style="text-align:center;color:#64748b;padding:20px;">No matching items found.</p>`;
    return;
  }

  list.innerHTML = filtered
    .map((item) => {
      const isPending = item.status === "Sync Pending";
      return `
        <div class="result-card ${isPending ? "sync-pending" : ""}" data-id="${escapeHtml(item.item_id)}">
          <h4>${escapeHtml(item.name)}</h4>
          <div class="result-meta">${escapeHtml(item.primary_location)}${
        item.sublocation ? ` · ${escapeHtml(item.sublocation)}` : ""
      }</div>
          <div class="sync-badge ${isPending ? "pending" : "synced"}">
            ${isPending ? "☁ Sync Pending" : "✓ Synced"}
          </div>
          <div>
            <button class="quick-update-link" data-qu-id="${escapeHtml(item.item_id)}">Quick Update</button>
          </div>
        </div>
      `;
    })
    .join("");

  list.querySelectorAll(".result-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const quBtn = e.target.closest("[data-qu-id]");
      if (quBtn) {
        e.stopPropagation();
        openQuickUpdateModal(quBtn.dataset.quId);
        return;
      }
      state.selectedItemId = card.dataset.id;
      navigateTo("detail");
    });
  });
}

function renderSearch() {
  ensureSearchTimingElement();
  updateSearchTimingDisplay();
  runSearchWithEndpoints();
}

function renderDetail() {
  const container = document.getElementById("detail-content");
  const item =
    state.items.find((i) => String(i.item_id) === String(state.selectedItemId)) || state.items[0];

  if (!item) {
    container.innerHTML = `<p>Item not found.</p>`;
    return;
  }

  const isPending = item.status === "Sync Pending";
  const safeName = escapeHtml(item.name);
  const safeLoc = escapeHtml(item.primary_location);
  const safeSub = escapeHtml(item.sublocation || "None");
  const safeStatus = escapeHtml(item.status || "Synced");
  const safeDesc = item.description ? escapeHtml(item.description) : "";
  const safeImgUrl = sanitizeImageUrl(item.image_url);

  container.innerHTML = `
    <div class="item-photo-box">
      ${
        safeImgUrl
          ? `<img src="${escapeHtml(safeImgUrl)}" alt="${safeName}" />`
          : `<span class="photo-placeholder-lines">${safeName} — photo</span>`
      }
    </div>

    <div class="detail-meta-card ${isPending ? "pending" : ""}">
      <div><strong>Item Name:</strong> ${safeName}</div>
      <div><strong>Primary Location:</strong> ${safeLoc}</div>
      <div><strong>Sublocation:</strong> ${safeSub}</div>
      <div><strong>Status:</strong> ${safeStatus}</div>
      ${safeDesc ? `<div style="margin-top:6px;"><em>${safeDesc}</em></div>` : ""}
    </div>

    <div class="detail-actions">
      <button id="btn-edit-item" class="btn btn-primary">Edit</button>
      <button id="btn-delete-item" class="btn btn-danger">Delete</button>
    </div>

    <div style="margin-top:10px;">
      <button id="btn-detail-quick-update" class="btn btn-outline btn-block">
        Quick Location Update
      </button>
    </div>
  `;

  document.getElementById("btn-edit-item").addEventListener("click", () => openItemForm(item));
  document.getElementById("btn-delete-item").addEventListener("click", async () => {
    await deleteItem(item.item_id);
    navigateTo("home");
  });
  document.getElementById("btn-detail-quick-update").addEventListener("click", () => {
    openQuickUpdateModal(item.item_id);
  });
}

function openItemForm(item = null) {
  populateSelectors();
  document.getElementById("form-item-id").value = item ? item.item_id : "";
  document.getElementById("form-name").value = item ? item.name : "";
  document.getElementById("form-category").value = item?.category || state.categories[0] || "";
  document.getElementById("form-color").value = item?.color || "Black";
  document.getElementById("form-location").value =
    item?.primary_location || state.locations[0]?.name || "Home";
  document.getElementById("form-sublocation").value = item?.sublocation || "";
  document.getElementById("form-description").value = item?.description || "";

  const preview = document.getElementById("form-image-preview");
  const safeImgUrl = item ? sanitizeImageUrl(item.image_url) : "";
  if (safeImgUrl) {
    preview.innerHTML = `<img src="${escapeHtml(safeImgUrl)}" alt="Preview" />`;
    preview.dataset.imageData = safeImgUrl;
    preview.classList.remove("hidden");
  } else {
    preview.innerHTML = "";
    preview.dataset.imageData = "";
    preview.classList.add("hidden");
  }

  navigateTo("form");
}

function openQuickUpdateModal(itemId) {
  const item = state.items.find((i) => String(i.item_id) === String(itemId));
  if (!item) return;

  populateSelectors();
  state.quickUpdateItemId = itemId;
  document.getElementById("qu-item-name").textContent = item.name;
  document.getElementById("qu-select-location").value = item.primary_location;
  document.getElementById("qu-new-location").value = "";
  document.getElementById("quick-update-modal").classList.remove("hidden");
}

function closeQuickUpdateModal() {
  state.quickUpdateItemId = null;
  document.getElementById("quick-update-modal").classList.add("hidden");
}

function showToast(message) {
  const toast = document.getElementById("toast-notification");
  document.getElementById("toast-message").textContent = message;
  toast.classList.remove("hidden");
}

function hideToast() {
  document.getElementById("toast-notification").classList.add("hidden");
}

async function registerBarcodeScan(upcCode) {
  const feedback = document.getElementById("scan-feedback-pill");
  feedback.classList.remove("hidden");
  if (navigator.vibrate) navigator.vibrate(60);

  const hit = UPC_CATALOG[upcCode];
  const resolved = state.isOnline && hit;

  await createItem({
    name: resolved ? hit.name : `Scanned Item (UPC: ${upcCode})`,
    category: resolved ? hit.category : "Electronics",
    color: resolved ? hit.color : "Black",
    primary_location: "Storage Unit",
    sublocation: "Table",
    description: resolved ? hit.description : `UPC ${upcCode} captured offline.`,
    image_url: ""
  });
}

async function toggleConnectivity() {
  state.isOnline = !state.isOnline;
  const pill = document.getElementById("network-toggle");
  const label = document.getElementById("network-label");

  if (state.isOnline) {
    pill.classList.remove("offline");
    pill.classList.add("online");
    label.textContent = "Online (5G)";
    await flushQueue();
    await fetchInventoryFromBackend(document.getElementById("filter-category").value);
  } else {
    pill.classList.remove("online");
    pill.classList.add("offline");
    label.textContent = "Offline";
    state.bannerDismissedNotice = false;
    renderCurrentScreen();
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  document.getElementById("network-toggle").addEventListener("click", toggleConnectivity);
  document.getElementById("window-close-btn").addEventListener("click", () => navigateTo("home"));

  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", async () => {
      const target = tab.dataset.target;
      if (target === "settings") {
        await fetchInventoryFromBackend(document.getElementById("filter-category").value);
        showToast("Refreshed from database");
        return;
      }
      if (target === "form") {
        openItemForm(null);
        return;
      }
      navigateTo(target);
    });
  });

  document.getElementById("home-quick-search").addEventListener("input", (e) => {
    document.getElementById("search-query").value = e.target.value;
    navigateTo("search");
  });

  document.getElementById("btn-add-item-home").addEventListener("click", () => openItemForm(null));
  document.getElementById("btn-scan-barcode-home").addEventListener("click", () => navigateTo("scanner"));
  document.getElementById("fab-scan").addEventListener("click", () => navigateTo("scanner"));

  document.getElementById("search-query").addEventListener("input", () => {
    clearTimeout(nameSearchDebounceTimer);
    nameSearchDebounceTimer = setTimeout(() => {
      runSearchWithEndpoints();
    }, 180);
  });

  document.getElementById("filter-category").addEventListener("change", () => {
    runSearchWithEndpoints();
  });

  document.getElementById("filter-color").addEventListener("change", () => {
    runSearchWithEndpoints();
  });

  document.getElementById("clear-search-btn").addEventListener("click", () => {
    document.getElementById("search-query").value = "";
    runSearchWithEndpoints();
  });

  document.getElementById("form-scan-barcode-btn").addEventListener("click", () => navigateTo("scanner"));

  document.getElementById("form-image-input").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const safeDataUrl = sanitizeImageUrl(reader.result);
      const preview = document.getElementById("form-image-preview");
      if (safeDataUrl) {
        preview.innerHTML = `<img src="${escapeHtml(safeDataUrl)}" alt="Uploaded Preview" />`;
        preview.dataset.imageData = safeDataUrl;
        preview.classList.remove("hidden");
      }
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("item-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("form-item-id").value;
    const preview = document.getElementById("form-image-preview");

    const payload = {
      name: document.getElementById("form-name").value.trim(),
      category: document.getElementById("form-category").value.trim(),
      color: document.getElementById("form-color").value,
      primary_location: document.getElementById("form-location").value.trim() || "Home",
      sublocation: document.getElementById("form-sublocation").value.trim(),
      description: document.getElementById("form-description").value.trim(),
      image_url: preview.dataset.imageData || ""
    };

    if (id) {
      await updateItem(id, payload);
    } else {
      await createItem(payload);
    }

    navigateTo("home");
  });

  document.getElementById("qu-cancel-btn").addEventListener("click", closeQuickUpdateModal);
  document.getElementById("qu-save-btn").addEventListener("click", async () => {
    const customLoc = document.getElementById("qu-new-location").value.trim();
    const selectedLoc = document.getElementById("qu-select-location").value;
    const finalLocation = customLoc || selectedLoc;

    const existing = state.items.find((i) => String(i.item_id) === String(state.quickUpdateItemId));
    const idToUpdate = state.quickUpdateItemId;
    closeQuickUpdateModal();

    if (existing && idToUpdate) {
      await updateItem(idToUpdate, {
        name: existing.name,
        description: existing.description,
        image_url: existing.image_url,
        primary_location: finalLocation,
        sublocation: existing.sublocation
      });
      showToast("Location Updated");
    }
  });

  document.getElementById("toast-close-x").addEventListener("click", hideToast);
  document.getElementById("toast-dismiss-btn").addEventListener("click", hideToast);

  document.getElementById("btn-trigger-scan").addEventListener("click", async () => {
    await registerBarcodeScan("884116333420");
  });

  document.getElementById("btn-scan-batch").addEventListener("click", async () => {
    for (const upc of Object.keys(UPC_CATALOG)) {
      await registerBarcodeScan(upc);
    }
  });

  document.getElementById("btn-exit-scanner").addEventListener("click", () => {
    document.getElementById("scan-feedback-pill").classList.add("hidden");
    state.expandedLocation = "Storage Unit";
    navigateTo("home");
  });

  await fetchInventoryFromBackend();
  navigateTo("home");
});