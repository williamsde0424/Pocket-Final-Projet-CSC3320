const path = require('node:path');
const fs = require('node:fs');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
const port = Number(process.env.PORT) || 3000;
const groupId = 1;
const dbHost = process.env.DB_HOST;
if (!dbHost) {
    throw new Error('DB_HOST must be set to the MySQL server hostname');
}
const isLocalDbHost = ['localhost', '127.0.0.1', '::1'].includes(dbHost);
const dbSsl = process.env.DB_SSL === 'true' || Boolean(process.env.PATH_TO_CERT_FILE);

let dbSslOptions;
if (dbSsl) {
    dbSslOptions = { rejectUnauthorized: true };

    if (process.env.PATH_TO_CERT_FILE) {
        const certPath = path.resolve(process.env.PATH_TO_CERT_FILE);
        if (!fs.existsSync(certPath)) {
            throw new Error(`Certificate file not found: ${certPath}`);
        }
        dbSslOptions.ca = fs.readFileSync(certPath);
    }
}

app.use(express.json({ limit: '5mb' }));

const frontendDir = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontendDir));

app.get('/', (req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
});

const pool = mysql.createPool({
    host: dbHost,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'pocket_db',
    allowPublicKeyRetrieval:
        process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true' ||
        (isLocalDbHost && process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL !== 'false'),
    ...(dbSslOptions ? { ssl: dbSslOptions } : {}),
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
});

const itemFields = `
  SELECT i.item_id, i.name, i.description, i.image_url,
         pl.name AS primary_location, s.name AS sublocation
  FROM item AS i
  JOIN primary_location AS pl ON i.loc_id = pl.loc_id
  LEFT JOIN sublocation AS s ON i.sub_id = s.sub_id
`;

function parsePositiveIntId(rawId) {
    if (!/^\d+$/.test(String(rawId || '').trim())) return null;
    const parsed = Number(rawId);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function ensurePrimaryLocation(conn, targetGroupId, locName) {
    const clean = (locName || 'Home').trim() || 'Home';
    const [rows] = await conn.execute(
        'SELECT loc_id FROM primary_location WHERE group_id = ? AND name = ? LIMIT 1',
        [targetGroupId, clean],
    );
    if (rows.length > 0) return rows[0].loc_id;

    try {
        const [ins] = await conn.execute(
            'INSERT INTO primary_location (group_id, name) VALUES (?, ?)',
            [targetGroupId, clean],
        );
        return ins.insertId;
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            const [retryRows] = await conn.execute(
                'SELECT loc_id FROM primary_location WHERE group_id = ? AND name = ? LIMIT 1',
                [targetGroupId, clean],
            );
            if (retryRows.length > 0) return retryRows[0].loc_id;
        }
        throw err;
    }
}

async function ensureSublocation(conn, locId, subName) {
    const clean = (subName || '').trim();
    if (!clean) return null;

    const [rows] = await conn.execute(
        'SELECT sub_id FROM sublocation WHERE loc_id = ? AND name = ? LIMIT 1',
        [locId, clean],
    );
    if (rows.length > 0) return rows[0].sub_id;

    try {
        const [ins] = await conn.execute(
            'INSERT INTO sublocation (loc_id, name) VALUES (?, ?)',
            [locId, clean],
        );
        return ins.insertId;
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            const [retryRows] = await conn.execute(
                'SELECT sub_id FROM sublocation WHERE loc_id = ? AND name = ? LIMIT 1',
                [locId, clean],
            );
            if (retryRows.length > 0) return retryRows[0].sub_id;
        }
        throw err;
    }
}

async function syncCategory(conn, targetGroupId, itemId, categoryName) {
    if (!categoryName || !categoryName.trim()) return;
    const clean = categoryName.trim();

    const [rows] = await conn.execute(
        'SELECT cat_id FROM category WHERE group_id = ? AND name = ? LIMIT 1',
        [targetGroupId, clean],
    );

    let catId;
    if (rows.length > 0) {
        catId = rows[0].cat_id;
    } else {
        try {
            const [ins] = await conn.execute(
                'INSERT INTO category (group_id, name) VALUES (?, ?)',
                [targetGroupId, clean],
            );
            catId = ins.insertId;
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') {
                const [retryRows] = await conn.execute(
                    'SELECT cat_id FROM category WHERE group_id = ? AND name = ? LIMIT 1',
                    [targetGroupId, clean],
                );
                if (retryRows.length > 0) catId = retryRows[0].cat_id;
                else throw err;
            } else {
                throw err;
            }
        }
    }

    await conn.execute('DELETE FROM item_category WHERE item_id = ?', [itemId]);
    await conn.execute(
        'INSERT IGNORE INTO item_category (item_id, cat_id) VALUES (?, ?)',
        [itemId, catId],
    );
}

app.get('/api/meta', async (req, res) => {
    try {
        const [locations] = await pool.execute(
            `SELECT pl.loc_id, pl.name, s.sub_id, s.name AS sublocation_name
             FROM primary_location AS pl
             LEFT JOIN sublocation AS s ON s.loc_id = pl.loc_id
             WHERE pl.group_id = ?
             ORDER BY pl.name, s.name`,
            [groupId],
        );

        const [categories] = await pool.execute(
            'SELECT cat_id, name FROM category WHERE group_id = ? ORDER BY name',
            [groupId],
        );

        const groupedLocations = [];
        const locMap = new Map();
        for (const row of locations) {
            if (!locMap.has(row.loc_id)) {
                const entry = { loc_id: row.loc_id, name: row.name, sublocations: [] };
                locMap.set(row.loc_id, entry);
                groupedLocations.push(entry);
            }
            if (row.sub_id) {
                locMap.get(row.loc_id).sublocations.push({
                    sub_id: row.sub_id,
                    name: row.sublocation_name,
                });
            }
        }

        res.json({
            locations: groupedLocations,
            categories: categories.map((c) => c.name),
        });
    } catch (error) {
        console.error('Failed to retrieve metadata:', error.message);
        res.status(500).json({ error: 'Failed to retrieve metadata' });
    }
});

app.get('/api/items', async (req, res) => {
    try {
        const [items] = await pool.execute(
            `${itemFields} WHERE pl.group_id = ? ORDER BY i.item_id`,
            [groupId],
        );
        res.json(items);
    } catch (error) {
        console.error('Failed to retrieve items:', error.message);
        res.status(500).json({ error: 'Failed to retrieve items' });
    }
});

app.get('/api/items/category/:category', async (req, res) => {
    const category = req.params.category.trim();
    if (!category) {
        return res.status(400).json({ error: 'Category is required' });
    }

    try {
        const [items] = await pool.execute(
            `${itemFields}
       WHERE pl.group_id = ?
         AND EXISTS (
           SELECT 1
           FROM item_category AS ic
           JOIN category AS c ON ic.cat_id = c.cat_id
           WHERE ic.item_id = i.item_id
             AND c.group_id = pl.group_id
             AND c.name = ?
         )
       ORDER BY i.item_id`,
            [groupId, category],
        );
        res.json(items);
    } catch (error) {
        console.error('Failed to retrieve items by category:', error.message);
        res.status(500).json({ error: 'Failed to retrieve items by category' });
    }
});

app.get('/api/items/name/:name', async (req, res) => {
    const name = req.params.name.trim();
    if (!name) {
        return res.status(400).json({ error: 'Item name is required' });
    }

    try {
        const [items] = await pool.execute(
            `${itemFields}
       WHERE pl.group_id = ? AND i.name = ?
       ORDER BY i.item_id`,
            [groupId, name],
        );
        res.json(items);
    } catch (error) {
        console.error('Failed to retrieve items by name:', error.message);
        res.status(500).json({ error: 'Failed to retrieve items by name' });
    }
});

app.post('/api/items', async (req, res) => {
    const { name, description, image_url, primary_location, sublocation, category } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Item name is required' });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const locId = await ensurePrimaryLocation(conn, groupId, primary_location);
        const subId = await ensureSublocation(conn, locId, sublocation);

        const [ins] = await conn.execute(
            'INSERT INTO item (loc_id, sub_id, name, description, image_url) VALUES (?, ?, ?, ?, ?)',
            [locId, subId, name.trim(), description || null, image_url || null],
        );

        await syncCategory(conn, groupId, ins.insertId, category);
        await conn.commit();
        res.status(201).json({ item_id: ins.insertId });
    } catch (error) {
        await conn.rollback();
        console.error('Failed to create item:', error.message);
        res.status(500).json({ error: 'Failed to create item' });
    } finally {
        conn.release();
    }
});

app.put('/api/items/:id', async (req, res) => {
    const itemId = parsePositiveIntId(req.params.id);
    if (!itemId) {
        return res.status(404).json({ error: 'Item not found' });
    }

    const { name, description, image_url, primary_location, sublocation, category } = req.body;
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
        return res.status(400).json({ error: 'Item name is required' });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
            `SELECT i.item_id, i.name, i.description, i.image_url, pl.name AS primary_location, s.name AS sublocation
             FROM item AS i
             JOIN primary_location AS pl ON i.loc_id = pl.loc_id
             LEFT JOIN sublocation AS s ON i.sub_id = s.sub_id
             WHERE i.item_id = ? AND pl.group_id = ?`,
            [itemId, groupId],
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'Item not found' });
        }

        const current = rows[0];
        const nextName = name !== undefined ? name.trim() : current.name;
        const nextDesc = description !== undefined ? description : current.description;
        const nextImg = image_url !== undefined ? image_url : current.image_url;
        const nextLoc = primary_location !== undefined ? primary_location : current.primary_location;
        const nextSub = sublocation !== undefined ? sublocation : current.sublocation;

        const locId = await ensurePrimaryLocation(conn, groupId, nextLoc);
        const subId = await ensureSublocation(conn, locId, nextSub);

        await conn.execute(
            'UPDATE item SET loc_id = ?, sub_id = ?, name = ?, description = ?, image_url = ? WHERE item_id = ?',
            [locId, subId, nextName, nextDesc, nextImg, itemId],
        );

        if (category) {
            await syncCategory(conn, groupId, itemId, category);
        }

        await conn.commit();
        res.json({ item_id: itemId });
    } catch (error) {
        await conn.rollback();
        console.error('Failed to update item:', error.message);
        res.status(500).json({ error: 'Failed to update item' });
    } finally {
        conn.release();
    }
});

app.delete('/api/items/:id', async (req, res) => {
    const itemId = parsePositiveIntId(req.params.id);
    if (!itemId) {
        return res.status(404).json({ error: 'Item not found' });
    }

    try {
        const [result] = await pool.execute(
            `DELETE i FROM item AS i
             JOIN primary_location AS pl ON i.loc_id = pl.loc_id
             WHERE i.item_id = ? AND pl.group_id = ?`,
            [itemId, groupId],
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Item not found' });
        }
        res.json({ deleted: true, item_id: itemId });
    } catch (error) {
        console.error('Failed to delete item:', error.message);
        res.status(500).json({ error: 'Failed to delete item' });
    }
});

app.listen(port, () => {
    console.log(`Inventory API listening on port ${port}`);
});