# Pocket — Personal Possession & Inventory Tracker

**CSC 3320 Database Systems Final Project**  
**Author:** Demarion K. Williams  
**Institution:** Milwaukee School of Engineering (MSOE)  
**Instructor:** Dr. Chibuzo Ukegbu

---

## Project Overview

**Pocket** is a full-stack inventory tracking web application backed by MySQL (`pocket_db`). It allows individuals and shared households to organize personal possessions across primary locations (such as `Home`, `Dorm`, or `Storage Unit`), granular sublocations, and user-defined categories, while supporting fast exact/filtered lookups, offline change queueing, and barcode scan simulation. For full AWS RDS database functionality must be on approve ip address to pass online test.

### Core MVP Features

- **Hierarchical Location Tracking:** Organize items by `primary_location` and optional `sublocation`.
- **Many-to-Many Category Tagging:** Assign and filter items by categories via the `item_category` bridge table.
- **Transactional Item CRUD:** Create, read, update, quick-move, and delete items with MySQL transactions (`BEGIN` / `COMMIT` / `ROLLBACK`) and automatic provisioning of new locations, sublocations, and categories.
- **Offline Queue & Sync:** Queue creates, updates, and deletes in `localStorage` when offline and flush changes to MySQL upon reconnection.
- **Endpoint Latency Readout:** Measures and displays live API response times across `/api/items`, `/api/items/category/:category`, and `/api/items/name/:name`.

---

## Tech Stack

- **Database:** MySQL 8.0 (`pocket_db`) with primary/foreign keys, `UNIQUE` constraints, cascading rules, indexes, and stored-procedure CSV seeding
- **Back End:** Node.js, Express 5 (`server.js`), and `mysql2/promise` (parameterized queries + connection pooling)
- **Front End:** HTML5, CSS3, and Vanilla JavaScript (`index.html`, `styles.css`, `app.js`)
- **Testing:** Node.js built-in test runner (`node:test` + `node:assert/strict` in `api.test.js`)

---

## Repository Structure

```text
Pocket-Final-Projet-CSC3320/
├── README.md
├── backend/
│   ├── package.json
│   ├── package-lock.json
│   └── server.js
├── frontend/
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── database/
│   ├── schema.sql
│   ├── load_mock_inventory.sql
│   └── mock-inventory.csv
├── tests/
│   └── api.test.js
└── docs/
    ├── Final_Report.pdf
    └── ai_evidence/

## Application 

- Database Setup: Initialize MySQL with database/schema.sql and load sample data using database/load_mock_inventory.sql.

- Start Backend: In backend/, set DB_HOST, DB_USER, DB_PASSWORD, and DB_NAME=pocket_db, then run npm start.

- Launch Frontend: Open http://localhost:3000 in your browser to use the inventory dashboard, search filters, and offline sync queue.

- Run Tests: Verify backend routes via node --test api.test.js or test CRUD and offline-to-online sync directly in the UI.