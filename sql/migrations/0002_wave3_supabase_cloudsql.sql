-- WashBizPro Wave 3 — Cloud SQL / PostgreSQL First-Class Schema Migration
-- Idempotent (safe to re-run). Complements Drizzle shared/schema.ts.

CREATE TABLE IF NOT EXISTS storefront_sites (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  slug VARCHAR(120) NOT NULL UNIQUE,
  custom_domain VARCHAR(255),
  archetype VARCHAR(60) NOT NULL DEFAULT 'express_neighborhood',
  headline TEXT NOT NULL DEFAULT 'Fresh Laundry, Handled Same Day',
  subheadline TEXT,
  theme_tokens JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo_schema JSONB NOT NULL DEFAULT '{}'::jsonb,
  llm_info_md TEXT,
  published BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS b2b_commercial_accounts (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  industry VARCHAR(60) NOT NULL DEFAULT 'hospitality',
  contact_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  contracted_rate_per_lb DECIMAL(10, 2) NOT NULL DEFAULT 1.85,
  net_terms_days INTEGER NOT NULL DEFAULT 30,
  credit_limit DECIMAL(12, 2) NOT NULL DEFAULT 5000.00,
  tax_exempt BOOLEAN NOT NULL DEFAULT false,
  tax_exempt_cert TEXT,
  status VARCHAR(30) NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS b2b_invoices (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  account_id VARCHAR NOT NULL REFERENCES b2b_commercial_accounts(id) ON DELETE CASCADE,
  invoice_number VARCHAR(40) NOT NULL UNIQUE,
  subtotal DECIMAL(12, 2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  amount_paid DECIMAL(12, 2) NOT NULL DEFAULT 0,
  due_date TIMESTAMP NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'open',
  line_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  stripe_invoice_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS smart_lockers (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  bay_code VARCHAR(24) NOT NULL,
  size VARCHAR(20) NOT NULL DEFAULT 'large',
  status VARCHAR(24) NOT NULL DEFAULT 'available',
  order_id VARCHAR,
  customer_phone VARCHAR(30),
  pin_hash TEXT,
  assigned_at TIMESTAMP,
  picked_up_at TIMESTAMP,
  UNIQUE (laundromat_id, bay_code)
);

CREATE TABLE IF NOT EXISTS ai_receptionist_calls (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  channel VARCHAR(20) NOT NULL DEFAULT 'sms',
  caller_phone VARCHAR(40),
  caller_name TEXT,
  intent VARCHAR(40) NOT NULL,
  inbound_message TEXT NOT NULL,
  ai_reply TEXT NOT NULL,
  quoted_amount DECIMAL(10, 2),
  booked_order_id VARCHAR,
  handoff_required BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_automations (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trigger_type VARCHAR(40) NOT NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'sms',
  template_body TEXT NOT NULL,
  discount_code VARCHAR(40),
  enabled BOOLEAN NOT NULL DEFAULT true,
  sent_count INTEGER NOT NULL DEFAULT 0,
  converted_count INTEGER NOT NULL DEFAULT 0,
  revenue_attributed DECIMAL(12, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS utility_meter_readings (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  reading_date DATE NOT NULL,
  water_gallons DECIMAL(12, 2) NOT NULL DEFAULT 0,
  gas_ccf DECIMAL(12, 2) NOT NULL DEFAULT 0,
  electric_kwh DECIMAL(12, 2) NOT NULL DEFAULT 0,
  water_cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
  gas_cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
  electric_cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
  anomaly_score DECIMAL(6, 2) NOT NULL DEFAULT 0,
  leak_alert BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS service_guy_diagnoses (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  machine_label TEXT NOT NULL,
  brand VARCHAR(60) NOT NULL,
  error_code VARCHAR(30) NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL,
  recommended_part TEXT,
  estimated_cost DECIMAL(10, 2),
  photo_url TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS firebase_sync_outbox (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  collection_name VARCHAR(80) NOT NULL,
  doc_id VARCHAR(120) NOT NULL,
  operation VARCHAR(16) NOT NULL DEFAULT 'upsert',
  payload JSONB NOT NULL,
  synced_at TIMESTAMP,
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_b2b_accounts_store ON b2b_commercial_accounts(laundromat_id);
CREATE INDEX IF NOT EXISTS idx_b2b_invoices_store_status ON b2b_invoices(laundromat_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_calls_store_created ON ai_receptionist_calls(laundromat_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_utility_store_date ON utility_meter_readings(laundromat_id, reading_date DESC);
CREATE INDEX IF NOT EXISTS idx_firebase_outbox_pending ON firebase_sync_outbox(synced_at) WHERE synced_at IS NULL;
