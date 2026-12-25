-- WashBizPro Wave 4 — RBAC WDF Pricing Locks, Audit Log & Multi-API Intelligence Cache
-- Idempotent PostgreSQL migration (safe to re-run).

CREATE TABLE IF NOT EXISTS wdf_pricing_permission_grants (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by_user_id VARCHAR NOT NULL REFERENCES users(id),
  max_delta_pct DECIMAL(5, 2) NOT NULL DEFAULT 10.00,
  min_rate_per_lb DECIMAL(10, 2) NOT NULL DEFAULT 1.00,
  max_rate_per_lb DECIMAL(10, 2) NOT NULL DEFAULT 6.00,
  notes TEXT,
  expires_at TIMESTAMP,
  revoked_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wdf_pricing_audit_log (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  actor_user_id VARCHAR,
  actor_email VARCHAR(255),
  actor_role VARCHAR(40) NOT NULL DEFAULT 'staff',
  outcome VARCHAR(20) NOT NULL, -- 'allowed' | 'denied'
  source VARCHAR(40) NOT NULL DEFAULT 'manual_slider', -- 'manual_slider' | 'ai_recommendation' | 'override_request'
  old_rate_per_lb DECIMAL(10, 2) NOT NULL,
  new_rate_per_lb DECIMAL(10, 2) NOT NULL,
  delta_pct DECIMAL(8, 2) NOT NULL,
  reason TEXT,
  denial_code VARCHAR(60),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wdf_pricing_override_requests (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid()::text,
  laundromat_id VARCHAR NOT NULL REFERENCES laundromats(id) ON DELETE CASCADE,
  requested_by_user_id VARCHAR,
  requested_by_email VARCHAR(255),
  current_rate_per_lb DECIMAL(10, 2) NOT NULL,
  requested_rate_per_lb DECIMAL(10, 2) NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  reviewed_by_email VARCHAR(255),
  reviewed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pricing_intel_cache (
  cache_key VARCHAR(180) PRIMARY KEY,
  payload JSONB NOT NULL,
  sources_live_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pricing_grants_lookup
  ON wdf_pricing_permission_grants(laundromat_id, user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pricing_audit_store_time
  ON wdf_pricing_audit_log(laundromat_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pricing_override_status
  ON wdf_pricing_override_requests(laundromat_id, status);
