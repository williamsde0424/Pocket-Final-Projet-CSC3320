const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const RUN_TAG = `TEST_${Date.now()}`;
const createdItemIds = [];

async function api(path, options = {}) {
    const hasBody = options.body !== undefined;
    const res = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers: {
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...(options.headers || {}),
        },
    });
    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    let body = rawText;

    if (contentType.includes('application/json') && rawText.length > 0) {
        try {
            body = JSON.parse(rawText);
        } catch (err) {
            throw new Error(`Invalid JSON from ${path} (HTTP ${res.status}): ${rawText}`);
        }
    }

    return { status: res.status, contentType, body };
}

before(async () => {
    try {
        const res = await fetch(`${BASE_URL}/api/meta`);
        if (!res.ok) {
            throw new Error(`Server responded with HTTP ${res.status}`);
        }
    } catch (err) {
        throw new Error(
            `Cannot reach Pocket API at ${BASE_URL}. Start the server first ("npm start"). Original error: ${err.message}`
        );
    }
});

after(async () => {
    while (createdItemIds.length > 0) {
        const id = createdItemIds.pop();
        await fetch(`${BASE_URL}/api/items/${id}`, { method: 'DELETE' }).catch(() => {});
    }
});

describe('SLICE-1: Metadata & Inventory Retrieval', () => {
    it('TEST-1: GET / serves frontend index.html', async () => {
        const res = await api('/');
        assert.equal(res.status, 200);
        assert.match(res.contentType, /text\/html/);
        assert.match(res.body, /Pocket/i);
    });

    it('TEST-2: GET /api/meta returns grouped locations and categories', async () => {
        const res = await api('/api/meta');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.body.locations));
        assert.ok(Array.isArray(res.body.categories));

        for (const loc of res.body.locations) {
            assert.equal(typeof loc.loc_id, 'number');
            assert.equal(typeof loc.name, 'string');
            assert.ok(Array.isArray(loc.sublocations));
            for (const sub of loc.sublocations) {
                assert.equal(typeof sub.sub_id, 'number');
                assert.equal(typeof sub.name, 'string');
            }
        }

        // Compare case-insensitively to align with typical MySQL *_ci collations
        const expectedOrder = [...res.body.categories].sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: 'base' })
        );
        assert.deepEqual(res.body.categories, expectedOrder);
    });

    it('TEST-3: GET /api/items returns group items ordered by item_id including null sublocations', async () => {
        const itemName = `${RUN_TAG}_NoSubItem`;
        const created = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: itemName,
                primary_location: `${RUN_TAG}_Loc`,
                sublocation: '',
            }),
        });
        assert.equal(created.status, 201);
        createdItemIds.push(created.body.item_id);

        const res = await api('/api/items');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.body));

        for (let i = 1; i < res.body.length; i++) {
            assert.ok(res.body[i - 1].item_id < res.body[i].item_id);
        }

        const found = res.body.find((item) => item.item_id === created.body.item_id);
        assert.ok(found, 'Newly created item without sublocation should be returned');
        assert.equal(found.name, itemName);
        assert.equal(found.sublocation, null);
    });
});

describe('SLICE-2: Category & Name Search Endpoints', () => {
    const targetCategory = `${RUN_TAG}_Cat`;
    const targetName = `${RUN_TAG} Exact Drill`;

    it('TEST-4: GET /api/items/category/:category filters items by category', async () => {
        const created = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: targetName,
                primary_location: 'Home',
                sublocation: 'Garage',
                category: targetCategory,
            }),
        });
        assert.equal(created.status, 201);
        createdItemIds.push(created.body.item_id);

        const res = await api(`/api/items/category/${encodeURIComponent(targetCategory)}`);
        assert.equal(res.status, 200);
        assert.equal(res.body.length, 1);
        assert.equal(res.body[0].item_id, created.body.item_id);
        assert.equal(res.body[0].name, targetName);
    });

    it('TEST-5: GET /api/items/category/:category returns 400 for whitespace-only category', async () => {
        const res = await api('/api/items/category/%20%20%20');
        assert.equal(res.status, 400);
        assert.deepEqual(res.body, { error: 'Category is required' });
    });

    it('TEST-6: GET /api/items/name/:name returns exact matches and [] on partial/unknown names', async () => {
        const exact = await api(`/api/items/name/${encodeURIComponent(targetName)}`);
        assert.equal(exact.status, 200);
        assert.equal(exact.body.length, 1);
        assert.equal(exact.body[0].name, targetName);

        const partial = await api(`/api/items/name/${encodeURIComponent(RUN_TAG)}`);
        assert.equal(partial.status, 200);
        assert.deepEqual(partial.body, []);
    });

    it('TEST-7: GET /api/items/name/:name returns 400 on blank input and resists SQL injection', async () => {
        const blank = await api('/api/items/name/%20%20');
        assert.equal(blank.status, 400);
        assert.deepEqual(blank.body, { error: 'Item name is required' });

        const sqli = await api(`/api/items/name/${encodeURIComponent("' OR '1'='1")}`);
        assert.equal(sqli.status, 200);
        assert.deepEqual(sqli.body, []);
    });
});

describe('SLICE-3: Item Creation, Update & Deletion', () => {
    it('TEST-8: POST /api/items creates item and auto-provisions location, sublocation, and category', async () => {
        const newLoc = `${RUN_TAG}_Storage`;
        const newSub = `${RUN_TAG}_BinA`;
        const newCat = `${RUN_TAG}_Gear`;
        const itemName = `${RUN_TAG}_Tent`;

        const createRes = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: itemName,
                description: '4-person dome tent',
                image_url: 'https://example.com/tent.png',
                primary_location: newLoc,
                sublocation: newSub,
                category: newCat,
            }),
        });
        assert.equal(createRes.status, 201);
        assert.equal(typeof createRes.body.item_id, 'number');
        createdItemIds.push(createRes.body.item_id);

        const metaRes = await api('/api/meta');
        const locEntry = metaRes.body.locations.find((l) => l.name === newLoc);
        assert.ok(locEntry, 'Primary location should be auto-provisioned');
        assert.ok(
            locEntry.sublocations.some((s) => s.name === newSub),
            'Sublocation should be auto-provisioned under primary location'
        );
        assert.ok(metaRes.body.categories.includes(newCat), 'Category should be auto-provisioned');
    });

    it('TEST-9: POST /api/items defaults primary_location to Home and rejects empty name with 400', async () => {
        const badRes = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({ name: '   ', primary_location: 'Dorm' }),
        });
        assert.equal(badRes.status, 400);
        assert.deepEqual(badRes.body, { error: 'Item name is required' });

        const defaultLocName = `${RUN_TAG}_DefaultHomeItem`;
        const okRes = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({ name: defaultLocName }),
        });
        assert.equal(okRes.status, 201);
        createdItemIds.push(okRes.body.item_id);

        const lookup = await api(`/api/items/name/${encodeURIComponent(defaultLocName)}`);
        assert.equal(lookup.status, 200);
        assert.equal(lookup.body.length, 1);
        assert.equal(lookup.body[0].primary_location, 'Home');
    });

    it('TEST-10: PUT /api/items/:id updates provided fields and preserves omitted fields', async () => {
        const origName = `${RUN_TAG}_Router`;
        const created = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: origName,
                description: 'Wi-Fi 6 router',
                primary_location: 'Home',
                sublocation: 'Desk',
                category: `${RUN_TAG}_Electronics`,
            }),
        });
        assert.equal(created.status, 201);
        const id = created.body.item_id;
        createdItemIds.push(id);

        const movedLoc = `${RUN_TAG}_Dorm`;
        const updateRes = await api(`/api/items/${id}`, {
            method: 'PUT',
            body: JSON.stringify({
                primary_location: movedLoc,
                sublocation: 'Closet',
            }),
        });
        assert.equal(updateRes.status, 200);
        assert.deepEqual(updateRes.body, { item_id: id });

        const check = await api(`/api/items/name/${encodeURIComponent(origName)}`);
        assert.equal(check.status, 200);
        assert.equal(check.body.length, 1);
        assert.equal(check.body[0].name, origName);
        assert.equal(check.body[0].description, 'Wi-Fi 6 router');
        assert.equal(check.body[0].primary_location, movedLoc);
        assert.equal(check.body[0].sublocation, 'Closet');
    });

    it('TEST-11: PUT /api/items/:id returns 404 for nonexistent item ID', async () => {
        const res = await api('/api/items/999999999', {
            method: 'PUT',
            body: JSON.stringify({ primary_location: 'Home' }),
        });
        assert.equal(res.status, 404);
        assert.deepEqual(res.body, { error: 'Item not found' });
    });

    it('TEST-12: DELETE /api/items/:id removes existing item and returns 404 on repeat delete', async () => {
        const created = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: `${RUN_TAG}_DisposableItem`,
                primary_location: 'Home',
            }),
        });
        assert.equal(created.status, 201);
        const id = created.body.item_id;

        const del1 = await api(`/api/items/${id}`, { method: 'DELETE' });
        assert.equal(del1.status, 200);
        assert.deepEqual(del1.body, { deleted: true, item_id: id });

        const del2 = await api(`/api/items/${id}`, { method: 'DELETE' });
        assert.equal(del2.status, 404);
        assert.deepEqual(del2.body, { error: 'Item not found' });
    });

    it('TEST-13: PUT /api/items/:id rejects blank name with 400 and invalid ID with 404', async () => {
        const created = await api('/api/items', {
            method: 'POST',
            body: JSON.stringify({
                name: `${RUN_TAG}_ValidateNameItem`,
                primary_location: 'Home',
            }),
        });
        assert.equal(created.status, 201);
        const id = created.body.item_id;
        createdItemIds.push(id);

        const blankNameRes = await api(`/api/items/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ name: '   ' }),
        });
        assert.equal(blankNameRes.status, 400);
        assert.deepEqual(blankNameRes.body, { error: 'Item name is required' });

        const invalidIdRes = await api('/api/items/not-a-valid-id', {
            method: 'PUT',
            body: JSON.stringify({ name: 'Renamed' }),
        });
        assert.equal(invalidIdRes.status, 404);
        assert.deepEqual(invalidIdRes.body, { error: 'Item not found' });
    });
});