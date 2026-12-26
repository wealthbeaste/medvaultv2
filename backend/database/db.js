'use strict';

// ============================================================
// MedVault Database — PostgreSQL
// ============================================================

const { TIMEZONE } = require('../core/localdate');

let pool;

function getPool() {
  if (pool) return pool;

  const { Pool } = require('pg');

  const connStr = process.env.DATABASE_URL || '';

// Let node-postgres handle SSL explicitly
const cleanConn = connStr
  .replace(/[?&]sslmode=[^&]*/gi, '')
  .replace(/[?&]sslrootcert=[^&]*/gi, '')
  .replace(/[?&]sslcert=[^&]*/gi, '')
  .replace(/[?&]sslkey=[^&]*/gi, '')
  .replace(/[?&]$/, '');
  pool = new Pool({
    connectionString: cleanConn,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  });

  // DATE() and CURRENT_DATE follow the session's time zone.
  pool.on('connect', (client) => {
    client.query(`SET TIME ZONE '${TIMEZONE}'`).catch(e => console.error('Time zone not set:', e.message));
  });

  pool.on('error', (err) => {
    console.error('DB pool error:', err.message);
  });

  return pool;
}

async function query(sql, params = []) {
  const p = getPool();
  const result = await p.query(sql, params);

  return {
    rows: result.rows,
    rowCount: result.rowCount,
  };
}

async function runMigrations() {
  console.log('🔄 Running migrations...');

  const stmts = [
    `ALTER ROLE CURRENT_USER SET timezone TO 'Africa/Kampala'`,

    // =========================================================
    // ORGANISATIONS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS organisations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      owner_name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      phone VARCHAR(50) NOT NULL,
      plan VARCHAR(50) NOT NULL DEFAULT 'single',
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // PHARMACIES
    // =========================================================

    `CREATE TABLE IF NOT EXISTS pharmacies (
      id SERIAL PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      address VARCHAR(500),
      phone VARCHAR(50),
      is_head_office BOOLEAN NOT NULL DEFAULT false,
      is_active BOOLEAN NOT NULL DEFAULT true,
      nda_number VARCHAR(100),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // USERS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'staff',
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // SUBSCRIPTIONS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS subscriptions (
      id SERIAL PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      plan VARCHAR(50) NOT NULL DEFAULT 'single',
      branch_count INTEGER NOT NULL DEFAULT 1,
      amount_ugx INTEGER NOT NULL DEFAULT 50000,
      status VARCHAR(50) NOT NULL DEFAULT 'trial',
      trial_ends_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '14 days'),
      next_billing TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // DRUGS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS drugs (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      generic_name VARCHAR(255),
      category VARCHAR(100) DEFAULT 'General',
      quantity INTEGER NOT NULL DEFAULT 0,
      max_quantity INTEGER NOT NULL DEFAULT 0,
      unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      threshold INTEGER NOT NULL DEFAULT 20,
      expiry_date DATE,
      supplier VARCHAR(255),
      barcode VARCHAR(100),
      sku VARCHAR(100),
      requires_rx BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // DRUG BATCHES
    // =========================================================

    `CREATE TABLE IF NOT EXISTS drug_batches (
      id SERIAL PRIMARY KEY,
      drug_id INTEGER NOT NULL REFERENCES drugs(id) ON DELETE CASCADE,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      batch_number VARCHAR(100) NOT NULL,
      expiry_date DATE NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0,
      cost_price NUMERIC(12,2) DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // SALES
    // =========================================================

    `CREATE TABLE IF NOT EXISTS sales (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id),
      receipt_number VARCHAR(50) UNIQUE NOT NULL,
      customer_name VARCHAR(255) DEFAULT 'Walk-in',
      customer_phone VARCHAR(50),
      subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
      discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
      discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      payment_method VARCHAR(50) NOT NULL DEFAULT 'cash',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // SALE ITEMS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS sale_items (
      id SERIAL PRIMARY KEY,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      drug_id INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name VARCHAR(255) NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price NUMERIC(12,2) NOT NULL,
      total_price NUMERIC(12,2) NOT NULL
    )`,

    // =========================================================
    // ORDERS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      customer_name VARCHAR(255) NOT NULL,
      customer_phone VARCHAR(50) NOT NULL,
      delivery_address VARCHAR(500),
      delivery_type VARCHAR(50) DEFAULT 'delivery',
      payment_method VARCHAR(50) DEFAULT 'cash',
      total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      order_status VARCHAR(50) NOT NULL DEFAULT 'pending',
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // ORDER ITEMS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS order_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      drug_id INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name VARCHAR(255) NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price NUMERIC(12,2) NOT NULL
    )`,

    // =========================================================
    // CUSTOMERS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(50),
      email VARCHAR(255),
      notes TEXT,
      total_spent NUMERIC(12,2) NOT NULL DEFAULT 0,
      visit_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // STOCK TRANSFERS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS stock_transfers (
      id SERIAL PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id),
      from_pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id),
      to_pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id),
      drug_id INTEGER NOT NULL REFERENCES drugs(id),
      drug_name VARCHAR(255) NOT NULL,
      quantity INTEGER NOT NULL,
      status VARCHAR(50) NOT NULL DEFAULT 'pending',
      requested_by INTEGER REFERENCES users(id),
      approved_by INTEGER REFERENCES users(id),
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // CREDIT SALES
    // =========================================================

    `CREATE TABLE IF NOT EXISTS credit_sales (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id),
      customer_name VARCHAR(255) NOT NULL,
      customer_phone VARCHAR(50),
      items_description TEXT,
      amount_owed NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      due_date DATE,
      status VARCHAR(50) NOT NULL DEFAULT 'pending',
      notes TEXT,
      last_reminded TIMESTAMPTZ,
      paid_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // INDEXES
    // =========================================================

    `CREATE INDEX IF NOT EXISTS idx_drugs_pharmacy ON drugs(pharmacy_id)`,

    `CREATE INDEX IF NOT EXISTS idx_sales_pharmacy ON sales(pharmacy_id)`,

    `CREATE INDEX IF NOT EXISTS idx_orders_pharmacy ON orders(pharmacy_id)`,

    `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,

    `CREATE INDEX IF NOT EXISTS idx_pharmacies_org ON pharmacies(organisation_id)`,

    `CREATE INDEX IF NOT EXISTS idx_credit_pharmacy ON credit_sales(pharmacy_id)`,

    `CREATE INDEX IF NOT EXISTS idx_credit_status ON credit_sales(status)`,

    `CREATE INDEX IF NOT EXISTS idx_batches_expiry ON drug_batches(expiry_date)`,

    `CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_batch ON drug_batches(drug_id, batch_number)`,

    // Add updated_at to customers if missing (safe to run multiple times)
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,

    // Add notes column to customers if missing
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS notes TEXT`,

    // Add email column to customers if missing
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS email VARCHAR(255)`,
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_class VARCHAR(30) NOT NULL DEFAULT 'retail'`,

    // Add idx for customers
    `CREATE INDEX IF NOT EXISTS idx_customers_pharmacy ON customers(pharmacy_id)`,

    // ── STEP 2: Receipt counter — atomic, race-condition-free receipt numbers ─
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS receipt_counter INTEGER NOT NULL DEFAULT 0`,

    // Back-fill: find the highest sequential number already embedded in any
    // existing receipt_number for this pharmacy (pattern RCP-YYYY-NNNN).
    // Uses a strict anchored regex match instead of a blind REGEXP_REPLACE:
    // the old version threw a Postgres error (and so was silently skipped,
    // via the per-statement try/catch below) for ANY historical receipt
    // number that didn't end in a plain digit suffix — e.g. the old
    // offline-placeholder format 'RCP-2026-0007-OFF' — which meant
    // receipt_counter never actually got backfilled for pharmacies that
    // had any such rows, leaving their counter stuck near 0.
    `UPDATE pharmacies p
       SET receipt_counter = COALESCE((
         SELECT MAX((regexp_match(s.receipt_number, '^RCP-\\d{4}-(\\d+)(-OFF)?$'))[1]::int)
         FROM sales s
         WHERE s.pharmacy_id = p.id
       ), 0)
       WHERE receipt_counter = 0`,

    // ── CRITICAL FIX: receipt_number uniqueness must be PER PHARMACY ──────
    // The original schema declared `receipt_number VARCHAR(50) UNIQUE`,
    // which Postgres enforces as a single GLOBAL constraint named
    // `sales_receipt_number_key` across the ENTIRE sales table — i.e.
    // across every pharmacy on the platform. Meanwhile receipt numbers
    // are generated from a PER-PHARMACY counter (pharmacies.receipt_counter),
    // so two different pharmacies both legitimately produce "RCP-2026-0001"
    // as their very first receipt. The global constraint then rejects the
    // second pharmacy's insert with "duplicate key value violates unique
    // constraint sales_receipt_number_key" — this is what was showing up
    // repeatedly in production and blocking sale/dispatch-collect entirely
    // for any pharmacy whose counter landed on a number already used by
    // some other pharmacy. Fix: drop the global constraint, replace it
    // with a composite unique index scoped to (pharmacy_id, receipt_number)
    // — which is what "receipt numbers are unique" actually means here.
    `ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_receipt_number_key`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_receipt_number_per_pharmacy
       ON sales(pharmacy_id, receipt_number)`,

    // =========================================================
    // NOTIFICATIONS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS notifications (
      id          BIGSERIAL PRIMARY KEY,
      org_id      INTEGER REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id INTEGER REFERENCES pharmacies(id) ON DELETE CASCADE,
      type        VARCHAR(50) NOT NULL,
      title       VARCHAR(255) NOT NULL,
      body        TEXT,
      data        JSONB,
      is_read     BOOLEAN NOT NULL DEFAULT false,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_notifications_pharmacy
       ON notifications(pharmacy_id, is_read, created_at DESC)`,

    `CREATE INDEX IF NOT EXISTS idx_notifications_org
       ON notifications(org_id, is_read, created_at DESC)`,

    // =========================================================
    // AUDIT LOGS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS audit_logs (
      id          BIGSERIAL PRIMARY KEY,
      org_id      INTEGER,
      pharmacy_id INTEGER,
      user_id     INTEGER,
      action      VARCHAR(100) NOT NULL,
      entity      VARCHAR(100),
      entity_id   VARCHAR(100),
      payload     JSONB,
      ip_address  VARCHAR(50),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_audit_pharmacy
       ON audit_logs(pharmacy_id, created_at DESC)`,

    // CREATE TABLE IF NOT EXISTS is a no-op if audit_logs already existed
    // from an earlier schema version — which is exactly what happened here:
    // the table was created before `org_id` was added above, so on this
    // database it silently never gained the column, and every audit()
    // call has been failing with "column org_id does not exist" ever
    // since (visible in production logs as "[audit] write failed"). These
    // idempotent ALTERs bring any pre-existing audit_logs table up to date.
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS org_id INTEGER`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS pharmacy_id INTEGER`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_id INTEGER`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS entity VARCHAR(100)`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS entity_id VARCHAR(100)`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS payload JSONB`,
    `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_address VARCHAR(50)`,

    // =========================================================
    // SUPPLIERS
    // =========================================================

    `CREATE TABLE IF NOT EXISTS suppliers (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name         VARCHAR(255) NOT NULL,
      contact_name VARCHAR(255),
      phone        VARCHAR(50),
      email        VARCHAR(255),
      address      TEXT,
      payment_terms VARCHAR(100),
      notes        TEXT,
      is_active    BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_suppliers_org
       ON suppliers(org_id)`,

    // Add pharmacy_id to suppliers if missing (for pharmacies that existed before this migration)
    `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS pharmacy_id INTEGER REFERENCES pharmacies(id) ON DELETE CASCADE`,

    `CREATE INDEX IF NOT EXISTS idx_suppliers_pharmacy
       ON suppliers(pharmacy_id)`,

    // Link drugs.supplier_id FK

    // ── Phase 1 completion migrations ─────────────────────────────────────

    // stock_adjustments table
    `CREATE TABLE IF NOT EXISTS stock_adjustments (
      id               BIGSERIAL PRIMARY KEY,
      pharmacy_id      INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      drug_id          INTEGER NOT NULL REFERENCES drugs(id) ON DELETE CASCADE,
      user_id          INTEGER REFERENCES users(id),
      type             VARCHAR(50) NOT NULL,
      quantity_before  INTEGER NOT NULL,
      quantity_after   INTEGER NOT NULL,
      variance         INTEGER NOT NULL,
      reason           TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_adj_pharmacy ON stock_adjustments(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_adj_drug     ON stock_adjustments(drug_id)`,
    // Older databases have this table with quantity_change and without type/variance
    `ALTER TABLE stock_adjustments ADD COLUMN IF NOT EXISTS type            VARCHAR(50)`,
    `ALTER TABLE stock_adjustments ADD COLUMN IF NOT EXISTS variance        INTEGER`,
    `ALTER TABLE stock_adjustments ADD COLUMN IF NOT EXISTS quantity_change INTEGER`,

    // stock count sessions (staff count, manager accepts)
    `CREATE TABLE IF NOT EXISTS stock_count_sessions (
      id            SERIAL PRIMARY KEY,
      pharmacy_id   INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      title         VARCHAR(100) NOT NULL,
      status        VARCHAR(20) NOT NULL DEFAULT 'open',
      created_by    INTEGER,
      submitted_by  INTEGER,
      accepted_by   INTEGER,
      value_change  NUMERIC(14,2),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      submitted_at  TIMESTAMPTZ,
      closed_at     TIMESTAMPTZ
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_count_one_active ON stock_count_sessions(pharmacy_id) WHERE status IN ('open','submitted')`,
    `CREATE TABLE IF NOT EXISTS stock_count_lines (
      session_id    INTEGER NOT NULL REFERENCES stock_count_sessions(id) ON DELETE CASCADE,
      drug_id       INTEGER NOT NULL REFERENCES drugs(id) ON DELETE CASCADE,
      system_qty    INTEGER,
      counted_qty   INTEGER,
      unit_cost     NUMERIC(12,2),
      counted_by    INTEGER,
      counted_at    TIMESTAMPTZ,
      PRIMARY KEY (session_id, drug_id)
    )`,

    // per-batch detail of a stock count; batch_id is NULL for a batch found on the shelf
    `CREATE TABLE IF NOT EXISTS stock_count_batch_lines (
      id            SERIAL PRIMARY KEY,
      session_id    INTEGER NOT NULL REFERENCES stock_count_sessions(id) ON DELETE CASCADE,
      drug_id       INTEGER NOT NULL REFERENCES drugs(id) ON DELETE CASCADE,
      batch_id      INTEGER,
      batch_number  VARCHAR(100) NOT NULL,
      expiry_date   DATE,
      system_qty    INTEGER NOT NULL,
      counted_qty   INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_count_batch_lines ON stock_count_batch_lines(session_id, drug_id)`,

    // daily revenue snapshots for fast analytics
    `CREATE TABLE IF NOT EXISTS daily_revenue_snapshots (
      id           SERIAL PRIMARY KEY,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      snapshot_date DATE NOT NULL,
      total_sales  NUMERIC(14,2) NOT NULL DEFAULT 0,
      sale_count   INTEGER NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(pharmacy_id, snapshot_date)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_snapshots_pharmacy ON daily_revenue_snapshots(pharmacy_id, snapshot_date DESC)`,

    // updated_by columns
    `ALTER TABLE drugs ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES users(id)`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES users(id)`,

    // Performance indexes from roadmap
    `CREATE INDEX IF NOT EXISTS idx_sales_created    ON sales(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_drugs_name       ON drugs(pharmacy_id, name)`,
    `CREATE INDEX IF NOT EXISTS idx_drugs_expiry     ON drugs(pharmacy_id, expiry_date)`,
    `CREATE INDEX IF NOT EXISTS idx_drugs_category   ON drugs(pharmacy_id, category)`,
    `CREATE INDEX IF NOT EXISTS idx_sale_items_drug  ON sale_items(drug_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sale_items_sale  ON sale_items(sale_id)`,
    `CREATE INDEX IF NOT EXISTS idx_users_org        ON users(organisation_id, role)`,
    `CREATE INDEX IF NOT EXISTS idx_transfers_org    ON stock_transfers(organisation_id, status)`,

    // Phase 3 foundation: org_type allows gating clinic/hospital features per org
    `ALTER TABLE organisations ADD COLUMN IF NOT EXISTS org_type VARCHAR(50) NOT NULL DEFAULT 'pharmacy'`,

    // =========================================================
    // PHASE 2 — ADVANCED PHARMACY ERP
    // =========================================================

    // ---------------------------------------------------------
    // PRICE LEVELS  (retail, wholesale, staff, insurance, etc.)
    // Must come before drug_prices which references it.
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS price_levels (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name         VARCHAR(100) NOT NULL,          -- 'Retail', 'Wholesale', 'Staff', 'Insurance'
      description  TEXT,
      discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0, -- convenience: % off retail (0 = use drug_prices)
      is_default   BOOLEAN NOT NULL DEFAULT false,
      is_active    BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // ---------------------------------------------------------
    // DRUG PRICES  — per-drug override per price level
    // If no row exists for a drug+level, fall back to drugs.unit_price
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS drug_prices (
      id             SERIAL PRIMARY KEY,
      drug_id        INTEGER NOT NULL REFERENCES drugs(id) ON DELETE CASCADE,
      price_level_id INTEGER NOT NULL REFERENCES price_levels(id) ON DELETE CASCADE,
      price          NUMERIC(12,2) NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (drug_id, price_level_id)
    )`,

    `CREATE INDEX IF NOT EXISTS idx_drug_prices_drug  ON drug_prices(drug_id)`,
    `CREATE INDEX IF NOT EXISTS idx_drug_prices_level ON drug_prices(price_level_id)`,

    // ---------------------------------------------------------
    // PURCHASE ORDERS
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS purchase_orders (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
      po_number    VARCHAR(50) UNIQUE NOT NULL,
      status       VARCHAR(50) NOT NULL DEFAULT 'draft',
      -- draft | submitted | partial | received | cancelled
      ordered_at   TIMESTAMPTZ,
      expected_at  DATE,
      notes        TEXT,
      total_cost   NUMERIC(14,2) NOT NULL DEFAULT 0,
      created_by   INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE TABLE IF NOT EXISTS purchase_order_items (
      id                SERIAL PRIMARY KEY,
      po_id             INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      drug_id           INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name         VARCHAR(255) NOT NULL,
      quantity_ordered  INTEGER NOT NULL CHECK (quantity_ordered > 0),
      quantity_received INTEGER NOT NULL DEFAULT 0,
      unit_cost         NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_cost        NUMERIC(12,2) NOT NULL DEFAULT 0
    )`,

    `CREATE INDEX IF NOT EXISTS idx_po_pharmacy ON purchase_orders(pharmacy_id, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders(supplier_id)`,
    `CREATE INDEX IF NOT EXISTS idx_po_items_po ON purchase_order_items(po_id)`,

    // ---------------------------------------------------------
    // GOODS RECEIVED NOTES (GRN)
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS grn (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      po_id        INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
      supplier_id  INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      grn_number   VARCHAR(50) UNIQUE NOT NULL,
      received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      received_by  INTEGER REFERENCES users(id),
      invoice_ref  VARCHAR(100),
      total_cost   NUMERIC(14,2) NOT NULL DEFAULT 0,
      notes        TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS grn_items (
      id           SERIAL PRIMARY KEY,
      grn_id       INTEGER NOT NULL REFERENCES grn(id) ON DELETE CASCADE,
      drug_id      INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name    VARCHAR(255) NOT NULL,
      batch_number VARCHAR(100),
      expiry_date  DATE,
      quantity     INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost    NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_cost   NUMERIC(12,2) NOT NULL DEFAULT 0
    )`,

    `CREATE INDEX IF NOT EXISTS idx_grn_pharmacy ON grn(pharmacy_id, received_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_grn_po       ON grn(po_id)`,
    `CREATE INDEX IF NOT EXISTS idx_grn_items    ON grn_items(grn_id)`,
    `CREATE INDEX IF NOT EXISTS idx_grn_drug     ON grn_items(drug_id)`,

    // ---------------------------------------------------------
    // ACCOUNTS PAYABLE LEDGER
    // One row per supplier invoice / payment event
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS ap_ledger (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
      grn_id       INTEGER REFERENCES grn(id) ON DELETE SET NULL,
      type         VARCHAR(50) NOT NULL, -- 'invoice' | 'payment' | 'credit_note'
      reference    VARCHAR(100),         -- invoice number or payment ref
      amount       NUMERIC(14,2) NOT NULL,
      balance_after NUMERIC(14,2) NOT NULL DEFAULT 0,
      notes        TEXT,
      recorded_by  INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_ap_supplier ON ap_ledger(supplier_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_ap_pharmacy ON ap_ledger(pharmacy_id, created_at DESC)`,

    // ---------------------------------------------------------
    // DRUG RETURNS TO SUPPLIER
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS drug_returns (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
      return_number VARCHAR(50) UNIQUE NOT NULL,
      status       VARCHAR(50) NOT NULL DEFAULT 'pending',
      -- pending | sent | credited | closed
      reason       VARCHAR(100) NOT NULL, -- 'expired','damaged','overstock','wrong_item'
      notes        TEXT,
      total_value  NUMERIC(14,2) NOT NULL DEFAULT 0,
      created_by   INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE TABLE IF NOT EXISTS drug_return_items (
      id           SERIAL PRIMARY KEY,
      return_id    INTEGER NOT NULL REFERENCES drug_returns(id) ON DELETE CASCADE,
      drug_id      INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name    VARCHAR(255) NOT NULL,
      batch_number VARCHAR(100),
      quantity     INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost    NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_cost   NUMERIC(12,2) NOT NULL DEFAULT 0
    )`,

    `CREATE INDEX IF NOT EXISTS idx_returns_pharmacy ON drug_returns(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_returns_supplier ON drug_returns(supplier_id)`,

    // ---------------------------------------------------------
    // LOYALTY PROGRAMME
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS loyalty_accounts (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      points_balance INTEGER NOT NULL DEFAULT 0,
      total_earned   INTEGER NOT NULL DEFAULT 0,
      total_redeemed INTEGER NOT NULL DEFAULT 0,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (customer_id)
    )`,

    `CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id          SERIAL PRIMARY KEY,
      account_id  INTEGER NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      type        VARCHAR(20) NOT NULL,  -- 'earn' | 'redeem' | 'adjust' | 'expire'
      points      INTEGER NOT NULL,      -- positive = earned, negative = redeemed/expired
      balance_after INTEGER NOT NULL,
      sale_id     INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      notes       TEXT,
      created_by  INTEGER REFERENCES users(id),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_loyalty_customer ON loyalty_accounts(customer_id)`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_org      ON loyalty_accounts(org_id)`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_tx       ON loyalty_transactions(account_id, created_at DESC)`,

    // ---------------------------------------------------------
    // WAREHOUSES  (for chains with central stock)
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS warehouses (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name         VARCHAR(255) NOT NULL,
      address      TEXT,
      manager_id   INTEGER REFERENCES users(id),
      is_active    BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // ---------------------------------------------------------
    // PHASE 2 COLUMN ADDITIONS
    // ---------------------------------------------------------

    // Phase 2 column additions:
    // sales can now carry a price_level (wholesale vs retail)
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS price_level_id INTEGER REFERENCES price_levels(id)`,

    // PO counter on pharmacies (same pattern as receipt_counter)
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS po_counter INTEGER NOT NULL DEFAULT 0`,

    // GRN counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS grn_counter INTEGER NOT NULL DEFAULT 0`,

    // Return counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS return_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // PHASE 2 — WAREHOUSE STOCK MODEL
    // Central mother-store stock: GRN lands here first,
    // then warehouse→branch transfers move it to branch drugs.
    // =========================================================

    // warehouse_stock  — qty per drug per warehouse
    `CREATE TABLE IF NOT EXISTS warehouse_stock (
      id           SERIAL PRIMARY KEY,
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      drug_id      INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name    VARCHAR(255) NOT NULL,
      generic_name VARCHAR(255),
      category     VARCHAR(100) DEFAULT 'General',
      quantity     INTEGER NOT NULL DEFAULT 0,
      cost_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
      unit_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
      batch_number VARCHAR(100),
      expiry_date  DATE,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (warehouse_id, drug_name)
    )`,

    `CREATE INDEX IF NOT EXISTS idx_wstock_warehouse ON warehouse_stock(warehouse_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wstock_org       ON warehouse_stock(org_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wstock_drug      ON warehouse_stock(drug_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wstock_name      ON warehouse_stock(warehouse_id, drug_name)`,

    // warehouse_transfers  — request → approve → dispatch flow
    `CREATE TABLE IF NOT EXISTS warehouse_transfers (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      warehouse_id    INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      to_pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      transfer_number VARCHAR(50) UNIQUE NOT NULL,
      status          VARCHAR(50) NOT NULL DEFAULT 'pending',
      drug_name       VARCHAR(255) NOT NULL,
      drug_id         INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      quantity        INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost       NUMERIC(12,2) NOT NULL DEFAULT 0,
      notes           TEXT,
      requested_by    INTEGER REFERENCES users(id),
      approved_by     INTEGER REFERENCES users(id),
      dispatched_by   INTEGER REFERENCES users(id),
      requested_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      approved_at     TIMESTAMPTZ,
      dispatched_at   TIMESTAMPTZ
    )`,

    `CREATE INDEX IF NOT EXISTS idx_wtransfer_org       ON warehouse_transfers(org_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_wtransfer_warehouse ON warehouse_transfers(warehouse_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wtransfer_branch    ON warehouse_transfers(to_pharmacy_id)`,

    // wt_counter for atomic transfer number generation (same pattern as receipt_counter)
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS wt_counter INTEGER NOT NULL DEFAULT 0`,

    // GRN carries optional warehouse_id so stock lands in warehouse_stock
    `ALTER TABLE grn ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL`,

    // =========================================================
    // PHASE 2 — AR LEDGER (Accounts Receivable)
    // Tracks credit extended to customers beyond credit_sales table.
    // credit_sales covers individual credit invoices;
    // ar_ledger is the running balance per customer account.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS ar_ledger (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      customer_id  INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name VARCHAR(255) NOT NULL,
      type         VARCHAR(50) NOT NULL,
      reference    VARCHAR(100),
      amount       NUMERIC(14,2) NOT NULL,
      balance_after NUMERIC(14,2) NOT NULL DEFAULT 0,
      notes        TEXT,
      recorded_by  INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_ar_customer ON ar_ledger(customer_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_ar_pharmacy  ON ar_ledger(pharmacy_id, created_at DESC)`,

    // =========================================================
    // PHASE 3 — B2B MARKETPLACE
    // These tables are platform-level, NOT scoped to an org.
    // They sit alongside the existing pharmacy tables without
    // touching or altering any of them.
    // =========================================================

    // ---------------------------------------------------------
    // MARKETPLACE_SUPPLIERS
    // Manufacturers, importers, and wholesale distributors who
    // apply to list on the MedVault B2B marketplace.
    // Status flow: pending → approved | rejected → suspended
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS marketplace_suppliers (
      id                  SERIAL PRIMARY KEY,
      user_id             INTEGER REFERENCES users(id) ON DELETE SET NULL,
      business_name       VARCHAR(255) NOT NULL,
      supplier_type       VARCHAR(50)  NOT NULL
                          CHECK (supplier_type IN ('manufacturer','importer','distributor')),
      registration_number VARCHAR(100),
      nda_permit          VARCHAR(100),
      contact_name        VARCHAR(255) NOT NULL,
      phone               VARCHAR(50)  NOT NULL,
      email               VARCHAR(255) UNIQUE NOT NULL,
      address             TEXT,
      status              VARCHAR(50)  NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','approved','rejected','suspended')),
      rejection_reason    TEXT,
      documents           JSONB        NOT NULL DEFAULT '[]',
      commission_rate     NUMERIC(5,2) NOT NULL DEFAULT 5.00,
      verified_at         TIMESTAMPTZ,
      verified_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_mkt_suppliers_status
       ON marketplace_suppliers(status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_suppliers_email
       ON marketplace_suppliers(email)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_suppliers_user
       ON marketplace_suppliers(user_id)`,

    // Add password_hash for supplier self-service login
    `ALTER TABLE marketplace_suppliers ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255)`,

    // ---------------------------------------------------------
    // SUPPLIER_SUBSCRIPTIONS
    // Listing / subscription fee plans for approved suppliers.
    // Status mirrors pharmacy subscriptions for consistency.
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS supplier_subscriptions (
      id              SERIAL PRIMARY KEY,
      supplier_id     INTEGER NOT NULL REFERENCES marketplace_suppliers(id) ON DELETE CASCADE,
      plan            VARCHAR(50) NOT NULL DEFAULT 'basic'
                      CHECK (plan IN ('basic','standard','premium')),
      amount_ugx      NUMERIC(12,2) NOT NULL DEFAULT 0,
      status          VARCHAR(50) NOT NULL DEFAULT 'trial'
                      CHECK (status IN ('trial','active','overdue','suspended')),
      trial_ends_at   TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
      next_billing    TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_supplier_subs_supplier
       ON supplier_subscriptions(supplier_id)`,
    `CREATE INDEX IF NOT EXISTS idx_supplier_subs_status
       ON supplier_subscriptions(status)`,

    // ---------------------------------------------------------
    // MARKETPLACE_PRODUCTS
    // Products that approved suppliers list on the marketplace.
    // Separate from the pharmacy drugs table — pharmacies browse
    // this catalogue; once an order is delivered they add items
    // to their own drugs table via normal GRN flow.
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS marketplace_products (
      id               SERIAL PRIMARY KEY,
      supplier_id      INTEGER NOT NULL REFERENCES marketplace_suppliers(id) ON DELETE CASCADE,
      name             VARCHAR(255) NOT NULL,
      generic_name     VARCHAR(255),
      category         VARCHAR(100) NOT NULL DEFAULT 'General',
      unit             VARCHAR(50)  NOT NULL DEFAULT 'Pack',
      pack_size        INTEGER      NOT NULL DEFAULT 1 CHECK (pack_size > 0),
      wholesale_price  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (wholesale_price >= 0),
      min_order_qty    INTEGER      NOT NULL DEFAULT 1  CHECK (min_order_qty > 0),
      stock_qty        INTEGER      NOT NULL DEFAULT 0  CHECK (stock_qty >= 0),
      description      TEXT,
      image_url        VARCHAR(500),
      requires_rx      BOOLEAN      NOT NULL DEFAULT false,
      is_active        BOOLEAN      NOT NULL DEFAULT true,
      created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_mkt_products_supplier
       ON marketplace_products(supplier_id, is_active)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_products_category
       ON marketplace_products(category, is_active)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_products_name
       ON marketplace_products(name)`,

    // ---------------------------------------------------------
    // MARKETPLACE_ORDERS
    // Wholesale orders placed by pharmacies to marketplace suppliers.
    // Completely separate from the retail orders table.
    // Status flow: pending → confirmed → processing → shipped → delivered | cancelled
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS marketplace_orders (
      id               SERIAL PRIMARY KEY,
      order_number     VARCHAR(50)  UNIQUE NOT NULL,
      pharmacy_id      INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE RESTRICT,
      supplier_id      INTEGER NOT NULL REFERENCES marketplace_suppliers(id) ON DELETE RESTRICT,
      placed_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
      status           VARCHAR(50)  NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','confirmed','processing','shipped','delivered','cancelled')),
      total_amount     NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
      delivery_address TEXT,
      notes            TEXT,
      placed_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      confirmed_at     TIMESTAMPTZ,
      shipped_at       TIMESTAMPTZ,
      delivered_at     TIMESTAMPTZ,
      cancelled_at     TIMESTAMPTZ,
      cancel_reason    TEXT,
      updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_mkt_orders_pharmacy
       ON marketplace_orders(pharmacy_id, placed_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_orders_supplier
       ON marketplace_orders(supplier_id, status, placed_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_orders_status
       ON marketplace_orders(status, placed_at DESC)`,

    // ---------------------------------------------------------
    // MARKETPLACE_ORDER_ITEMS
    // Line items for each wholesale order.
    // Prices are snapshotted at order time so they never change
    // even if the supplier later edits their catalogue.
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS marketplace_order_items (
      id              SERIAL PRIMARY KEY,
      order_id        INTEGER NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      product_id      INTEGER REFERENCES marketplace_products(id) ON DELETE SET NULL,
      product_name    VARCHAR(255) NOT NULL,
      unit            VARCHAR(50)  NOT NULL DEFAULT 'Pack',
      pack_size       INTEGER      NOT NULL DEFAULT 1,
      unit_price      NUMERIC(12,2) NOT NULL,
      quantity        INTEGER      NOT NULL CHECK (quantity > 0),
      subtotal        NUMERIC(12,2) NOT NULL
    )`,

    `CREATE INDEX IF NOT EXISTS idx_mkt_order_items_order
       ON marketplace_order_items(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_order_items_product
       ON marketplace_order_items(product_id)`,

    // ---------------------------------------------------------
    // MARKETPLACE_COMMISSIONS
    // Immutable ledger — one row per delivered order.
    // Commission is calculated at delivery using the supplier's
    // commission_rate at that moment (snapshot stored here).
    // status: pending → settled (when MoMo payout is processed)
    // ---------------------------------------------------------
    `CREATE TABLE IF NOT EXISTS marketplace_commissions (
      id                SERIAL PRIMARY KEY,
      order_id          INTEGER NOT NULL REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
      supplier_id       INTEGER NOT NULL REFERENCES marketplace_suppliers(id) ON DELETE RESTRICT,
      order_amount      NUMERIC(12,2) NOT NULL,
      commission_rate   NUMERIC(5,2)  NOT NULL,
      commission_amount NUMERIC(12,2) NOT NULL,
      status            VARCHAR(50)   NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','settled')),
      settled_at        TIMESTAMPTZ,
      settled_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_mkt_commissions_supplier
       ON marketplace_commissions(supplier_id, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_commissions_order
       ON marketplace_commissions(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_commissions_status
       ON marketplace_commissions(status)`,

    // Atomic marketplace order number counter on pharmacies table
    // (same pattern as receipt_counter, po_counter etc.)
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS mkt_order_counter INTEGER NOT NULL DEFAULT 0`,

    // marketplace_orders missing columns
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS placed_by INTEGER REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50) NOT NULL DEFAULT 'MTN MoMo'`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,

    // marketplace_products missing column
    `ALTER TABLE marketplace_products ADD COLUMN IF NOT EXISTS requires_rx BOOLEAN NOT NULL DEFAULT false`,

    // marketplace_order_items missing columns + fix product_id nullability
    `ALTER TABLE marketplace_order_items ADD COLUMN IF NOT EXISTS unit VARCHAR(50) NOT NULL DEFAULT 'Pack'`,
    `ALTER TABLE marketplace_order_items ADD COLUMN IF NOT EXISTS pack_size INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE marketplace_order_items ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE marketplace_order_items ALTER COLUMN product_id DROP NOT NULL`,

    // =========================================================
    // PHASE 3 — CLINIC & MEDICAL CENTER
    // =========================================================

    // PATIENTS
    `CREATE TABLE IF NOT EXISTS patients (
      id                      SERIAL PRIMARY KEY,
      org_id                  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id             INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_number          VARCHAR(50) NOT NULL,
      name                    VARCHAR(255) NOT NULL,
      dob                     DATE,
      gender                  VARCHAR(20),
      phone                   VARCHAR(50),
      email                   VARCHAR(255),
      address                 TEXT,
      blood_group             VARCHAR(10),
      allergies               TEXT,
      emergency_contact_name  VARCHAR(255),
      emergency_contact_phone VARCHAR(50),
      notes                   TEXT,
      is_active               BOOLEAN NOT NULL DEFAULT true,
      created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_patients_org      ON patients(org_id)`,
    `CREATE INDEX IF NOT EXISTS idx_patients_pharmacy ON patients(pharmacy_id)`,
    `CREATE INDEX IF NOT EXISTS idx_patients_phone    ON patients(phone)`,
    `CREATE INDEX IF NOT EXISTS idx_patients_name     ON patients(org_id, name)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_number ON patients(org_id, patient_number)`,

    // DOCTORS
    `CREATE TABLE IF NOT EXISTS doctors (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL,
      user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name            VARCHAR(255) NOT NULL,
      speciality      VARCHAR(100),
      license_number  VARCHAR(100),
      phone           VARCHAR(50),
      email           VARCHAR(255),
      consultation_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      is_active       BOOLEAN NOT NULL DEFAULT true,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_doctors_org ON doctors(org_id, is_active)`,

    // APPOINTMENTS
    `CREATE TABLE IF NOT EXISTS appointments (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id   INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id    INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
      scheduled_at TIMESTAMPTZ NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 30,
      type         VARCHAR(100) DEFAULT 'consultation',
      status       VARCHAR(50) NOT NULL DEFAULT 'scheduled',
      notes        TEXT,
      created_by   INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_appt_pharmacy ON appointments(pharmacy_id, scheduled_at)`,
    `CREATE INDEX IF NOT EXISTS idx_appt_patient  ON appointments(patient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_appt_doctor   ON appointments(doctor_id, scheduled_at)`,
    `CREATE INDEX IF NOT EXISTS idx_appt_status   ON appointments(pharmacy_id, status, scheduled_at)`,

    // CONSULTATIONS
    `CREATE TABLE IF NOT EXISTS consultations (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id       INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
      appointment_id  INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
      weight_kg       NUMERIC(5,1),
      height_cm       NUMERIC(5,1),
      bp_systolic     INTEGER,
      bp_diastolic    INTEGER,
      temperature     NUMERIC(4,1),
      pulse           INTEGER,
      spo2            INTEGER,
      chief_complaint TEXT,
      history         TEXT,
      examination     TEXT,
      diagnosis       TEXT,
      treatment_plan  TEXT,
      notes           TEXT,
      fee             NUMERIC(12,2) NOT NULL DEFAULT 0,
      status          VARCHAR(50) NOT NULL DEFAULT 'open',
      created_by      INTEGER REFERENCES users(id),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_consult_pharmacy ON consultations(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_consult_patient  ON consultations(patient_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_consult_doctor   ON consultations(doctor_id, created_at DESC)`,

    // PRESCRIPTIONS
    `CREATE TABLE IF NOT EXISTS prescriptions (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      consultation_id INTEGER REFERENCES consultations(id) ON DELETE SET NULL,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id       INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
      status          VARCHAR(50) NOT NULL DEFAULT 'pending',
      notes           TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS prescription_items (
      id              SERIAL PRIMARY KEY,
      prescription_id INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
      drug_id         INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      drug_name       VARCHAR(255) NOT NULL,
      dosage          VARCHAR(255),
      frequency       VARCHAR(100),
      duration        VARCHAR(100),
      quantity        INTEGER NOT NULL DEFAULT 0,
      dispensed_qty   INTEGER NOT NULL DEFAULT 0,
      notes           TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_rx_pharmacy ON prescriptions(pharmacy_id, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_rx_patient  ON prescriptions(patient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_rx_items    ON prescription_items(prescription_id)`,

    // Patient counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS patient_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // PHASE 4 — LABORATORY MODULE
    // =========================================================

    // LAB TEST CATALOGUE
    `CREATE TABLE IF NOT EXISTS lab_tests (
      id            SERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name          VARCHAR(255) NOT NULL,
      category      VARCHAR(100) DEFAULT 'General',
      description   TEXT,
      normal_range  VARCHAR(255),
      unit          VARCHAR(50),
      price         NUMERIC(12,2) NOT NULL DEFAULT 0,
      turn_around   VARCHAR(100) DEFAULT '1 day',
      is_active     BOOLEAN NOT NULL DEFAULT true,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lab_tests_org ON lab_tests(org_id, is_active)`,

    // LAB REQUESTS
    `CREATE TABLE IF NOT EXISTS lab_requests (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id       INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
      consultation_id INTEGER REFERENCES consultations(id) ON DELETE SET NULL,
      request_number  VARCHAR(50) NOT NULL,
      status          VARCHAR(50) NOT NULL DEFAULT 'pending',
      priority        VARCHAR(20) NOT NULL DEFAULT 'routine',
      clinical_notes  TEXT,
      total_cost      NUMERIC(12,2) NOT NULL DEFAULT 0,
      requested_by    INTEGER REFERENCES users(id),
      collected_at    TIMESTAMPTZ,
      collected_by    INTEGER REFERENCES users(id),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS lab_request_items (
      id             SERIAL PRIMARY KEY,
      request_id     INTEGER NOT NULL REFERENCES lab_requests(id) ON DELETE CASCADE,
      test_id        INTEGER NOT NULL REFERENCES lab_tests(id) ON DELETE CASCADE,
      test_name      VARCHAR(255) NOT NULL,
      price          NUMERIC(12,2) NOT NULL DEFAULT 0,
      status         VARCHAR(50) NOT NULL DEFAULT 'pending'
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lab_req_pharmacy ON lab_requests(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_lab_req_patient  ON lab_requests(patient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lab_req_status   ON lab_requests(pharmacy_id, status)`,

    // LAB RESULTS
    `CREATE TABLE IF NOT EXISTS lab_results (
      id              SERIAL PRIMARY KEY,
      request_id      INTEGER NOT NULL REFERENCES lab_requests(id) ON DELETE CASCADE,
      request_item_id INTEGER NOT NULL REFERENCES lab_request_items(id) ON DELETE CASCADE,
      test_id         INTEGER NOT NULL REFERENCES lab_tests(id) ON DELETE CASCADE,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      result_value    TEXT NOT NULL,
      unit            VARCHAR(50),
      normal_range    VARCHAR(255),
      is_abnormal     BOOLEAN NOT NULL DEFAULT false,
      notes           TEXT,
      entered_by      INTEGER REFERENCES users(id),
      verified_by     INTEGER REFERENCES users(id),
      verified_at     TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lab_results_req     ON lab_results(request_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lab_results_patient ON lab_results(patient_id, created_at DESC)`,

    // Lab request counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS lab_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // PHASE 5 — HOSPITAL ERP
    // =========================================================

    // DEPARTMENTS
    `CREATE TABLE IF NOT EXISTS departments (
      id          SERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name        VARCHAR(255) NOT NULL,
      code        VARCHAR(50),
      head_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_departments_org ON departments(org_id)`,

    // WARDS
    `CREATE TABLE IF NOT EXISTS wards (
      id            SERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id   INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      name          VARCHAR(255) NOT NULL,
      ward_type     VARCHAR(100) DEFAULT 'general',
      total_beds    INTEGER NOT NULL DEFAULT 0,
      is_active     BOOLEAN NOT NULL DEFAULT true,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_wards_org ON wards(org_id, is_active)`,

    // BEDS
    `CREATE TABLE IF NOT EXISTS beds (
      id         SERIAL PRIMARY KEY,
      ward_id    INTEGER NOT NULL REFERENCES wards(id) ON DELETE CASCADE,
      bed_number VARCHAR(50) NOT NULL,
      bed_type   VARCHAR(50) DEFAULT 'standard',
      status     VARCHAR(50) NOT NULL DEFAULT 'available',
      daily_rate NUMERIC(12,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(ward_id, bed_number)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_beds_ward   ON beds(ward_id, status)`,

    // ADMISSIONS
    `CREATE TABLE IF NOT EXISTS admissions (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id       INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
      bed_id          INTEGER REFERENCES beds(id) ON DELETE SET NULL,
      ward_id         INTEGER REFERENCES wards(id) ON DELETE SET NULL,
      admission_number VARCHAR(50) NOT NULL,
      admitted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      discharged_at   TIMESTAMPTZ,
      diagnosis       TEXT,
      status          VARCHAR(50) NOT NULL DEFAULT 'admitted',
      discharge_notes TEXT,
      discharge_type  VARCHAR(50),
      admitted_by     INTEGER REFERENCES users(id),
      discharged_by   INTEGER REFERENCES users(id),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_admissions_pharmacy ON admissions(pharmacy_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_admissions_patient  ON admissions(patient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_admissions_bed      ON admissions(bed_id)`,

    // INPATIENT CHARGES
    `CREATE TABLE IF NOT EXISTS inpatient_charges (
      id            SERIAL PRIMARY KEY,
      admission_id  INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      pharmacy_id   INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      charge_type   VARCHAR(100) NOT NULL,
      description   VARCHAR(500) NOT NULL,
      quantity      INTEGER NOT NULL DEFAULT 1,
      unit_price    NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
      drug_id       INTEGER REFERENCES drugs(id) ON DELETE SET NULL,
      charged_by    INTEGER REFERENCES users(id),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ip_charges_admission ON inpatient_charges(admission_id)`,

    // INSURANCE SCHEMES
    `CREATE TABLE IF NOT EXISTS insurance_schemes (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name            VARCHAR(255) NOT NULL,
      scheme_type     VARCHAR(100) DEFAULT 'private',
      contact_name    VARCHAR(255),
      phone           VARCHAR(50),
      email           VARCHAR(255),
      coverage_pct    NUMERIC(5,2) NOT NULL DEFAULT 80,
      payment_terms   VARCHAR(100) DEFAULT 'net30',
      is_active       BOOLEAN NOT NULL DEFAULT true,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_insurance_org ON insurance_schemes(org_id, is_active)`,

    // INSURANCE CLAIMS
    `CREATE TABLE IF NOT EXISTS insurance_claims (
      id                SERIAL PRIMARY KEY,
      org_id            INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id       INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      scheme_id         INTEGER NOT NULL REFERENCES insurance_schemes(id) ON DELETE CASCADE,
      patient_id        INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      admission_id      INTEGER REFERENCES admissions(id) ON DELETE SET NULL,
      consultation_id   INTEGER REFERENCES consultations(id) ON DELETE SET NULL,
      claim_number      VARCHAR(50) NOT NULL,
      total_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
      covered_amount    NUMERIC(12,2) NOT NULL DEFAULT 0,
      patient_amount    NUMERIC(12,2) NOT NULL DEFAULT 0,
      status            VARCHAR(50) NOT NULL DEFAULT 'pending',
      submitted_at      TIMESTAMPTZ,
      approved_at       TIMESTAMPTZ,
      paid_at           TIMESTAMPTZ,
      rejection_reason  TEXT,
      notes             TEXT,
      created_by        INTEGER REFERENCES users(id),
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_claims_pharmacy ON insurance_claims(pharmacy_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_claims_scheme   ON insurance_claims(scheme_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_claims_patient  ON insurance_claims(patient_id)`,

    // Admission counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS admission_counter INTEGER NOT NULL DEFAULT 0`,
    // Insurance claim counter
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS claim_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // PHASE 6 — ENTERPRISE ECOSYSTEM
    // =========================================================

    // AI PREDICTIONS LOG
    `CREATE TABLE IF NOT EXISTS ai_predictions (
      id            SERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id   INTEGER REFERENCES pharmacies(id) ON DELETE CASCADE,
      prediction_type VARCHAR(100) NOT NULL,
      input_data    JSONB,
      output_data   JSONB,
      accuracy      NUMERIC(5,2),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ai_pred_org ON ai_predictions(org_id, created_at DESC)`,

    // API KEYS for external integrations
    `CREATE TABLE IF NOT EXISTS api_keys (
      id          SERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name        VARCHAR(255) NOT NULL,
      key_hash    VARCHAR(255) NOT NULL,
      key_prefix  VARCHAR(20) NOT NULL,
      permissions JSONB NOT NULL DEFAULT '[]',
      is_active   BOOLEAN NOT NULL DEFAULT true,
      last_used   TIMESTAMPTZ,
      expires_at  TIMESTAMPTZ,
      created_by  INTEGER REFERENCES users(id),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys(org_id, is_active)`,

    // REGIONAL ORGANISATIONS (holding company groups)
    `CREATE TABLE IF NOT EXISTS regional_orgs (
      id          SERIAL PRIMARY KEY,
      name        VARCHAR(255) NOT NULL,
      country     VARCHAR(100) DEFAULT 'Uganda',
      region      VARCHAR(100),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE organisations ADD COLUMN IF NOT EXISTS regional_org_id INTEGER REFERENCES regional_orgs(id) ON DELETE SET NULL`,

    // WEBHOOK CONFIGS
    `CREATE TABLE IF NOT EXISTS webhook_configs (
      id          SERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      url         VARCHAR(500) NOT NULL,
      events      JSONB NOT NULL DEFAULT '[]',
      secret      VARCHAR(255) NOT NULL,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_webhooks_org ON webhook_configs(org_id, is_active)`,

    // Add nurse role support (extending existing users table)
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL`,

    // =========================================================
    // GL ACCOUNTING (Phase 5 — Hospital-grade)
    // =========================================================

    // Chart of Accounts
    `CREATE TABLE IF NOT EXISTS gl_accounts (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      code         VARCHAR(20) NOT NULL,
      name         VARCHAR(255) NOT NULL,
      account_type VARCHAR(50) NOT NULL,
      parent_id    INTEGER REFERENCES gl_accounts(id) ON DELETE SET NULL,
      is_active    BOOLEAN NOT NULL DEFAULT true,
      balance      NUMERIC(16,2) NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(org_id, code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_gl_accounts_org ON gl_accounts(org_id, account_type)`,

    // Journal Entries (immutable — only reversals allowed)
    `CREATE TABLE IF NOT EXISTS journal_entries (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL,
      entry_number VARCHAR(50) NOT NULL,
      description  TEXT NOT NULL,
      reference    VARCHAR(255),
      entry_date   DATE NOT NULL DEFAULT CURRENT_DATE,
      is_reversal  BOOLEAN NOT NULL DEFAULT false,
      reverses_id  INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      created_by   INTEGER REFERENCES users(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(org_id, entry_number)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_journal_org ON journal_entries(org_id, entry_date DESC)`,

    // Journal Lines (debit/credit legs)
    `CREATE TABLE IF NOT EXISTS journal_lines (
      id             SERIAL PRIMARY KEY,
      journal_id     INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id     INTEGER NOT NULL REFERENCES gl_accounts(id) ON DELETE RESTRICT,
      description    TEXT,
      debit_amount   NUMERIC(16,2) NOT NULL DEFAULT 0,
      credit_amount  NUMERIC(16,2) NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_journal_lines_journal ON journal_lines(journal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id)`,

    // Journal counter on pharmacies
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS journal_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // SMS LOG (Phase 6 — Africa's Talking)
    // =========================================================
    `CREATE TABLE IF NOT EXISTS sms_log (
      id           SERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id  INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL,
      recipient    VARCHAR(50) NOT NULL,
      message      TEXT NOT NULL,
      status       VARCHAR(50) NOT NULL DEFAULT 'queued',
      provider     VARCHAR(50) DEFAULT 'africastalking',
      external_id  VARCHAR(255),
      error        TEXT,
      sent_at      TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sms_org ON sms_log(org_id, created_at DESC)`,

    // Patient dedup helper index
    `CREATE INDEX IF NOT EXISTS idx_patients_phone_dedup ON patients(org_id, phone) WHERE phone IS NOT NULL`,

    // ── Phase 3 — Supplier Stock Receiving Fix ────────────────
    // Allow drug_batches.expiry_date to be NULL so ad-hoc receipts
    // without an expiry date don't fail validation.
    `ALTER TABLE drug_batches ALTER COLUMN expiry_date DROP NOT NULL`,

    // Safety: re-create the unique batch index if it was missing
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_batch ON drug_batches(drug_id, batch_number)`,

    // grn_items receiving_status — lets us track partial vs full receipt per line
    `ALTER TABLE grn_items ADD COLUMN IF NOT EXISTS receiving_status VARCHAR(50) NOT NULL DEFAULT 'received'`,

    // marketplace_orders: track whether stock has been received into inventory
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS stock_received BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS stock_received_at TIMESTAMPTZ`,

    // ── Phase 4 — Sales Persistence & Integrity Hardening ─────
    // client_txn_id: a UUID generated on the device *before* the request
    // is sent. Because the offline queue retries requests whose response
    // was lost (timeout, dropped connection after the server already
    // committed), the same sale could previously be inserted twice. The
    // unique index below lets POST /api/sales safely no-op on a repeat
    // send instead of creating a duplicate sale + double stock deduction.
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS client_txn_id VARCHAR(100)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_client_txn ON sales(pharmacy_id, client_txn_id) WHERE client_txn_id IS NOT NULL`,

    // Soft-delete / integrity columns so a sale is never silently removed —
    // any future correction is a flagged void, not a DELETE.
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_by INTEGER REFERENCES users(id)`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS void_reason TEXT`,

    // Append-only ledger of every create/void touching a sale, independent
    // of the generic audit_log table, so sales history can always be
    // reconstructed even if audit_log is pruned.
    `CREATE TABLE IF NOT EXISTS sale_audit_trail (
      id           SERIAL PRIMARY KEY,
      sale_id      INTEGER NOT NULL REFERENCES sales(id),
      pharmacy_id  INTEGER NOT NULL REFERENCES pharmacies(id),
      action       VARCHAR(50) NOT NULL,
      user_id      INTEGER REFERENCES users(id),
      before_data  JSONB,
      after_data   JSONB,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sale_audit_sale ON sale_audit_trail(sale_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sale_audit_pharmacy ON sale_audit_trail(pharmacy_id, created_at DESC)`,

    // Nightly logical backup of sales + sale_items, written by the
    // scheduler job. Gives us a restorable snapshot independent of
    // Neon's own point-in-time recovery.
    `CREATE TABLE IF NOT EXISTS sales_backup_log (
      id             SERIAL PRIMARY KEY,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id),
      backup_date    DATE NOT NULL,
      sale_count     INTEGER NOT NULL,
      total_revenue  NUMERIC(14,2) NOT NULL,
      snapshot       JSONB NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(pharmacy_id, backup_date)
    )`,

    // ── Repair: resync receipt_counter to actual data ─────────
    // Earlier bugs (counter incrementing *inside* a transaction that
    // could roll back, plus a frontend double-submit bug) let
    // pharmacies.receipt_counter drift BEHIND the highest receipt number
    // actually committed in `sales`. When that happens, even the fixed
    // "increment outside the transaction" code can still hand out a
    // number that's already taken by an existing row, because the
    // counter itself is starting from a stale/low value. This statement
    // is idempotent and runs on every boot: it bumps each pharmacy's
    // counter up to the highest numeric suffix actually found in its
    // receipt numbers, if that's higher than what's currently stored.
    // It only ever raises the counter, never lowers it, so it's always
    // safe to re-run.
    `UPDATE pharmacies p
     SET receipt_counter = GREATEST(
       p.receipt_counter,
       COALESCE((
         SELECT MAX((regexp_match(s.receipt_number, '^RCP-\\d{4}-(\\d+)(-OFF)?$'))[1]::int)
         FROM sales s
         WHERE s.pharmacy_id = p.id
       ), 0)
     )`,

    // =========================================================
    // PASSWORD RESET (self-service, email-based)
    // Only a SHA-256 hash of the reset token is ever stored — the raw
    // token exists only in the emailed link, never in the database, so
    // a database leak alone can't be used to hijack an account (same
    // principle as never storing plaintext passwords).
    // =========================================================
    `CREATE TABLE IF NOT EXISTS password_resets (
      id           SERIAL PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash   VARCHAR(128) NOT NULL,
      expires_at   TIMESTAMPTZ NOT NULL,
      used_at      TIMESTAMPTZ,
      requested_ip VARCHAR(50),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_password_resets_user  ON password_resets(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token_hash)`,
    // Housekeeping: old expired/used tokens are harmless to keep (they're
    // useless without the raw token anyway) but this index keeps lookups
    // fast even after months of accumulation.
    `CREATE INDEX IF NOT EXISTS idx_password_resets_expiry ON password_resets(expires_at)`,

    // Marketplace suppliers are NOT rows in `users` — they authenticate
    // via their own email + password_hash on marketplace_suppliers — so
    // they need their own reset-token table rather than sharing
    // password_resets, which hard-FKs to users(id). Same design: only a
    // hash of the token is stored, single-use, time-limited.
    `CREATE TABLE IF NOT EXISTS supplier_password_resets (
      id           SERIAL PRIMARY KEY,
      supplier_id  INTEGER NOT NULL REFERENCES marketplace_suppliers(id) ON DELETE CASCADE,
      token_hash   VARCHAR(128) NOT NULL,
      expires_at   TIMESTAMPTZ NOT NULL,
      used_at      TIMESTAMPTZ,
      requested_ip VARCHAR(50),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_supplier_password_resets_supplier ON supplier_password_resets(supplier_id)`,
    `CREATE INDEX IF NOT EXISTS idx_supplier_password_resets_token    ON supplier_password_resets(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_supplier_password_resets_expiry   ON supplier_password_resets(expires_at)`,

    // =========================================================
    // POS checkout enhancements — customer credit limit
    // Lets the checkout screen show "Credit: UGX X used of Y
    // limit" the way Vitaria-style POS systems do, using the
    // outstanding balance already tracked in ar_ledger.
    // =========================================================
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(14,2) NOT NULL DEFAULT 0`,

    // =========================================================
    // POS checkout enhancements — VAT / tax type per item
    // Mirrors the ZERORATED / VATABLE tax column seen on other
    // regional POS systems (e.g. Vitaria). Uganda's standard VAT
    // rate is 18%, but it's stored per-pharmacy (not hardcoded)
    // so other markets/rates can be supported later.
    // =========================================================

    // Default is 'zero_rated' rather than 'vatable' — most staple/
    // essential medicines are commonly zero-rated or VAT-exempt, and
    // defaulting existing inventory to VAT-free avoids silently
    // inflating prices for pharmacies that don't set this up. Owners
    // can mark specific items 'vatable' as needed.
    `ALTER TABLE drugs ADD COLUMN IF NOT EXISTS tax_type VARCHAR(20) NOT NULL DEFAULT 'zero_rated'`,
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2) NOT NULL DEFAULT 18.00`,

    // Snapshot the tax type + computed VAT amount onto sale_items at the
    // moment of sale — same reasoning as unit_price already being
    // snapshotted there: a drug's tax_type or the pharmacy's vat_rate
    // could change later, but a receipt/VAT return must reflect what was
    // actually true at the time of that specific sale.
    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS tax_type VARCHAR(20) NOT NULL DEFAULT 'zero_rated'`,
    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0`,

    // =========================================================
    // UNIT OF MEASURE
    // Before this, `drugs.quantity` was a bare integer with no
    // defined meaning — one drug's "200" might be 200 loose tablets,
    // another's might be 200 boxes of 21. Nothing recorded which, so
    // stock deduction, reordering, and per-unit pricing were all
    // silently inconsistent between drugs.
    //
    // Fix: `quantity` is now ALWAYS in `unit_label` units (the
    // smallest unit the pharmacy actually sells/dispenses — tablet,
    // capsule, bottle, ml, piece, etc). `pack_size` is a separate,
    // optional convenience number: how many unit_label units come in
    // one pack as typically purchased from a supplier, so staff can
    // receive stock by entering "5 packs" instead of doing the
    // multiplication by hand — see GRN unit-of-measure UI.
    //
    // Defaults (unit_label='unit', pack_size=1) are a no-op for every
    // existing drug — "1 unit = 1 unit" — so nothing already in
    // inventory changes meaning or behaviour until an owner
    // deliberately sets a more specific unit on a drug.
    // =========================================================
    `ALTER TABLE drugs ADD COLUMN IF NOT EXISTS unit_label VARCHAR(30) NOT NULL DEFAULT 'unit'`,
    `ALTER TABLE drugs ADD COLUMN IF NOT EXISTS pack_size  INTEGER NOT NULL DEFAULT 1 CHECK (pack_size >= 1)`,

    // Snapshot the unit label onto sale_items too — same rationale as
    // tax_type/unit_price: a drug's unit_label could be edited later,
    // but a historical receipt/report line must keep showing what the
    // unit actually was at the moment of that sale.
    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS unit_label VARCHAR(30) NOT NULL DEFAULT 'unit'`,

    // =========================================================
    // DRUG CATALOG
    // A shared, canonical list of drugs (by generic name + strength +
    // form) that both a pharmacy's own `drugs` table and a supplier's
    // `marketplace_products` can optionally link to via catalog_id.
    //
    // Why: matching a pharmacy's low-stock drug to a supplier's listing
    // by free-text name (ILIKE) is fuzzy — it can match the wrong
    // strength/formulation, or miss an exact match entirely because a
    // pharmacy stocks it under a brand name a supplier doesn't use.
    // Linking both sides to the same catalog_id makes that match exact.
    //
    // This is an additive, backward-compatible migration: catalog_id is
    // nullable everywhere and existing rows are left unlinked. Matching
    // logic (see /api/marketplace/reorder-suggestions) prefers an exact
    // catalog_id match when present and falls back to the old text
    // match when it isn't — nothing breaks for unlinked data, and
    // every new listing/drug added through the typeahead gets exact
    // matching from day one.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS drug_catalog (
      id              SERIAL PRIMARY KEY,
      generic_name    VARCHAR(255) NOT NULL,
      brand_name      VARCHAR(255),
      category        VARCHAR(100) NOT NULL DEFAULT 'General',
      strength        VARCHAR(50),
      form            VARCHAR(50),
      unit            VARCHAR(50)  NOT NULL DEFAULT 'Pack',
      requires_rx     BOOLEAN      NOT NULL DEFAULT false,
      normalized_key  VARCHAR(400) NOT NULL,
      created_by_type VARCHAR(20),
      created_by_id   INTEGER,
      created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_drug_catalog_normkey ON drug_catalog(normalized_key)`,
    `CREATE INDEX IF NOT EXISTS idx_drug_catalog_generic ON drug_catalog(generic_name)`,
    `CREATE INDEX IF NOT EXISTS idx_drug_catalog_brand ON drug_catalog(brand_name)`,

    `ALTER TABLE drugs ADD COLUMN IF NOT EXISTS catalog_id INTEGER REFERENCES drug_catalog(id) ON DELETE SET NULL`,
    `ALTER TABLE marketplace_products ADD COLUMN IF NOT EXISTS catalog_id INTEGER REFERENCES drug_catalog(id) ON DELETE SET NULL`,
    `CREATE INDEX IF NOT EXISTS idx_drugs_catalog ON drugs(catalog_id)`,
    `CREATE INDEX IF NOT EXISTS idx_mkt_products_catalog ON marketplace_products(catalog_id)`,

    // =========================================================
    // DHIS2 SETTINGS — per-pharmacy connection config.
    // MedVault is multi-tenant: each pharmacy/facility reports to
    // its own country/ministry DHIS2 instance with its own org
    // unit and credentials, so this cannot be a single shared
    // config — it's one row per pharmacy.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS dhis2_settings (
      id                SERIAL PRIMARY KEY,
      pharmacy_id       INTEGER NOT NULL UNIQUE REFERENCES pharmacies(id) ON DELETE CASCADE,
      base_url          VARCHAR(500),
      username          VARCHAR(255),
      password_enc      TEXT,
      org_unit_uid      VARCHAR(50),
      element_map       JSONB NOT NULL DEFAULT '{}',
      is_active         BOOLEAN NOT NULL DEFAULT false,
      updated_by        INTEGER REFERENCES users(id),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // =========================================================
    // EFRIS SETTINGS — per-pharmacy URA e-invoicing config
    // MedVault does NOT integrate with URA's raw EFRIS API directly.
    // Each pharmacy signs up independently with an EFRIS-accredited
    // aggregator (e.g. EFRISBuddy at efris.dev) and pastes their own
    // API credentials here. MedVault only stores/uses those credentials
    // to submit invoices on that pharmacy's behalf — it is never a
    // party to the pharmacy's URA/aggregator contract or billing.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS efris_settings (
      id             SERIAL PRIMARY KEY,
      pharmacy_id    INTEGER NOT NULL UNIQUE REFERENCES pharmacies(id) ON DELETE CASCADE,
      provider       VARCHAR(50) NOT NULL DEFAULT 'efrisbuddy',
      environment    VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      api_key_enc    TEXT,
      client_id      VARCHAR(255),
      tin            VARCHAR(50),
      device_no      VARCHAR(100),
      is_active      BOOLEAN NOT NULL DEFAULT false,
      updated_by     INTEGER REFERENCES users(id),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // Log of every invoice submission attempt — needed for reconciliation
    // if URA/aggregator confirms an invoice MedVault's own sales table
    // shows differently, and to avoid double-submitting the same sale.
    `CREATE TABLE IF NOT EXISTS efris_submissions (
      id            SERIAL PRIMARY KEY,
      pharmacy_id   INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      sale_id       INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      status        VARCHAR(20) NOT NULL DEFAULT 'pending',
      fdn           VARCHAR(100),
      invoice_id    VARCHAR(100),
      qr_code_url   TEXT,
      request_payload  JSONB,
      response_payload JSONB,
      error         TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_efris_sub_pharmacy ON efris_submissions(pharmacy_id, created_at DESC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_efris_sub_sale ON efris_submissions(sale_id) WHERE sale_id IS NOT NULL`,

    // =========================================================
    // DHIS2 PHASE 4 — HIV/ART, PMTCT, TB PROGRAM DATA
    // These feed Uganda's national ART Cohort, PMTCT, and TB
    // program indicators via DHIS2/NDW export. Nothing here is
    // reported unless a facility actually enters this data —
    // the export layer must never fabricate or infer these from
    // general consultation/lab data alone.
    // =========================================================

    // Tag lab tests as a specific program category (viral_load, cd4,
    // gene_xpert/tb, etc.) so exports can find "the viral load test"
    // rather than guessing from a free-text test name.
    `ALTER TABLE lab_tests ADD COLUMN IF NOT EXISTS program_category VARCHAR(50) DEFAULT 'general'`,

    // ART enrollment — one row per patient's HIV treatment episode.
    `CREATE TABLE IF NOT EXISTS art_enrollments (
      id                 SERIAL PRIMARY KEY,
      org_id             INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id        INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id         INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      art_number         VARCHAR(100),
      regimen            VARCHAR(100),
      regimen_line       VARCHAR(20) DEFAULT 'first_line',
      start_date         DATE NOT NULL,
      status             VARCHAR(30) NOT NULL DEFAULT 'active',
      status_date        DATE,
      transfer_facility  VARCHAR(255),
      notes              TEXT,
      created_by         INTEGER REFERENCES users(id),
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_art_pharmacy ON art_enrollments(pharmacy_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_art_patient  ON art_enrollments(patient_id)`,

    // Viral load results — linked to lab_results when available, but
    // kept as its own table so date/value/suppression status are
    // explicit and don't depend on parsing free-text lab result values.
    `CREATE TABLE IF NOT EXISTS viral_load_results (
      id               SERIAL PRIMARY KEY,
      art_enrollment_id INTEGER NOT NULL REFERENCES art_enrollments(id) ON DELETE CASCADE,
      pharmacy_id      INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      lab_result_id    INTEGER REFERENCES lab_results(id) ON DELETE SET NULL,
      sample_date      DATE NOT NULL,
      result_date      DATE,
      copies_per_ml    NUMERIC,
      is_suppressed    BOOLEAN,
      notes            TEXT,
      created_by       INTEGER REFERENCES users(id),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_vl_enrollment ON viral_load_results(art_enrollment_id, sample_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_vl_pharmacy   ON viral_load_results(pharmacy_id, sample_date DESC)`,

    // PMTCT enrollment — mother-centric, optionally linked to an infant
    // patient record once born.
    `CREATE TABLE IF NOT EXISTS pmtct_enrollments (
      id                SERIAL PRIMARY KEY,
      org_id            INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id       INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      mother_patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      infant_patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
      hiv_status        VARCHAR(30),
      art_enrollment_id INTEGER REFERENCES art_enrollments(id) ON DELETE SET NULL,
      lmp_date          DATE,
      edd_date          DATE,
      delivery_date     DATE,
      infant_prophylaxis VARCHAR(100),
      infant_test_result VARCHAR(30),
      status            VARCHAR(30) NOT NULL DEFAULT 'active',
      notes             TEXT,
      created_by        INTEGER REFERENCES users(id),
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_pmtct_pharmacy ON pmtct_enrollments(pharmacy_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_pmtct_mother   ON pmtct_enrollments(mother_patient_id)`,

    // TB screening — one row per screening event, distinct from a
    // full consultation since screening happens at every visit.
    `CREATE TABLE IF NOT EXISTS tb_screenings (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id     INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      consultation_id INTEGER REFERENCES consultations(id) ON DELETE SET NULL,
      screening_date  DATE NOT NULL DEFAULT CURRENT_DATE,
      symptoms        JSONB NOT NULL DEFAULT '[]',
      presumptive_tb  BOOLEAN NOT NULL DEFAULT false,
      referred_for_test BOOLEAN NOT NULL DEFAULT false,
      test_result     VARCHAR(30),
      treatment_started BOOLEAN NOT NULL DEFAULT false,
      notes           TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_tb_pharmacy ON tb_screenings(pharmacy_id, screening_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_tb_patient  ON tb_screenings(patient_id)`,

    // Counters for atomic ART/PMTCT numbering, same pattern as other counters
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS art_counter INTEGER NOT NULL DEFAULT 0`,

    // =========================================================
    // E-PRESCRIPTIONS — portable, QR-coded prescriptions that any
    // pharmacy can fulfill, whether or not they use MedVault. Not
    // dependent on a national interoperability network (none exists
    // operationally in Uganda yet) — this is a self-contained
    // artifact: a PDF with a human-readable prescription plus a QR
    // code encoding the same data as JSON, degrading gracefully to
    // "any pharmacist can read this" when the receiving pharmacy has
    // no software integration at all.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS e_prescriptions (
      id                  SERIAL PRIMARY KEY,
      code                VARCHAR(20) UNIQUE NOT NULL,
      org_id              INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id         INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id          INTEGER REFERENCES patients(id) ON DELETE SET NULL,
      prescription_id     INTEGER REFERENCES prescriptions(id) ON DELETE SET NULL,
      patient_display_name VARCHAR(255) NOT NULL,
      doctor_name         VARCHAR(255),
      doctor_license_no   VARCHAR(100),
      items               JSONB NOT NULL DEFAULT '[]',
      status              VARCHAR(30) NOT NULL DEFAULT 'issued',
      issued_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at          TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '6 months'),
      created_by          INTEGER REFERENCES users(id),
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_erx_pharmacy ON e_prescriptions(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_erx_code     ON e_prescriptions(code)`,
    `CREATE INDEX IF NOT EXISTS idx_erx_status   ON e_prescriptions(status)`,

    // Fulfillments — a prescription can be partially filled, and can be
    // filled by a pharmacy OTHER than the one that issued it (that's the
    // whole point). fulfilling_pharmacy_id is nullable + fulfilling_pharmacy_name
    // is a free-text fallback for a non-MedVault pharmacy recording a
    // fulfillment manually (e.g. via the public verify page).
    `CREATE TABLE IF NOT EXISTS e_prescription_fulfillments (
      id                       SERIAL PRIMARY KEY,
      e_prescription_id        INTEGER NOT NULL REFERENCES e_prescriptions(id) ON DELETE CASCADE,
      fulfilling_pharmacy_id   INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL,
      fulfilling_pharmacy_name VARCHAR(255),
      fulfilled_items          JSONB NOT NULL DEFAULT '[]',
      sale_id                  INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      fulfilled_by             INTEGER REFERENCES users(id),
      fulfilled_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_erxf_prescription ON e_prescription_fulfillments(e_prescription_id)`,

    // Counter for atomic, short, unguessable-enough code generation
    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS erx_counter INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS patient_phone VARCHAR(20)`,
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS doctor_phone VARCHAR(20)`,
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS recommended_pharmacy_id INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL`,

    // Referral hospitals (org plan = 'referral_partner') issue prescriptions
    // through their own placeholder pharmacy row (pharmacy_id, required),
    // but can additionally suggest a REAL dispensing pharmacy for the
    // patient. This is a suggestion only — fulfillment stays open to any
    // pharmacy — but a MedVault pharmacy that's recommended can see it as
    // a pending referral before the patient arrives.
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS recommended_pharmacy_id INTEGER REFERENCES pharmacies(id) ON DELETE SET NULL`,
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS patient_phone VARCHAR(50)`,
    `ALTER TABLE e_prescriptions ADD COLUMN IF NOT EXISTS doctor_phone VARCHAR(50)`,
    `CREATE INDEX IF NOT EXISTS idx_erx_recommended_pharmacy ON e_prescriptions(recommended_pharmacy_id, status)`,

    // =========================================================
    // SICKLE CELL SCREENING — paid add-on module (gated by
    // subscriptions.modules->>'sicklecell'). Covers both newborn
    // and community screening, since NGOs running this program
    // typically do both from the same intake form.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS sicklecell_screenings (
      id                       SERIAL PRIMARY KEY,
      org_id                   INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id              INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      patient_id               INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      screening_type           VARCHAR(20) NOT NULL DEFAULT 'community',
      screening_date           DATE NOT NULL DEFAULT CURRENT_DATE,
      test_method              VARCHAR(30),
      genotype_result           VARCHAR(20),
      symptomatic               BOOLEAN NOT NULL DEFAULT false,
      family_history            TEXT,
      counseling_given          BOOLEAN NOT NULL DEFAULT false,
      referred_for_management   BOOLEAN NOT NULL DEFAULT false,
      referral_facility         VARCHAR(255),
      follow_up_date            DATE,
      notes                     TEXT,
      created_by                INTEGER REFERENCES users(id),
      created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sicklecell_pharmacy ON sicklecell_screenings(pharmacy_id, screening_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_sicklecell_patient  ON sicklecell_screenings(patient_id)`,

    // Per-org feature-module entitlements (paid add-ons like Sickle
    // Cell that aren't included in every base subscription). Empty
    // object = no add-ons; e.g. '{"sicklecell": true}' enables it.
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS modules JSONB NOT NULL DEFAULT '{}'`,

    // =========================================================
    // ADR REPORTS — NDA Pharmacovigilance (Uganda)
    // Structured capture matching the official NDA ADR/AEFI
    // reporting form (Appendix 3, DPS/GDL/013). No public NDA
    // API exists yet, so submission stays manual — this table
    // backs an in-app form + generated PDF matching that layout.
    // =========================================================
    `CREATE TABLE IF NOT EXISTS adr_reports (
      id                     SERIAL PRIMARY KEY,
      pharmacy_id            INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      report_number          VARCHAR(50),
      report_type            VARCHAR(20) NOT NULL DEFAULT 'initial',
      seriousness            VARCHAR(20) NOT NULL DEFAULT 'not_serious',
      product_type           VARCHAR(20) NOT NULL DEFAULT 'drug',
      patient_initials       VARCHAR(10),
      patient_gender         VARCHAR(10),
      patient_weight_kg      NUMERIC(6,2),
      pregnancy_status       VARCHAR(10),
      patient_dob            DATE,
      patient_age_at_onset   VARCHAR(20),
      medical_history        TEXT,
      medicines              JSONB NOT NULL DEFAULT '[]',
      reaction_description   TEXT,
      onset_date             DATE,
      onset_time             VARCHAR(20),
      stopped_date           DATE,
      lab_results             TEXT,
      seriousness_reason     JSONB NOT NULL DEFAULT '[]',
      action_taken           VARCHAR(30),
      outcome                VARCHAR(30),
      causality              VARCHAR(30),
      reporter_name          VARCHAR(100),
      reporter_contact       VARCHAR(100),
      reporter_designation   VARCHAR(50),
      institution             VARCHAR(255),
      district               VARCHAR(50),
      status                 VARCHAR(20) NOT NULL DEFAULT 'draft',
      created_by             INTEGER REFERENCES users(id),
      created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    `CREATE INDEX IF NOT EXISTS idx_adr_pharmacy ON adr_reports(pharmacy_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_adr_status ON adr_reports(pharmacy_id, status)`,

    `ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS adr_counter INTEGER NOT NULL DEFAULT 0`,

    // MULTI-BUSINESS-TYPE SUPPORT (Phase 1)
    `ALTER TABLE organisations ADD COLUMN IF NOT EXISTS business_type VARCHAR(50) NOT NULL DEFAULT 'pharmacy'`,

    // =========================================================
    // BAR MODULE (Phase 4) — gated by subscriptions.modules->>'bar'.
    // Tables + Orders + Kitchen (kitchen is just order_items where
    // status='pending', no separate table needed for that view).
    // =========================================================
    `CREATE TABLE IF NOT EXISTS bar_tables (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      table_number   VARCHAR(20) NOT NULL,
      capacity       INTEGER NOT NULL DEFAULT 4,
      status         VARCHAR(20) NOT NULL DEFAULT 'available',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_tables_pharmacy ON bar_tables(pharmacy_id, status)`,

    `CREATE TABLE IF NOT EXISTS bar_orders (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      table_id       INTEGER REFERENCES bar_tables(id) ON DELETE SET NULL,
      status         VARCHAR(20) NOT NULL DEFAULT 'open',
      opened_by      INTEGER REFERENCES users(id),
      opened_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at      TIMESTAMPTZ,
      total_amount   NUMERIC(14,2) NOT NULL DEFAULT 0,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_orders_pharmacy ON bar_orders(pharmacy_id, status)`,

    `CREATE TABLE IF NOT EXISTS bar_order_items (
      id             SERIAL PRIMARY KEY,
      order_id       INTEGER NOT NULL REFERENCES bar_orders(id) ON DELETE CASCADE,
      item_name      VARCHAR(255) NOT NULL,
      quantity       INTEGER NOT NULL DEFAULT 1,
      unit_price     NUMERIC(14,2) NOT NULL DEFAULT 0,
      status         VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_order_items_order ON bar_order_items(order_id, status)`,

    // ── Bar menu catalog + stock (Phase 4, Step A) ──────────────
    // Separate from bar_order_items.item_name (free text) so that
    // orders can eventually reference a catalog item_id instead of
    // typed text — matching how Toast/Square/Lightspeed structure
    // menu catalog vs. stock tracking as two distinct concerns.
    `CREATE TABLE IF NOT EXISTS bar_menu_items (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      name           VARCHAR(255) NOT NULL,
      category       VARCHAR(100),
      price          NUMERIC(14,2) NOT NULL DEFAULT 0,
      active         BOOLEAN NOT NULL DEFAULT true,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_menu_items_pharmacy ON bar_menu_items(pharmacy_id, active)`,

    `CREATE TABLE IF NOT EXISTS bar_stock (
      id                  SERIAL PRIMARY KEY,
      menu_item_id        INTEGER NOT NULL REFERENCES bar_menu_items(id) ON DELETE CASCADE,
      quantity_on_hand    INTEGER NOT NULL DEFAULT 0,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(menu_item_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_stock_menu_item ON bar_stock(menu_item_id)`,
    `ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS menu_item_id INTEGER REFERENCES bar_menu_items(id) ON DELETE SET NULL`,
    `ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS seat_label VARCHAR(50)`,
`ALTER TABLE bar_menu_items ADD COLUMN IF NOT EXISTS unit VARCHAR(50)`,
`ALTER TABLE bar_menu_items ADD COLUMN IF NOT EXISTS cost_price NUMERIC(14,2)`,
`ALTER TABLE bar_menu_items ADD COLUMN IF NOT EXISTS supplier VARCHAR(255)`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS customer_name VARCHAR(255)`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(50)`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS tab_limit NUMERIC(14,2)`,
    `ALTER TABLE bar_payments ADD COLUMN IF NOT EXISTS type VARCHAR(20) NOT NULL DEFAULT 'payment'`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30)`,
    `ALTER TABLE bar_payments ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(14,2) NOT NULL DEFAULT 0`,

    // ── Bar payments (Phase 4, Step B) ──────────────────────────
    // A proper payment ledger rather than the single payment_method
    // string on bar_orders — supports split/partial payments (cash +
    // mobile money on one bill) and is also what the reporting
    // endpoints below aggregate over. bar_orders.payment_method is
    // kept as a legacy summary column (set to the method used, or
    // 'split' when more than one method was used on the same bill).
    `CREATE TABLE IF NOT EXISTS bar_payments (
      id             SERIAL PRIMARY KEY,
      order_id       INTEGER NOT NULL REFERENCES bar_orders(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      method         VARCHAR(30) NOT NULL,
      amount         NUMERIC(14,2) NOT NULL,
      reference      VARCHAR(100),
      tendered       NUMERIC(14,2),
      change_due     NUMERIC(14,2),
      received_by    INTEGER REFERENCES users(id),
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_payments_order ON bar_payments(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_bar_payments_pharmacy ON bar_payments(pharmacy_id, created_at)`,

    // ── Bar: manager-approved discounts, comps, and voids (Phase 4, Step C) ──
    // A PIN (not a full re-login) is how a manager approves a discount/comp/
    // void from behind the till without the cashier handing over their own
    // session — same pattern Toast/Square use. Every use is written to
    // bar_order_adjustments with both who requested it and which manager's
    // PIN authorised it, so unusual comp/void rates per staff member are
    // actually queryable instead of invisible.
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_pin_hash VARCHAR(255)`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS discount_reason VARCHAR(255)`,
    `ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ`,
    `ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS comped_at TIMESTAMPTZ`,
    `CREATE TABLE IF NOT EXISTS bar_order_adjustments (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      pharmacy_id    INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      order_id       INTEGER NOT NULL REFERENCES bar_orders(id) ON DELETE CASCADE,
      order_item_id  INTEGER REFERENCES bar_order_items(id) ON DELETE SET NULL,
      type           VARCHAR(20) NOT NULL, -- 'discount' | 'comp' | 'void_item' | 'void_order'
      amount         NUMERIC(14,2) NOT NULL DEFAULT 0,
      reason         VARCHAR(255) NOT NULL,
      requested_by   INTEGER REFERENCES users(id),
      approved_by    INTEGER REFERENCES users(id),
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_bar_adjustments_pharmacy ON bar_order_adjustments(pharmacy_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_bar_adjustments_requested_by ON bar_order_adjustments(requested_by)`,

    `CREATE TABLE IF NOT EXISTS whatsapp_sends (
      id SERIAL PRIMARY KEY,
      pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      type VARCHAR(30) NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_sends_pharmacy ON whatsapp_sends(pharmacy_id, type, sent_at)`,
    `ALTER TABLE whatsapp_sends ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id)`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_sends_customer ON whatsapp_sends(customer_id, type, sent_at)`,

    // ── Manual price add-on (pharmacy POS) ──────────────────
    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_amount NUMERIC(12,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_reason VARCHAR(255)`,

    `CREATE TABLE IF NOT EXISTS stock_movements (
      id                SERIAL PRIMARY KEY,
      organisation_id   INTEGER REFERENCES organisations(id),
      pharmacy_id       INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      warehouse_id      INTEGER REFERENCES warehouses(id),
      drug_id           INTEGER REFERENCES drugs(id),
      batch_id          INTEGER REFERENCES drug_batches(id),
      movement_type     VARCHAR(30) NOT NULL,
      reference_type    VARCHAR(30),
      reference_id      INTEGER,
      quantity_in       INTEGER NOT NULL DEFAULT 0,
      quantity_out      INTEGER NOT NULL DEFAULT 0,
      balance_after     INTEGER,
      unit_cost         NUMERIC(12,2),
      user_id           INTEGER REFERENCES users(id),
      device_id         VARCHAR(100),
      reason            TEXT,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_stock_movements_pharmacy_drug ON stock_movements(pharmacy_id, drug_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_stock_movements_batch ON stock_movements(batch_id)`,
    `CREATE INDEX IF NOT EXISTS idx_stock_movements_reference ON stock_movements(reference_type, reference_id)`,

    `CREATE TABLE IF NOT EXISTS sale_item_batch_allocations (
      id            SERIAL PRIMARY KEY,
      sale_item_id  INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
      batch_id      INTEGER REFERENCES drug_batches(id),
      quantity      INTEGER NOT NULL,
      unit_cost     NUMERIC(12,2) NOT NULL DEFAULT 0,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_batch_allocations_sale_item ON sale_item_batch_allocations(sale_item_id)`,

    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS total_cost NUMERIC(12,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS amount_tendered NUMERIC(14,2)`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS change_given NUMERIC(14,2)`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(40)`,
    `CREATE TABLE IF NOT EXISTS pos_returns (
      id            SERIAL PRIMARY KEY,
      pharmacy_id   INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
      sale_id       INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      user_id       INTEGER REFERENCES users(id),
      reason        TEXT NOT NULL,
      refund_method VARCHAR(30) NOT NULL,
      refund_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS pos_return_items (
      id           SERIAL PRIMARY KEY,
      return_id    INTEGER NOT NULL REFERENCES pos_returns(id) ON DELETE CASCADE,
      sale_item_id INTEGER NOT NULL,
      drug_id      INTEGER,
      drug_name    TEXT,
      quantity     INTEGER NOT NULL,
      amount       NUMERIC(12,2) NOT NULL DEFAULT 0,
      restocked    BOOLEAN NOT NULL DEFAULT FALSE
    )`,
    `CREATE TABLE IF NOT EXISTS pos_partners (
      id             SERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name           VARCHAR(100) NOT NULL,
      price_level_id INTEGER REFERENCES price_levels(id) ON DELETE SET NULL,
      commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
      active         BOOLEAN NOT NULL DEFAULT TRUE,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS pos_partner_payments (
      id          SERIAL PRIMARY KEY,
      partner_id  INTEGER NOT NULL REFERENCES pos_partners(id) ON DELETE CASCADE,
      amount      NUMERIC(14,2) NOT NULL,
      reference   VARCHAR(100),
      paid_on     DATE NOT NULL,
      recorded_by INTEGER REFERENCES users(id),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS pos_details JSONB`,
    `ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS pos_commission_rate NUMERIC(5,2)`,
    // One line per delivered marketplace order: what the supplier owes.
    `CREATE TABLE IF NOT EXISTS pos_commissions (
      order_id     INTEGER PRIMARY KEY REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
      supplier_id  INTEGER NOT NULL,
      order_amount NUMERIC(12,2) NOT NULL,
      rate         NUMERIC(5,2) NOT NULL,
      amount       NUMERIC(12,2) NOT NULL,
      paid_at      TIMESTAMPTZ,
      paid_ref     VARCHAR(100),
      paid_by      INTEGER,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Purchase records, kept on the existing goods-received tables.
    `ALTER TABLE grn ADD COLUMN IF NOT EXISTS pos_purchase_date DATE`,
    `ALTER TABLE grn ADD COLUMN IF NOT EXISTS pos_supplier_name VARCHAR(200)`,
    `ALTER TABLE grn ADD COLUMN IF NOT EXISTS pos_amount_paid NUMERIC(14,2)`,
    `ALTER TABLE grn ADD COLUMN IF NOT EXISTS pos_client_ref VARCHAR(80)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_grn_ref ON grn(pharmacy_id, pos_client_ref) WHERE pos_client_ref IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS pos_purchase_payments (
      id           SERIAL PRIMARY KEY,
      grn_id       INTEGER NOT NULL REFERENCES grn(id) ON DELETE RESTRICT,
      pharmacy_id  INTEGER NOT NULL,
      amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
      method       VARCHAR(20) NOT NULL,
      reference    VARCHAR(100),
      paid_by      INTEGER,
      paid_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS pos_purchase_files (
      grn_id       INTEGER PRIMARY KEY REFERENCES grn(id) ON DELETE RESTRICT,
      pharmacy_id  INTEGER NOT NULL,
      name         VARCHAR(120) NOT NULL,
      mime         VARCHAR(40) NOT NULL,
      data         TEXT NOT NULL,
      uploaded_by  INTEGER,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS pos_delivery_fee NUMERIC(12,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS pos_partner_id INTEGER`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS pos_order_no VARCHAR(60)`,
    `ALTER TABLE sales ADD COLUMN IF NOT EXISTS pos_commission NUMERIC(12,2) NOT NULL DEFAULT 0`,
    `CREATE INDEX IF NOT EXISTS idx_pos_returns_sale ON pos_returns(sale_id)`,
    `CREATE INDEX IF NOT EXISTS idx_pos_returns_pharmacy ON pos_returns(pharmacy_id, created_at DESC)`

  ];

  let ok = 0;
  let warn = 0;

  for (const s of stmts) {
    try {
      await query(s);
      ok++;
    } catch (e) {
      console.warn('Migration warn:', e.message.slice(0, 100));
      warn++;
    }
  }

  console.log(`✅ Migrations: ${ok} OK, ${warn} warnings`);
}

async function seedSuperAdmin() {
  try {
    const exists = await query(
      `SELECT id FROM organisations WHERE email = $1`,
      ['admin@medvault.ug']
    );

    if (exists.rows.length > 0) {
      console.log('✅ Super admin exists');
      return;
    }

    const { hash } = require('../core/password');

    const pw = await hash('MedVault2026!');

    const org = await query(
      `INSERT INTO organisations
      (name, owner_name, email, phone, plan)
      VALUES ($1,$2,$3,$4,$5)
      RETURNING id`,
      [
        'MedVault Platform',
        'Super Admin',
        'admin@medvault.ug',
        '+256700000000',
        'enterprise'
      ]
    );

    const oid = org.rows[0].id;

    const ph = await query(
      `INSERT INTO pharmacies
      (organisation_id, name, address, is_head_office)
      VALUES ($1,$2,$3,$4)
      RETURNING id`,
      [
        oid,
        'MedVault HQ',
        'Kampala Uganda',
        true
      ]
    );

    const pid = ph.rows[0].id;

    await query(
      `INSERT INTO users
      (organisation_id, pharmacy_id, name, email, password_hash, role)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        oid,
        pid,
        'Super Admin',
        'admin@medvault.ug',
        pw,
        'super_admin'
      ]
    );

    await query(
      `INSERT INTO subscriptions
      (organisation_id, plan, status)
      VALUES ($1,$2,$3)`,
      [
        oid,
        'enterprise',
        'active'
      ]
    );

    console.log('✅ Super admin: admin@medvault.ug / MedVault2026!');

  } catch (e) {
    console.error('Seed error:', e.message);
  }
}

async function getNextReceiptNumber(pharmacyId) {
  // ── Atomic increment — single UPDATE avoids any race condition ──────────
  // If receipt_counter was backfilled to MAX(existing suffix), this will
  // always produce a number higher than any previously issued receipt.
  const r = await query(
    `UPDATE pharmacies
        SET receipt_counter = receipt_counter + 1
      WHERE id = $1
      RETURNING receipt_counter`,
    [pharmacyId]
  );

  if (!r.rows.length) {
    // Pharmacy not found — fall back to timestamp-based unique string
    // so the sale is never blocked by a missing pharmacy row.
    return `RCP-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  }

  const n = r.rows[0].receipt_counter;
  return `RCP-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── getNextPoNumber — atomic PO number generator ─────────────────────────
async function getNextPoNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET po_counter = po_counter + 1 WHERE id = $1 RETURNING po_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `PO-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].po_counter;
  return `PO-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── getNextGrnNumber — atomic GRN number generator ────────────────────────
async function getNextGrnNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET grn_counter = grn_counter + 1 WHERE id = $1 RETURNING grn_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `GRN-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].grn_counter;
  return `GRN-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── getNextReturnNumber — atomic return number generator ──────────────────
async function getNextReturnNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET return_counter = return_counter + 1 WHERE id = $1 RETURNING return_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `RTN-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].return_counter;
  return `RTN-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── getNextWarehouseTransferNumber ────────────────────────────────────────
async function getNextWarehouseTransferNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET wt_counter = wt_counter + 1 WHERE id = $1 RETURNING wt_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `WTR-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].wt_counter;
  return `WTR-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

async function getNextAdrNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET adr_counter = adr_counter + 1 WHERE id = $1 RETURNING adr_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `ADR-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].adr_counter;
  return `ADR-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── generateUniqueErxCode — random (NOT sequential) code for
// e-prescriptions. Sequential codes are enumerable — anyone could
// try RX-0001, RX-0002... and pull up other patients' prescriptions
// via the public verify endpoint. Random + a uniqueness check avoids that.
const crypto = require('crypto');
async function generateUniqueErxCode() {
  for (let i = 0; i < 5; i++) {
    const code = 'RX-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const existing = await query(`SELECT id FROM e_prescriptions WHERE code = $1`, [code]);
    if (!existing.rows.length) return code;
  }
  // Extremely unlikely fallback after 5 collisions
  return 'RX-' + Date.now().toString(36).toUpperCase();
}

async function getNextMktOrderNumber(pharmacyId) {
  const r = await query(
    `UPDATE pharmacies SET mkt_order_counter = mkt_order_counter + 1 WHERE id = $1 RETURNING mkt_order_counter`,
    [pharmacyId]
  );
  if (!r.rows.length) return `MKT-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;
  const n = r.rows[0].mkt_order_counter;
  return `MKT-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

// ── getPool export — used by routes that need a client for transactions ──
module.exports = {
  query,
  pool: { connect: () => getPool().connect() },   // safe lazy proxy
  runMigrations,
  seedSuperAdmin,
  getNextReceiptNumber,
  getNextPoNumber,
  getNextGrnNumber,
  getNextReturnNumber,
  getNextWarehouseTransferNumber,
  getNextMktOrderNumber,
  getNextAdrNumber,
  generateUniqueErxCode,
};
