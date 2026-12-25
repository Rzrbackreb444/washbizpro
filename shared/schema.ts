import { sql } from "drizzle-orm";
import { pgTable, text, varchar, integer, boolean, jsonb, timestamp, decimal, index, uniqueIndex, serial, bigint } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// ============================================================================
// WashBizPro schema — carved from washbizhub3 shared/schema.ts (POS slice only)
// ============================================================================

export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => ({
    expireIdx: index("IDX_session_expire").on(table.expire),
  })
);

// Users table with Replit Auth + Stripe subscription support
// IMPORTANT: This table is mandatory for Replit Auth, don't drop it.
export const users = pgTable("users", {
  // Keep varchar UUID for existing data compatibility
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  
  // Replit Auth fields
  email: varchar("email").unique(), // Nullable - some OAuth providers don't have emails
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  username: varchar("username").unique(), // Public display name for forum
  
  // Email/Password Auth fields
  passwordHash: text("password_hash"), // For email/password auth (bcrypt hashed)
  emailVerified: boolean("email_verified").default(false),
  emailVerificationToken: text("email_verification_token"),
  emailVerificationExpires: timestamp("email_verification_expires"),
  passwordResetToken: text("password_reset_token"),
  passwordResetExpires: timestamp("password_reset_expires"),
  
  // OAuth / Firebase Provider IDs
  firebaseUid: text("firebase_uid").unique(), // Firebase Auth UID
  googleId: varchar("google_id").unique(), // Google OAuth user ID
  
  // Personal/Contact Information
  phone: varchar("phone"),
  bio: text("bio"),
  tagline: varchar("tagline"), // Short bio for forum posts
  timezone: varchar("timezone").default("America/New_York"),
  
  // Business Information
  companyName: varchar("company_name"),
  role: varchar("role"), // Owner, Operator, Investor, Broker, Vendor, etc.
  industry: varchar("industry"), // Laundromat, Car Wash, Dry Cleaner, Multi-Unit
  numberOfLocations: integer("number_of_locations").default(1),
  
  // User Preferences
  preferredCurrency: varchar("preferred_currency").default("USD"), // USD, EUR, GBP, JPY, CNY, AUD, CAD
  preferredLanguage: varchar("preferred_language").default("en"), // en, es, fr, de, zh, ja
  
  // WashBizHub subscription fields
  isPro: boolean("is_pro").default(false).notNull(),
  isAdmin: boolean("is_admin").default(false).notNull(),
  subscriptionTier: text("subscription_tier").default("free"), // "free", "accelerate", "scale", "summit"
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  trialEndDate: timestamp("trial_end_date"), // End date of free trial period
  
  // AI Consultant subscription (separate from platform subscription)
  aiConsultantTier: text("ai_consultant_tier").default("free"), // "free", "pro", "enterprise"
  aiMonthlyQuota: integer("ai_monthly_quota").default(10), // Free: 10, Pro: 500, Enterprise: 999999
  aiMessagesUsed: integer("ai_messages_used").default(0).notNull(),
  aiQuotaResetDate: timestamp("ai_quota_reset_date").default(sql`NOW() + INTERVAL '1 month'`),
  
  // CLEANBI subscription (dedicated field synced with Stripe)
  cleanbiTier: text("cleanbi_tier").default("free"), // "free", "pro", "enterprise", "white_label", "api_basic", "api_pro", "api_enterprise"
  cleanbiSubscriptionId: text("cleanbi_subscription_id"), // Stripe subscription ID for CLEANBI
  cleanbiSubscriptionStatus: text("cleanbi_subscription_status"), // "active", "canceled", "past_due", etc.
  cleanbiQuotaResetDate: timestamp("cleanbi_quota_reset_date").default(sql`NOW() + INTERVAL '1 month'`),
  
  // User Storage (for calculators, analyses, saved items)
  storageUsedBytes: bigint("storage_used_bytes", { mode: "number" }).default(0), // Current storage used in bytes
  storageLimitBytes: bigint("storage_limit_bytes", { mode: "number" }).default(1073741824), // 1GB default for Pro (1024*1024*1024)
  storageAddonPurchased: boolean("storage_addon_purchased").default(false), // Has purchased extra storage
  
  // Onboarding & Getting Started
  onboardingCompleted: boolean("onboarding_completed").default(false),
  onboardingStep: integer("onboarding_step").default(0), // Current step in wizard (0 = not started)
  onboardingChecklist: jsonb("onboarding_checklist").default(sql`'{"profileComplete":false,"locationAdded":false,"machinesAdded":false,"firstSaleComplete":false,"teamInvited":false}'::jsonb`),
  
  // Referral Program
  referralCode: varchar("referral_code").unique(),
  referredBy: varchar("referred_by"),
  
  // Timestamps
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Backlink Tracker Table
export const laundromats = pgTable("laundromats", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  zipCode: text("zip_code").notNull(),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  phone: text("phone"),
  hours: jsonb("hours"), // Operating hours
  featured: boolean("featured").default(false).notNull(),
  verified: boolean("verified").default(false).notNull(),
  wdfPricingConfig: jsonb("wdf_pricing_config"), // WDF per-pound pricing configuration
  settings: jsonb("settings"), // Wave A store settings: turnaround targets, notification templates
  // The store's OWN Stripe account (Stripe Connect). Customer card money is
  // charged directly on it, never on the WashBizPro account.
  stripeAccountId: text("stripe_account_id"),
  stripeChargesEnabled: boolean("stripe_charges_enabled").default(false).notNull(),
});

export const machines = pgTable("machines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id),
  locationId: varchar("location_id"), // Laundromat location
  
  // Machine Details
  machineType: text("machine_type").notNull(), // "washer", "dryer", "combo"
  manufacturer: text("manufacturer"),
  model: text("model"),
  serialNumber: text("serial_number"),
  capacity: decimal("capacity", { precision: 5, scale: 2 }), // Pounds
  
  // Integration
  iotDeviceId: text("iot_device_id").unique(), // IoT hardware ID
  connectionStatus: text("connection_status").default("offline"), // "online", "offline", "error"
  firmwareVersion: text("firmware_version"),
  lastPing: timestamp("last_ping"),
  
  // Pricing
  pricePerCycle: decimal("price_per_cycle", { precision: 6, scale: 2 }),
  currentPrice: decimal("current_price", { precision: 6, scale: 2 }), // Dynamic pricing
  
  // Usage Analytics
  totalCycles: integer("total_cycles").default(0).notNull(),
  totalRevenue: decimal("total_revenue", { precision: 10, scale: 2 }).default("0").notNull(),
  avgTurnsPerDay: decimal("avg_turns_per_day", { precision: 5, scale: 2 }),
  
  // Status
  operationalStatus: text("operational_status").default("operational"), // "operational", "maintenance", "out_of_service"
  lastServiceDate: timestamp("last_service_date"),
  nextServiceDate: timestamp("next_service_date"),
  
  // ROI Tracking
  purchasePrice: decimal("purchase_price", { precision: 10, scale: 2 }),
  installDate: timestamp("install_date"),
  warrantyExpiration: timestamp("warranty_expiration"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const machineSensorData = pgTable("machine_sensor_data", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  machineId: varchar("machine_id").references(() => machines.id),
  
  // Sensor Readings
  temperature: decimal("temperature", { precision: 5, scale: 2 }), // Celsius
  vibration: decimal("vibration", { precision: 7, scale: 4 }), // G-force
  humidity: decimal("humidity", { precision: 5, scale: 2 }), // Percentage
  waterPressure: decimal("water_pressure", { precision: 6, scale: 2 }), // PSI
  powerConsumption: decimal("power_consumption", { precision: 8, scale: 2 }), // Watts
  
  // Operational Metrics
  cycleTime: integer("cycle_time"), // Seconds
  waterUsage: decimal("water_usage", { precision: 6, scale: 2 }), // Gallons
  errorCodes: jsonb("error_codes"), // Array of fault codes
  
  // Anomaly Detection
  anomalyScore: decimal("anomaly_score", { precision: 5, scale: 4 }), // 0-1, AI-generated
  predictedFailure: text("predicted_failure"), // "bearing", "motor", "pump", "valve", null
  daysToFailure: integer("days_to_failure"), // AI prediction
  
  timestamp: timestamp("timestamp").defaultNow().notNull(),
});

export const posTransactions = pgTable("pos_transactions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Customer Information
  customerId: varchar("customer_id"), // Can be guest (null)
  customerName: text("customer_name"),
  customerPhone: varchar("customer_phone"),
  customerEmail: varchar("customer_email"),
  
  // Transaction Details
  transactionNumber: text("transaction_number").notNull().unique(), // e.g., "TXN-2025-001234"
  orderType: text("order_type").notNull(), // "wash_dry_fold", "dry_cleaning", "alterations", "pickup_delivery"
  status: text("status").notNull().default("pending"), // "pending", "weighing", "processing", "ready", "completed", "cancelled"
  
  // Pricing (per-pound model)
  totalWeight: decimal("total_weight", { precision: 10, scale: 2 }), // Pounds
  pricePerPound: decimal("price_per_pound", { precision: 10, scale: 2 }), // $1.25-$2.25
  subtotal: decimal("subtotal", { precision: 10, scale: 2 }).notNull(),
  tax: decimal("tax", { precision: 10, scale: 2 }).default("0.00"),
  discount: decimal("discount", { precision: 10, scale: 2 }).default("0.00"),
  total: decimal("total", { precision: 10, scale: 2 }).notNull(),
  
  // Payment
  paymentMethod: text("payment_method"), // "cash", "card", "account", "online"
  paymentStatus: text("payment_status").default("unpaid"), // "unpaid", "paid", "refunded", "partially_refunded"
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  // Which connected Stripe account that intent lives on. Null on orders
  // charged before stores had their own accounts.
  stripeAccountId: text("stripe_account_id"),
  // Dollars given back so far. Net sales = total - refundedAmount.
  refundedAmount: decimal("refunded_amount", { precision: 10, scale: 2 }).default("0.00").notNull(),
  // Wave P1: dollars actually collected so far. A weigh-after pre-auth
  // capture that settles less than the final total (final > hold) records
  // the captured part here; paymentStatus stays "unpaid" until the full
  // server total is collected. Defaults to 0 — pre-P1 rows are unaffected.
  paidAmount: decimal("paid_amount", { precision: 10, scale: 2 }).default("0.00"),
  
  // Processing
  assignedTo: varchar("assigned_to").references(() => users.id), // Attendant
  machineIds: text("machine_ids").array(), // Machines used for this order
  
  // Timing
  dropoffTime: timestamp("dropoff_time"),
  promisedTime: timestamp("promised_time"),
  completedTime: timestamp("completed_time"),
  pickedupTime: timestamp("pickedup_time"),
  
  // Notes
  specialInstructions: text("special_instructions"),
  internalNotes: text("internal_notes"),

  // Wave A: per-order photos (WDF intake / scan-to-weight evidence)
  photoUrls: text("photo_urls").array(),

  // Wave A: WDF pricing inputs snapshot { serviceTier, includeDelivery,
  // addOnIds, promoCode } so a confirmed scale weight can reprice the
  // order from the exact inputs it was created with.
  wdfDetails: jsonb("wdf_details"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("pos_transactions_laundromat_idx").on(table.laundromatId),
  customerIdx: index("pos_transactions_customer_idx").on(table.customerId),
  statusIdx: index("pos_transactions_status_idx").on(table.status),
  createdAtIdx: index("pos_transactions_created_at_idx").on(table.createdAt),
}));

export const posItems = pgTable("pos_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  
  // Item Details
  itemType: text("item_type").notNull(), // "wash_dry_fold", "dry_clean_piece", "alteration", "supply"
  description: text("description").notNull(),
  quantity: integer("quantity").notNull().default(1),
  
  // Pricing
  weight: decimal("weight", { precision: 10, scale: 2 }), // For per-pound items
  pricePerPound: decimal("price_per_pound", { precision: 10, scale: 2 }),
  unitPrice: decimal("unit_price", { precision: 10, scale: 2 }),
  subtotal: decimal("subtotal", { precision: 10, scale: 2 }).notNull(),
  
  // Processing
  status: text("status").notNull().default("pending"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  transactionIdx: index("pos_items_transaction_idx").on(table.transactionId),
}));

export const weighEvents = pgTable("weigh_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  
  // Weight Data
  weight: decimal("weight", { precision: 10, scale: 2 }).notNull(), // Pounds
  scaleId: text("scale_id"), // Hardware scale identifier
  weighedBy: varchar("weighed_by").references(() => users.id).notNull(),
  
  // Photo Evidence
  photoUrl: text("photo_url"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  transactionIdx: index("weigh_events_transaction_idx").on(table.transactionId),
  createdAtIdx: index("weigh_events_created_at_idx").on(table.createdAt),
}));

export const paymentSettlements = pgTable("payment_settlements", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Settlement Details
  settlementDate: timestamp("settlement_date").notNull(),
  stripePayoutId: text("stripe_payout_id"),
  
  // Amounts
  grossAmount: decimal("gross_amount", { precision: 10, scale: 2 }).notNull(),
  fees: decimal("fees", { precision: 10, scale: 2 }).notNull(),
  netAmount: decimal("net_amount", { precision: 10, scale: 2 }).notNull(),
  
  // Transactions Included
  transactionIds: text("transaction_ids").array(),
  transactionCount: integer("transaction_count").notNull(),
  
  // Status
  status: text("status").notNull().default("pending"), // "pending", "paid", "failed"
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("payment_settlements_laundromat_idx").on(table.laundromatId),
  dateIdx: index("payment_settlements_date_idx").on(table.settlementDate),
}));

// ============================================================================
// Payments ledger. One row for every movement of money: a payment taken, a
// refund given, a gift card sold, plus a zero-dollar row when an unpaid order
// is voided. Rows are never edited into something else or deleted; a mistake
// is corrected with another row. The cash drawer is counted from this table.
// ============================================================================
export const posPayments = pgTable("pos_payments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  transactionId: varchar("transaction_id").references(() => posTransactions.id), // null for gift card sales
  kind: text("kind").notNull(), // "payment", "refund", "void", "gift_card_sale"
  method: text("method").notNull(), // "cash", "card", "none"
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(), // always positive; kind gives the direction
  status: text("status").notNull().default("succeeded"), // "succeeded", "pending", "failed"
  refundOfId: varchar("refund_of_id"), // the payment row a refund gives back
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeRefundId: text("stripe_refund_id"),
  stripeAccountId: text("stripe_account_id"),
  requestKey: text("request_key"), // one per press of the refund button, so a repeat is refused
  reason: text("reason"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  storeIdx: index("pos_payments_store_idx").on(table.laundromatId, table.createdAt),
  transactionIdx: index("pos_payments_transaction_idx").on(table.transactionId),
  // One Stripe payment can only ever be recorded once, however many times
  // Stripe tells us about it.
  intentIdx: uniqueIndex("pos_payments_intent_idx")
    .on(table.stripePaymentIntentId)
    .where(sql`kind = 'payment'`),
}));

export type PosPayment = typeof posPayments.$inferSelect;

export const posShifts = pgTable("pos_shifts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  
  // Shift Timing
  startTime: timestamp("start_time").defaultNow().notNull(),
  endTime: timestamp("end_time"),
  
  // Cash Drawer
  openingCash: decimal("opening_cash", { precision: 10, scale: 2 }).notNull(),
  closingCash: decimal("closing_cash", { precision: 10, scale: 2 }),
  expectedCash: decimal("expected_cash", { precision: 10, scale: 2 }),
  variance: decimal("variance", { precision: 10, scale: 2 }),
  
  // Shift Totals
  totalSales: decimal("total_sales", { precision: 10, scale: 2 }).default("0.00"),
  totalCashSales: decimal("total_cash_sales", { precision: 10, scale: 2 }).default("0.00"),
  totalCardSales: decimal("total_card_sales", { precision: 10, scale: 2 }).default("0.00"),
  totalAccountSales: decimal("total_account_sales", { precision: 10, scale: 2 }).default("0.00"),
  transactionCount: integer("transaction_count").default(0),
  
  // Cash Breakdown at close
  cashBreakdown: jsonb("cash_breakdown"), // { hundreds: 0, fifties: 0, twenties: 5, tens: 3, fives: 2, ones: 10, quarters: 20, ... }
  
  // Notes
  notes: text("notes"),
  
  // Status
  status: text("status").notNull().default("open"), // "open", "closed", "reconciled"
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("pos_shifts_laundromat_idx").on(table.laundromatId),
  userIdx: index("pos_shifts_user_idx").on(table.userId),
  statusIdx: index("pos_shifts_status_idx").on(table.status),
  startTimeIdx: index("pos_shifts_start_time_idx").on(table.startTime),
}));

export const householdAccounts = pgTable("household_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Account Details
  accountNumber: text("account_number").notNull().unique(),
  accountName: text("account_name").notNull(),
  contactName: text("contact_name").notNull(),
  phone: varchar("phone").notNull(),
  email: varchar("email"),
  
  // Address
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: varchar("zip"),
  
  // Billing
  billingCycle: text("billing_cycle").default("monthly"), // "weekly", "biweekly", "monthly"
  paymentTerms: integer("payment_terms").default(30), // Net-30, Net-60, etc.
  creditLimit: decimal("credit_limit", { precision: 10, scale: 2 }),
  currentBalance: decimal("current_balance", { precision: 10, scale: 2 }).default("0.00"),
  
  // Status
  status: text("status").default("active"), // "active", "suspended", "closed"

  // Notes
  notes: text("notes"),

  // Wave A CRM: free-form labels ("VIP", "commercial", "route-1", ...)
  tags: text("tags").array(),

  // Wave P1: card on file (SetupIntent). The card itself lives at Stripe;
  // we keep only the customer/payment-method ids + display facts. Consent
  // is recorded explicitly (timestamp + staff user who took it) BEFORE a
  // SetupIntent is created — no consent on file, no card is ever saved.
  stripeCustomerId: text("stripe_customer_id"),
  stripePaymentMethodId: text("stripe_payment_method_id"),
  cardBrand: text("card_brand"),
  cardLast4: varchar("card_last4", { length: 4 }),
  cardConsentAt: timestamp("card_consent_at"),
  cardConsentBy: varchar("card_consent_by"),
  pendingSetupIntentId: text("pending_setup_intent_id"),
  stripeAccountId: text("stripe_account_id"), // connected account the saved card lives on

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("household_accounts_laundromat_idx").on(table.laundromatId),
  statusIdx: index("household_accounts_status_idx").on(table.status),
}));

export const subscriptions = pgTable("subscriptions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  customerId: varchar("customer_id"),
  
  // Plan Details
  planName: text("plan_name").notNull(),
  planType: text("plan_type").notNull(), // "pounds_per_month", "unlimited", "commercial"
  
  // Limits
  poundLimit: integer("pound_limit"), // e.g., 40 pounds/month
  poundsUsed: integer("pounds_used").default(0),
  
  // Pricing
  monthlyPrice: decimal("monthly_price", { precision: 10, scale: 2 }).notNull(),
  overageRate: decimal("overage_rate", { precision: 10, scale: 2 }), // Price per pound over limit
  
  // Billing
  stripeSubscriptionId: text("stripe_subscription_id"),
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),
  
  // Status
  status: text("status").default("active"), // "active", "paused", "cancelled", "past_due"
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("subscriptions_laundromat_idx").on(table.laundromatId),
  customerIdx: index("subscriptions_customer_idx").on(table.customerId),
  statusIdx: index("subscriptions_status_idx").on(table.status),
}));

export const scaleCalibrations = pgTable("scale_calibrations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Scale Details
  scaleId: text("scale_id").notNull(),
  scaleName: text("scale_name"),
  
  // Calibration Data
  calibrationDate: timestamp("calibration_date").notNull(),
  calibratedBy: varchar("calibrated_by").references(() => users.id).notNull(),
  testWeight: decimal("test_weight", { precision: 10, scale: 2 }).notNull(),
  measuredWeight: decimal("measured_weight", { precision: 10, scale: 2 }).notNull(),
  variance: decimal("variance", { precision: 10, scale: 2 }).notNull(),
  
  // Status
  passed: boolean("passed").notNull(),
  notes: text("notes"),
  
  // Next Due
  nextCalibrationDue: timestamp("next_calibration_due"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("scale_calibrations_laundromat_idx").on(table.laundromatId),
  scaleIdx: index("scale_calibrations_scale_idx").on(table.scaleId),
  dateIdx: index("scale_calibrations_date_idx").on(table.calibrationDate),
}));

export const wdfPricingTiers = pgTable("wdf_pricing_tiers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Tier Configuration
  tierName: text("tier_name").notNull(), // "Standard", "Bulk", "Commercial"
  minWeight: decimal("min_weight", { precision: 10, scale: 2 }).notNull(), // e.g., 0, 10, 25
  maxWeight: decimal("max_weight", { precision: 10, scale: 2 }), // null = unlimited
  pricePerPound: decimal("price_per_pound", { precision: 10, scale: 2 }).notNull(),
  
  // Service Type
  serviceType: text("service_type").notNull().default("regular"), // "regular", "same_day", "express", "premium"
  serviceMultiplier: decimal("service_multiplier", { precision: 10, scale: 2 }).default("1.00"), // 1.0 = no change, 1.5 = 50% more
  
  // Display
  displayOrder: integer("display_order").default(0),
  isActive: boolean("is_active").default(true),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("wdf_pricing_tiers_laundromat_idx").on(table.laundromatId),
  serviceTypeIdx: index("wdf_pricing_tiers_service_type_idx").on(table.serviceType),
  activeIdx: index("wdf_pricing_tiers_active_idx").on(table.isActive),
}));

export const wdfAddons = pgTable("wdf_addons", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Add-on Details
  addonName: text("addon_name").notNull(), // "Stain Treatment", "Hang Dry", "Fabric Softener"
  addonType: text("addon_type").notNull(), // "per_pound", "flat_fee", "per_item"
  price: decimal("price", { precision: 10, scale: 2 }).notNull(),
  
  // Display
  description: text("description"),
  icon: text("icon"), // Lucide icon name
  displayOrder: integer("display_order").default(0),
  isActive: boolean("is_active").default(true),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("wdf_addons_laundromat_idx").on(table.laundromatId),
  activeIdx: index("wdf_addons_active_idx").on(table.isActive),
}));

export const wdfSubscriptions = pgTable("wdf_subscriptions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  customerId: varchar("customer_id").references(() => users.id),
  householdAccountId: varchar("household_account_id").references(() => householdAccounts.id),
  
  // Plan Details
  planName: text("plan_name").notNull(), // "Weekly Wash", "Monthly Bundle", "Family Plan"
  planType: text("plan_type").notNull(), // "weekly", "monthly"
  
  // Pound Allocation
  poundAllocation: integer("pound_allocation").notNull(), // e.g., 20, 40, 80 lbs
  usedPounds: decimal("used_pounds", { precision: 10, scale: 2 }).default("0"),
  rolloverPounds: decimal("rollover_pounds", { precision: 10, scale: 2 }).default("0"),
  maxRollover: integer("max_rollover").default(20), // Max pounds that can roll over
  
  // Pricing
  subscriptionPrice: decimal("subscription_price", { precision: 10, scale: 2 }).notNull(),
  overageRate: decimal("overage_rate", { precision: 10, scale: 2 }).notNull(), // Price per pound over allocation
  
  // Billing
  stripeSubscriptionId: text("stripe_subscription_id"),
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),
  nextBillingDate: timestamp("next_billing_date"),
  
  // Status
  status: text("status").default("active"), // "active", "paused", "cancelled", "past_due"
  pausedAt: timestamp("paused_at"),
  cancelledAt: timestamp("cancelled_at"),
  pauseReason: text("pause_reason"),
  
  // Service Preferences
  serviceType: text("service_type").default("regular"), // "regular", "same_day", "express"
  preferredPickupDay: text("preferred_pickup_day"), // "monday", "wednesday", etc.
  preferredDeliveryDay: text("preferred_delivery_day"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("wdf_subscriptions_laundromat_idx").on(table.laundromatId),
  customerIdx: index("wdf_subscriptions_customer_idx").on(table.customerId),
  statusIdx: index("wdf_subscriptions_status_idx").on(table.status),
  periodEndIdx: index("wdf_subscriptions_period_end_idx").on(table.currentPeriodEnd),
}));

export const wdfSubscriptionUsage = pgTable("wdf_subscription_usage", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subscriptionId: varchar("subscription_id").references(() => wdfSubscriptions.id).notNull(),
  transactionId: varchar("transaction_id").references(() => posTransactions.id),
  
  // Usage Details
  poundsUsed: decimal("pounds_used", { precision: 10, scale: 2 }).notNull(),
  isOverage: boolean("is_overage").default(false),
  overageAmount: decimal("overage_amount", { precision: 10, scale: 2 }),
  
  // Period
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  subscriptionIdx: index("wdf_subscription_usage_subscription_idx").on(table.subscriptionId),
  periodIdx: index("wdf_subscription_usage_period_idx").on(table.periodStart, table.periodEnd),
}));

export const machineAssets = pgTable("machine_assets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Machine Details
  machineNumber: text("machine_number").notNull(), // Display number (e.g., "W-1", "D-3")
  machineName: text("machine_name"),
  machineType: text("machine_type").notNull(), // "washer", "dryer", "combo", "folder", "press"
  
  // Specifications
  manufacturer: text("manufacturer"),
  model: text("model"),
  serialNumber: text("serial_number"),
  capacity: decimal("capacity", { precision: 10, scale: 2 }), // Pounds
  installDate: timestamp("install_date"),
  
  // IoT Configuration
  iotDeviceId: text("iot_device_id"), // Sensor/controller ID
  mqttTopic: text("mqtt_topic"), // MQTT subscription topic
  ipAddress: varchar("ip_address"),
  
  // Status
  status: text("status").default("active"), // "active", "maintenance", "offline", "retired"
  lastOnlineAt: timestamp("last_online_at"),
  
  // Maintenance
  warrantyExpiration: timestamp("warranty_expiration"),
  lastMaintenanceDate: timestamp("last_maintenance_date"),
  nextMaintenanceDate: timestamp("next_maintenance_date"),
  
  // Performance Tracking
  totalCycles: integer("total_cycles").default(0),
  totalRuntimeHours: decimal("total_runtime_hours", { precision: 10, scale: 2 }).default("0.00"),

  // Ownership / valuation (Equipment Actions modal: diagnose + appraise)
  purchaseDate: timestamp("purchase_date"),
  purchasePrice: decimal("purchase_price", { precision: 10, scale: 2 }),
  condition: text("condition"), // "excellent", "good", "fair", "poor" — free text from appraisals
  currentValue: decimal("current_value", { precision: 10, scale: 2 }),
  lastValueUpdate: timestamp("last_value_update"),

  // Notes
  notes: text("notes"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("machine_assets_laundromat_idx").on(table.laundromatId),
  typeIdx: index("machine_assets_type_idx").on(table.machineType),
  statusIdx: index("machine_assets_status_idx").on(table.status),
  iotIdx: index("machine_assets_iot_idx").on(table.iotDeviceId),
}));

export const maintenancePlans = pgTable("maintenance_plans", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  machineId: varchar("machine_id").references(() => machineAssets.id).notNull(),
  
  // Plan Details
  planName: text("plan_name").notNull(),
  description: text("description"),
  taskType: text("task_type").notNull(), // "daily", "weekly", "monthly", "quarterly", "annual", "cycle_based"
  
  // Schedule
  frequency: integer("frequency").notNull(), // Number of days/cycles between maintenance
  frequencyUnit: text("frequency_unit").notNull(), // "days", "cycles"
  lastCompletedDate: timestamp("last_completed_date"),
  nextDueDate: timestamp("next_due_date"),
  
  // Tasks
  checklistItems: text("checklist_items").array(),
  requiredParts: text("required_parts").array(),
  estimatedDuration: integer("estimated_duration"), // Minutes
  
  // Assignment
  assignedTo: varchar("assigned_to").references(() => users.id),
  
  // Status
  isActive: boolean("is_active").default(true),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  machineIdx: index("maintenance_plans_machine_idx").on(table.machineId),
  nextDueIdx: index("maintenance_plans_next_due_idx").on(table.nextDueDate),
}));

export const repairTickets = pgTable("repair_tickets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  machineId: varchar("machine_id").references(() => machineAssets.id).notNull(),
  
  // Ticket Details
  ticketNumber: text("ticket_number").notNull().unique(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  priority: text("priority").default("medium"), // "low", "medium", "high", "urgent"
  
  // Problem Details
  problemType: text("problem_type"), // "mechanical", "electrical", "software", "plumbing"
  diagnosticCode: text("diagnostic_code"), // Reference to diagnostic_codes.code
  symptoms: text("symptoms").array(),
  
  // Assignment & Tracking
  reportedBy: varchar("reported_by").references(() => users.id),
  assignedTo: varchar("assigned_to").references(() => users.id),
  vendorId: varchar("vendor_id"), // External repair service
  
  // Status & Timing
  status: text("status").default("open"), // "open", "in_progress", "waiting_parts", "completed", "cancelled"
  reportedAt: timestamp("reported_at").defaultNow().notNull(),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  
  // Resolution
  resolutionNotes: text("resolution_notes"),
  partsUsed: jsonb("parts_used"), // [{partId, quantity, cost}]
  laborHours: decimal("labor_hours", { precision: 10, scale: 2 }),
  laborCost: decimal("labor_cost", { precision: 10, scale: 2 }),
  partsCost: decimal("parts_cost", { precision: 10, scale: 2 }),
  totalCost: decimal("total_cost", { precision: 10, scale: 2 }),
  
  // Photos & Documentation
  photoUrls: text("photo_urls").array(),
  attachments: text("attachments").array(),
  
  // Follow-up
  warrantyApplied: boolean("warranty_applied").default(false),
  followUpRequired: boolean("follow_up_required").default(false),
  followUpDate: timestamp("follow_up_date"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("repair_tickets_laundromat_idx").on(table.laundromatId),
  machineIdx: index("repair_tickets_machine_idx").on(table.machineId),
  statusIdx: index("repair_tickets_status_idx").on(table.status),
  priorityIdx: index("repair_tickets_priority_idx").on(table.priority),
  reportedAtIdx: index("repair_tickets_reported_at_idx").on(table.reportedAt),
}));

export const partsInventory = pgTable("parts_inventory", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Part Details
  partNumber: text("part_number").notNull(),
  partName: text("part_name").notNull(),
  description: text("description"),
  category: text("category"), // "belt", "motor", "pump", "valve", "seal", "bearing", etc.
  
  // Compatibility
  manufacturer: text("manufacturer"),
  machineModels: text("machine_models").array(), // Compatible machine models
  
  // Inventory
  quantityOnHand: integer("quantity_on_hand").default(0),
  quantityReserved: integer("quantity_reserved").default(0),
  reorderPoint: integer("reorder_point").default(2),
  reorderQuantity: integer("reorder_quantity").default(5),
  
  // Pricing
  unitCost: decimal("unit_cost", { precision: 10, scale: 2 }),
  retailPrice: decimal("retail_price", { precision: 10, scale: 2 }),
  
  // Storage Location
  binLocation: text("bin_location"),
  
  // Vendor Information
  preferredVendorId: varchar("preferred_vendor_id"),
  vendorPartNumber: text("vendor_part_number"),
  
  // Status
  isActive: boolean("is_active").default(true),
  discontinuedDate: timestamp("discontinued_date"),
  
  // Notes
  notes: text("notes"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("parts_inventory_laundromat_idx").on(table.laundromatId),
  partNumberIdx: index("parts_inventory_part_number_idx").on(table.partNumber),
  categoryIdx: index("parts_inventory_category_idx").on(table.category),
  lowStockIdx: index("parts_inventory_low_stock_idx").on(table.quantityOnHand),
}));

export const routes = pgTable("routes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  
  // Route Details
  routeName: text("route_name").notNull(),
  routeType: text("route_type").notNull(), // "pickup", "delivery", "pickup_delivery"
  routeDate: timestamp("route_date").notNull(),
  
  // Assignment
  driverId: varchar("driver_id").references(() => users.id),
  vehicleId: text("vehicle_id"),
  
  // Optimization Parameters
  optimizedSequence: jsonb("optimized_sequence"), // Array of stop IDs in optimal order
  totalDistance: decimal("total_distance", { precision: 10, scale: 2 }), // Miles
  estimatedDuration: integer("estimated_duration"), // Minutes
  
  // Status & Tracking
  status: text("status").default("planned"), // "planned", "in_progress", "completed", "cancelled"
  startTime: timestamp("start_time"),
  endTime: timestamp("end_time"),
  actualDistance: decimal("actual_distance", { precision: 10, scale: 2 }),
  actualDuration: integer("actual_duration"), // Minutes
  
  // Performance Metrics
  onTimeStops: integer("on_time_stops").default(0),
  lateStops: integer("late_stops").default(0),
  totalStops: integer("total_stops").default(0),
  
  // Notes
  notes: text("notes"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("routes_laundromat_idx").on(table.laundromatId),
  driverIdx: index("routes_driver_idx").on(table.driverId),
  dateIdx: index("routes_date_idx").on(table.routeDate),
  statusIdx: index("routes_status_idx").on(table.status),
}));

export const routeStops = pgTable("route_stops", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  routeId: varchar("route_id").references(() => routes.id).notNull(),
  transactionId: varchar("transaction_id").references(() => posTransactions.id),
  
  // Stop Details
  stopNumber: integer("stop_number").notNull(), // Sequence in route
  stopType: text("stop_type").notNull(), // "pickup", "delivery"
  
  // Customer & Location
  customerName: text("customer_name").notNull(),
  customerPhone: varchar("customer_phone"),
  address: text("address").notNull(),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  specialInstructions: text("special_instructions"),
  
  // Timing
  scheduledArrival: timestamp("scheduled_arrival"),
  actualArrival: timestamp("actual_arrival"),
  completedAt: timestamp("completed_at"),
  
  // Status
  status: text("status").default("pending"), // "pending", "in_transit", "arrived", "completed", "failed", "skipped"
  
  // Proof of Service
  signatureUrl: text("signature_url"),
  photoUrls: text("photo_urls").array(),
  notes: text("notes"),
  
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  routeIdx: index("route_stops_route_idx").on(table.routeId),
  transactionIdx: index("route_stops_transaction_idx").on(table.transactionId),
  statusIdx: index("route_stops_status_idx").on(table.status),
}));

export const loyaltyPrograms = pgTable("loyalty_programs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  
  name: varchar("name", { length: 100 }).notNull(), // "WashBucks Rewards"
  description: text("description"),
  
  // Program type
  programType: varchar("program_type", { length: 20 }).notNull(), // "punch_card", "points", "tiered", "cashback"
  
  // Punch card settings
  punchesRequired: integer("punches_required"), // e.g., 10 punches = 1 free wash
  punchReward: varchar("punch_reward", { length: 100 }), // "Free Wash", "50% off"
  
  // Points settings
  pointsPerDollar: decimal("points_per_dollar", { precision: 4, scale: 2 }), // e.g., 1 point per $1
  pointsRedemptionRate: decimal("points_redemption_rate", { precision: 6, scale: 4 }), // e.g., 100 points = $1
  minimumPointsToRedeem: integer("minimum_points_to_redeem"),
  
  // Tier thresholds (for tiered programs)
  tierThresholds: jsonb("tier_thresholds"), // [{name: "Bronze", minSpend: 0}, {name: "Silver", minSpend: 500}...]
  tierBenefits: jsonb("tier_benefits"), // [{tier: "Bronze", discount: 5}, {tier: "Silver", discount: 10}...]
  
  // General settings
  expirationDays: integer("expiration_days"), // Points/punches expire after X days (null = no expiry)
  welcomeBonus: integer("welcome_bonus").default(0), // Bonus points/punches for joining
  birthdayBonus: integer("birthday_bonus").default(0), // Birthday reward
  referralBonus: integer("referral_bonus").default(0), // For referring friends
  
  isActive: boolean("is_active").default(true),
  
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  userIdIdx: index("loyalty_programs_user_id_idx").on(table.userId),
}));

export const loyaltyBalances = pgTable("loyalty_balances", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  programId: varchar("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull(), // References POS customer
  
  // Balance
  currentPoints: integer("current_points").default(0),
  currentPunches: integer("current_punches").default(0),
  lifetimePoints: integer("lifetime_points").default(0),
  lifetimeSpend: decimal("lifetime_spend", { precision: 12, scale: 2 }).default("0"),
  
  // Tier (for tiered programs)
  currentTier: varchar("current_tier", { length: 50 }),
  tierAchievedAt: timestamp("tier_achieved_at"),
  
  // Rewards earned
  rewardsEarned: integer("rewards_earned").default(0),
  rewardsRedeemed: integer("rewards_redeemed").default(0),
  
  // Engagement
  lastActivityAt: timestamp("last_activity_at"),
  enrolledAt: timestamp("enrolled_at").defaultNow(),
  
  // Birthday for birthday rewards
  customerBirthday: timestamp("customer_birthday"),
  
  isActive: boolean("is_active").default(true),
}, (table) => ({
  programIdIdx: index("loyalty_balances_program_id_idx").on(table.programId),
  customerIdIdx: index("loyalty_balances_customer_id_idx").on(table.customerId),
  programCustomerIdx: uniqueIndex("loyalty_balances_program_customer_idx").on(table.programId, table.customerId),
}));

export const loyaltyLedger = pgTable("loyalty_ledger", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  balanceId: varchar("balance_id").notNull().references(() => loyaltyBalances.id, { onDelete: "cascade" }),
  
  // Transaction details
  transactionType: varchar("transaction_type", { length: 30 }).notNull(), // "earn", "redeem", "expire", "bonus", "adjust"
  pointsChange: integer("points_change").notNull(), // Positive or negative
  punchesChange: integer("punches_change"),
  
  // Reference
  orderId: varchar("order_id"),
  description: text("description"), // "Earned from order #123", "Birthday bonus", "Redeemed free wash"
  
  // For redemptions
  rewardRedeemed: varchar("reward_redeemed", { length: 100 }),
  redemptionValue: decimal("redemption_value", { precision: 10, scale: 2 }),
  
  // Balance after transaction
  balanceAfter: integer("balance_after").notNull(),
  
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  balanceIdIdx: index("loyalty_ledger_balance_id_idx").on(table.balanceId),
  createdAtIdx: index("loyalty_ledger_created_at_idx").on(table.createdAt),
}));

// ============================================================================
// Equipment maintenance logs (Equipment Actions modal — "Log as repair")
// One row per logged maintenance/repair event on a machine asset.
// ============================================================================
export const equipmentMaintenanceLogs = pgTable("equipment_maintenance_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  equipmentId: varchar("equipment_id").references(() => machineAssets.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  logType: text("log_type").notNull(), // "repair", "service", "inspection", ...
  title: text("title").notNull(),
  description: text("description"),
  partNumbers: text("part_numbers").array(),
  cost: integer("cost"), // Whole dollars, as parsed from the diagnosis estimate

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  equipmentIdx: index("equipment_maintenance_logs_equipment_idx").on(table.equipmentId),
  laundromatIdx: index("equipment_maintenance_logs_laundromat_idx").on(table.laundromatId),
}));

// ============================================================================
// Square POS integration (SquareConnectionPanel)
// OAuth tokens are stored AES-256-GCM encrypted and never leave the server.
// ============================================================================
export const squareConnections = pgTable("square_connections", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id),

  merchantId: text("merchant_id").notNull(),
  merchantName: text("merchant_name"),
  environment: text("environment").notNull().default("production"), // "production" | "sandbox"

  accessTokenEncrypted: text("access_token_encrypted").notNull(),
  refreshTokenEncrypted: text("refresh_token_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at"),

  selectedLocationIds: text("selected_location_ids").array().notNull().default(sql`'{}'::text[]`),
  locationsCache: jsonb("locations_cache").notNull().default(sql`'[]'::jsonb`),

  status: text("status").notNull().default("active"), // "active" | "disconnected" | "error"
  lastSyncedAt: timestamp("last_synced_at"),
  lastSyncError: text("last_sync_error"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  userIdx: index("square_connections_user_idx").on(table.userId),
  merchantIdx: index("square_connections_merchant_idx").on(table.merchantId),
}));

// Per-day Square revenue aggregates written by sync, read by the panel.
export const squareDailyRevenue = pgTable("square_daily_revenue", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  connectionId: varchar("connection_id").references(() => squareConnections.id).notNull(),
  date: text("date").notNull(), // YYYY-MM-DD (Square location-local day)

  grossCents: integer("gross_cents").notNull().default(0),
  netCents: integer("net_cents").notNull().default(0), // gross − refunds
  transactionCount: integer("transaction_count").notNull().default(0),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  connectionDateUnique: uniqueIndex("square_daily_revenue_connection_date_unique").on(table.connectionId, table.date),
}));

// ============================================================================
// Wave A — CRM balance ledger. Every change to a customer's currentBalance
// goes through here so the balance is always explainable.
// ============================================================================
export const customerBalanceEntries = pgTable("customer_balance_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id").references(() => householdAccounts.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(), // signed: + charge, − payment/credit
  balanceAfter: decimal("balance_after", { precision: 10, scale: 2 }).notNull(),
  reason: text("reason").notNull(),
  createdBy: varchar("created_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  customerIdx: index("customer_balance_entries_customer_idx").on(table.customerId),
  laundromatIdx: index("customer_balance_entries_laundromat_idx").on(table.laundromatId),
}));

// ============================================================================
// Wave P1 — customer memberships. Plan DEFINITIONS live in the store's
// pricing config (laundromats.wdfPricingConfig.membershipPlans) so plan
// changes ride the Wave 4 RBAC + audit path like all pricing. This table
// is the ENROLLMENT: one customer's membership at one store, with the
// plan terms snapshotted at enrollment (a later plan edit never silently
// rewrites an existing member's terms) and the Stripe subscription that
// bills it. Deliberately separate from users.stripeSubscriptionId — that
// is the STORE's own WashBizPro tier subscription; this is a customer's
// membership subscription at a store. The two kinds never share a row.
// ============================================================================

export const customerMemberships = pgTable("customer_memberships", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  householdAccountId: varchar("household_account_id").references(() => householdAccounts.id).notNull(),

  // Plan snapshot (copied from the pricing-config plan at enrollment)
  planId: text("plan_id").notNull(),
  planName: text("plan_name").notNull(),
  monthlyPrice: decimal("monthly_price", { precision: 10, scale: 2 }).notNull(),
  includedPounds: decimal("included_pounds", { precision: 10, scale: 2 }), // per period; null when the plan is credit-based
  includedCredit: decimal("included_credit", { precision: 10, scale: 2 }), // $ per period; null when the plan is pounds-based
  memberDiscountPercent: decimal("member_discount_percent", { precision: 5, scale: 2 }).default("0").notNull(), // % off the non-included (overage) WDF base
  rolloverEnabled: boolean("rollover_enabled").default(false).notNull(),
  rolloverCapPounds: decimal("rollover_cap_pounds", { precision: 10, scale: 2 }), // null = no rollover

  // Stripe billing (the customer's membership subscription)
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeAccountId: text("stripe_account_id"), // connected account that bills it

  // Status mirrors the Stripe subscription, synced by webhook:
  // "active", "paused", "cancelled", "past_due", "incomplete"
  status: text("status").default("incomplete").notNull(),

  // Current benefit period (mirrors the subscription's period)
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),

  // Benefit consumption within the current period
  includedPoundsUsed: decimal("included_pounds_used", { precision: 10, scale: 2 }).default("0").notNull(),
  includedCreditUsed: decimal("included_credit_used", { precision: 10, scale: 2 }).default("0").notNull(),
  rolloverPounds: decimal("rollover_pounds", { precision: 10, scale: 2 }).default("0").notNull(), // banked, available now

  pausedAt: timestamp("paused_at"),
  cancelledAt: timestamp("cancelled_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("customer_memberships_laundromat_idx").on(table.laundromatId),
  customerIdx: index("customer_memberships_customer_idx").on(table.householdAccountId),
  stripeSubscriptionIdx: index("customer_memberships_stripe_sub_idx").on(table.stripeSubscriptionId),
  statusIdx: index("customer_memberships_status_idx").on(table.status),
}));

// One row per order that consumed membership benefit — the auditable
// record behind the counters on customer_memberships. Unique per
// transaction: repricing an order reverses (deletes) its row and writes
// a fresh one, so benefit can never stack or double-consume.
export const membershipUsage = pgTable("membership_usage", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  membershipId: varchar("membership_id").references(() => customerMemberships.id).notNull(),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  poundsFromRollover: decimal("pounds_from_rollover", { precision: 10, scale: 2 }).default("0").notNull(),
  poundsFromAllowance: decimal("pounds_from_allowance", { precision: 10, scale: 2 }).default("0").notNull(),
  creditUsed: decimal("credit_used", { precision: 10, scale: 2 }).default("0").notNull(),
  discountAmount: decimal("discount_amount", { precision: 10, scale: 2 }).default("0").notNull(), // member % discount on overage
  benefitTotal: decimal("benefit_total", { precision: 10, scale: 2 }).default("0").notNull(), // included value + discount

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  membershipIdx: index("membership_usage_membership_idx").on(table.membershipId),
  transactionIdx: uniqueIndex("membership_usage_transaction_uidx").on(table.transactionId),
}));

// ============================================================================
// Wave A — WDF order timeline. One row per status transition (plus intake),
// so an order's history is a real record, not a derived guess.
// ============================================================================
export const wdfOrderEvents = pgTable("wdf_order_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  status: text("status").notNull(), // the status the order moved INTO
  note: text("note"),
  createdBy: varchar("created_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  transactionIdx: index("wdf_order_events_transaction_idx").on(table.transactionId),
  laundromatIdx: index("wdf_order_events_laundromat_idx").on(table.laundromatId),
}));

// ============================================================================
// Wave A — customer notification log. A row exists for every notification
// the system attempted. status is honest: "sent" only when a provider
// accepted the message, "not_configured" when no provider is set up,
// "failed" with the provider error otherwise.
// ============================================================================
export const orderNotifications = pgTable("order_notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  channel: text("channel").notNull(), // "sms" | "email"
  templateKey: text("template_key").notNull(), // "order_received", "order_ready", ...
  recipient: text("recipient"), // phone or email the message was addressed to
  body: text("body").notNull(), // rendered message text
  status: text("status").notNull(), // "sent" | "not_configured" | "failed" | "skipped"
  provider: text("provider"), // "twilio" | "resend" | null
  error: text("error"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  transactionIdx: index("order_notifications_transaction_idx").on(table.transactionId),
  laundromatIdx: index("order_notifications_laundromat_idx").on(table.laundromatId),
}));

// ============================================================================
// Wave A — Gemini scan-to-weight estimates + calibration pairs.
// rawEstimate is what the model said; calibratedEstimate is raw × the
// store's rolling correction factor at that moment. actualWeight is filled
// in when staff confirm on a real scale — that pair feeds the factor.
// ============================================================================
export const weightEstimates = pgTable("weight_estimates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  transactionId: varchar("transaction_id").references(() => posTransactions.id),

  rawEstimate: decimal("raw_estimate", { precision: 10, scale: 2 }).notNull(), // pounds, model output
  calibratedEstimate: decimal("calibrated_estimate", { precision: 10, scale: 2 }).notNull(), // pounds, after factor
  correctionFactorApplied: decimal("correction_factor_applied", { precision: 8, scale: 4 }).notNull(),
  confidenceNote: text("confidence_note"),
  photoUrl: text("photo_url"),

  actualWeight: decimal("actual_weight", { precision: 10, scale: 2 }), // staff-confirmed scale weight
  createdBy: varchar("created_by").references(() => users.id),
  confirmedBy: varchar("confirmed_by").references(() => users.id),
  confirmedAt: timestamp("confirmed_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("weight_estimates_laundromat_idx").on(table.laundromatId),
  transactionIdx: index("weight_estimates_transaction_idx").on(table.transactionId),
  createdAtIdx: index("weight_estimates_created_at_idx").on(table.createdAt),
}));

// ============================================================================
// Wave 4 — store staff. Until Wave 4 the app was owner-only: a store was
// reachable solely by laundromats.userId. Staff rows give a store a team —
// role is one of "admin" | "manager" | "attendant" (the owner role is
// implicit in laundromats.userId and never stored as a row). Pricing rights
// do NOT come from this table alone: owner/admin roles may edit pricing;
// anyone else needs an active row in wdf_pricing_permission_grants.
// ============================================================================
export const storeStaff = pgTable("store_staff", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),

  role: text("role").notNull(), // "admin" | "manager" | "attendant"
  status: text("status").notNull().default("active"), // "active" | "removed"
  invitedBy: varchar("invited_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("store_staff_laundromat_idx").on(table.laundromatId),
  userIdx: index("store_staff_user_idx").on(table.userId),
  memberUnique: uniqueIndex("store_staff_member_unique").on(table.laundromatId, table.userId),
}));

// ============================================================================
// Wave 4 — pricing permission grants (Nick's RBAC spec). A grant lets a
// non-admin change pricing, but only within maxDeltaPct of the current
// values. A grant is usable only while active: not revoked, not expired.
// Enforcement is server-side (server/rbac-pricing.ts); the UI lock is a
// courtesy, never the guard.
// ============================================================================
export const wdfPricingPermissionGrants = pgTable("wdf_pricing_permission_grants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").references(() => users.id).notNull(), // grantee
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  grantedBy: varchar("granted_by").references(() => users.id).notNull(),

  maxDeltaPct: decimal("max_delta_pct", { precision: 6, scale: 2 }).notNull(), // e.g. 10.00 = ±10%
  reason: text("reason"),

  expiresAt: timestamp("expires_at"), // null = no expiry
  revokedAt: timestamp("revoked_at"),
  revokedBy: varchar("revoked_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("wdf_pricing_grants_laundromat_idx").on(table.laundromatId),
  userIdx: index("wdf_pricing_grants_user_idx").on(table.userId),
}));

// ============================================================================
// Wave 4 — IMMUTABLE pricing audit log. One row per pricing ATTEMPT —
// allowed and denied — plus permission grant/revoke events and override
// decisions. Append-only by construction: no route updates or deletes
// rows in this table, ever. oldRate/newRate carry the numeric rate for
// single-rate fields; oldValue/newValue carry the JSON before/after for
// compound fields (tiers, promo rules, permission flags).
// ============================================================================
export const wdfPricingAuditLog = pgTable("wdf_pricing_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  actorId: varchar("actor_id").references(() => users.id).notNull(),

  field: text("field").notNull(), // "standardPricePerPound" | "serviceTiers.sameDay.priceMultiplier" | "promoRules" | "permission:pricing:edit" | ...
  oldRate: decimal("old_rate", { precision: 12, scale: 4 }),
  newRate: decimal("new_rate", { precision: 12, scale: 4 }),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  deltaPct: decimal("delta_pct", { precision: 8, scale: 2 }), // signed % change for rate fields

  outcome: text("outcome").notNull(), // "allowed" | "denied"
  denialReason: text("denial_reason"),
  reason: text("reason"), // change note supplied by the actor (required for changes > 10%)
  source: text("source").notNull(), // "settings" | "recommendation" | "admin_override" | "legacy_pricing_ui" | "pos_pricing" | "team"
  ipHash: text("ip_hash"), // sha256 of the caller IP — never the raw IP

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("wdf_pricing_audit_laundromat_idx").on(table.laundromatId),
  actorIdx: index("wdf_pricing_audit_actor_idx").on(table.actorId),
  createdAtIdx: index("wdf_pricing_audit_created_idx").on(table.createdAt),
}));

// ============================================================================
// Wave 4 — admin override requests. When a pricing save is denied, staff
// can file one of these with the exact change they wanted; an owner/admin
// approving it applies the change through the same validated pricing path
// (audit source "admin_override") — approval never bypasses validation.
// ============================================================================
export const pricingOverrideRequests = pgTable("pricing_override_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  requestedBy: varchar("requested_by").references(() => users.id).notNull(),

  changes: jsonb("changes").notNull(), // partial pricing config the requester tried to save
  reason: text("reason"),
  status: text("status").notNull().default("pending"), // "pending" | "approved" | "denied"
  decidedBy: varchar("decided_by").references(() => users.id),
  decisionNote: text("decision_note"),
  decidedAt: timestamp("decided_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("pricing_override_requests_laundromat_idx").on(table.laundromatId),
  statusIdx: index("pricing_override_requests_status_idx").on(table.status),
}));

// ============================================================================
// Wave 4 — customer order tracking tokens. The bearer token itself is
// never stored in plaintext: tokenHash (sha256) is the public-route
// lookup key, tokenCipher is the AES-256-GCM-encrypted token so the
// server can rebuild the link for notifications and the staff copy-link
// action. Rotating writes a fresh token; the old hash is replaced, so
// the old link dies immediately.
// ============================================================================
export const orderTrackingTokens = pgTable("order_tracking_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  transactionId: varchar("transaction_id").references(() => posTransactions.id).notNull(),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  tokenHash: text("token_hash").notNull(),
  tokenCipher: text("token_cipher").notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  rotatedAt: timestamp("rotated_at"),
}, (table) => ({
  transactionUnique: uniqueIndex("order_tracking_tokens_txn_unique").on(table.transactionId),
  hashUnique: uniqueIndex("order_tracking_tokens_hash_unique").on(table.tokenHash),
  laundromatIdx: index("order_tracking_tokens_laundromat_idx").on(table.laundromatId),
}));

// ============================================================================
// Wave 4 — pricing intelligence response cache. One row per (store,
// source); payload is the connector's normalized result and fetchedAt is
// shown to the user as the data's freshness stamp. 24h TTL enforced in
// server/pricing-intel.ts — stale rows are served only when a refetch
// fails, and always labeled with their real fetchedAt.
// ============================================================================
export const pricingIntelligenceCache = pgTable("pricing_intelligence_cache", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),
  source: text("source").notNull(), // "census" | "eia" | "besttime" | "foursquare"

  payload: jsonb("payload").notNull(),
  fetchedAt: timestamp("fetched_at").notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  storeSourceUnique: uniqueIndex("pricing_intel_cache_store_source_unique").on(table.laundromatId, table.source),
}));

// ============================================================================
// Wave 4 — owner-entered competitor prices. Manual market intel, always
// labeled "owner-entered" with its entry date wherever it is used — it is
// never blended into live API data without that label.
// ============================================================================
export const competitorPrices = pgTable("competitor_prices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").references(() => laundromats.id).notNull(),

  competitorName: text("competitor_name").notNull(),
  pricePerPound: decimal("price_per_pound", { precision: 10, scale: 2 }).notNull(),
  source: text("source").notNull().default("owner_entered"),
  enteredBy: varchar("entered_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  laundromatIdx: index("competitor_prices_laundromat_idx").on(table.laundromatId),
}));

export const insertStoreStaffSchema = createInsertSchema(storeStaff).omit({ id: true });
export const insertWdfPricingPermissionGrantSchema = createInsertSchema(wdfPricingPermissionGrants).omit({ id: true });
export const insertWdfPricingAuditLogSchema = createInsertSchema(wdfPricingAuditLog).omit({ id: true });
export const insertPricingOverrideRequestSchema = createInsertSchema(pricingOverrideRequests).omit({ id: true });
export const insertOrderTrackingTokenSchema = createInsertSchema(orderTrackingTokens).omit({ id: true });
export const insertPricingIntelligenceCacheSchema = createInsertSchema(pricingIntelligenceCache).omit({ id: true });
export const insertCompetitorPriceSchema = createInsertSchema(competitorPrices).omit({ id: true });
export const insertCustomerMembershipSchema = createInsertSchema(customerMemberships).omit({ id: true });
export const insertMembershipUsageSchema = createInsertSchema(membershipUsage).omit({ id: true });

export type StoreStaff = typeof storeStaff.$inferSelect;
export type WdfPricingPermissionGrant = typeof wdfPricingPermissionGrants.$inferSelect;
export type WdfPricingAuditLogEntry = typeof wdfPricingAuditLog.$inferSelect;
export type PricingOverrideRequest = typeof pricingOverrideRequests.$inferSelect;
export type OrderTrackingToken = typeof orderTrackingTokens.$inferSelect;
export type CompetitorPrice = typeof competitorPrices.$inferSelect;
export type CustomerMembership = typeof customerMemberships.$inferSelect;
export type MembershipUsage = typeof membershipUsage.$inferSelect;

export const insertLaundromatSchema = createInsertSchema(laundromats).omit({
  id: true,
});

export const insertMachineSchema = createInsertSchema(machines).omit({
  id: true,
  totalCycles: true,
  totalRevenue: true,
  createdAt: true,
  updatedAt: true,
});

export const insertMachineSensorDataSchema = createInsertSchema(machineSensorData).omit({
  id: true,
  timestamp: true,
});

export const insertPosTransactionSchema = createInsertSchema(posTransactions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertPosItemSchema = createInsertSchema(posItems).omit({
  id: true,
  createdAt: true,
});

export const insertWeighEventSchema = createInsertSchema(weighEvents).omit({
  id: true,
  createdAt: true,
});

export const insertPaymentSettlementSchema = createInsertSchema(paymentSettlements).omit({
  id: true,
  createdAt: true,
});

export const insertPosShiftSchema = createInsertSchema(posShifts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertHouseholdAccountSchema = createInsertSchema(householdAccounts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertSubscriptionSchema = createInsertSchema(subscriptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertScaleCalibrationSchema = createInsertSchema(scaleCalibrations).omit({
  id: true,
  createdAt: true,
});

export const insertWdfPricingTierSchema = createInsertSchema(wdfPricingTiers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertWdfAddonSchema = createInsertSchema(wdfAddons).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertWdfSubscriptionSchema = createInsertSchema(wdfSubscriptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertWdfSubscriptionUsageSchema = createInsertSchema(wdfSubscriptionUsage).omit({
  id: true,
  createdAt: true,
});

export const insertMachineAssetSchema = createInsertSchema(machineAssets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertMaintenancePlanSchema = createInsertSchema(maintenancePlans).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertRepairTicketSchema = createInsertSchema(repairTickets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertPartsInventorySchema = createInsertSchema(partsInventory).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertRouteSchema = createInsertSchema(routes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertRouteStopSchema = createInsertSchema(routeStops).omit({
  id: true,
  createdAt: true,
});

export const insertLoyaltyProgramSchema = createInsertSchema(loyaltyPrograms).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertLoyaltyBalanceSchema = createInsertSchema(loyaltyBalances).omit({
  id: true,
  currentPoints: true,
  currentPunches: true,
  lifetimePoints: true,
  lifetimeSpend: true,
  rewardsEarned: true,
  rewardsRedeemed: true,
  enrolledAt: true,
});

export const insertLoyaltyLedgerSchema = createInsertSchema(loyaltyLedger).omit({
  id: true,
  createdAt: true,
});

export const insertCustomerBalanceEntrySchema = createInsertSchema(customerBalanceEntries).omit({
  id: true,
  createdAt: true,
});

export const insertWdfOrderEventSchema = createInsertSchema(wdfOrderEvents).omit({
  id: true,
  createdAt: true,
});

export const insertOrderNotificationSchema = createInsertSchema(orderNotifications).omit({
  id: true,
  createdAt: true,
});

export const insertWeightEstimateSchema = createInsertSchema(weightEstimates).omit({
  id: true,
  createdAt: true,
});

export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;

// ========================================
// USER PROFILE & SOCIAL SYSTEM
// ========================================

// User Profiles (extended profile info beyond auth)
export type InsertLaundromat = z.infer<typeof insertLaundromatSchema>;
export type Laundromat = typeof laundromats.$inferSelect;

// Equipment Library (reference data) - 60+ machines from 15+ brands
export type InsertMachine = z.infer<typeof insertMachineSchema>;
export type Machine = typeof machines.$inferSelect;

// Machine Sensor Data (for predictive maintenance)
export type InsertMachineSensorData = z.infer<typeof insertMachineSensorDataSchema>;
export type MachineSensorData = typeof machineSensorData.$inferSelect;

// Dynamic Pricing Rules
export type InsertPosTransaction = z.infer<typeof insertPosTransactionSchema>;
export type PosTransaction = typeof posTransactions.$inferSelect;

// POS Items - Line items for transactions
export type InsertPosItem = z.infer<typeof insertPosItemSchema>;
export type PosItem = typeof posItems.$inferSelect;

// Weigh Events - Track scale measurements
export type InsertWeighEvent = z.infer<typeof insertWeighEventSchema>;
export type WeighEvent = typeof weighEvents.$inferSelect;

// Payment Settlements - Stripe reconciliation
export type InsertPaymentSettlement = z.infer<typeof insertPaymentSettlementSchema>;
export type PaymentSettlement = typeof paymentSettlements.$inferSelect;

// POS Shifts - Cash drawer and shift management
export type InsertPosShift = z.infer<typeof insertPosShiftSchema>;
export type PosShift = typeof posShifts.$inferSelect;

// Household Accounts - Customer accounts with credit
export type InsertHouseholdAccount = z.infer<typeof insertHouseholdAccountSchema>;
export type HouseholdAccount = typeof householdAccounts.$inferSelect;

// Service Orders - Recurring subscription orders
export type InsertSubscription = z.infer<typeof insertSubscriptionSchema>;
export type Subscription = typeof subscriptions.$inferSelect;

// Scale Calibrations - Track scale accuracy
export type InsertScaleCalibration = z.infer<typeof insertScaleCalibrationSchema>;
export type ScaleCalibration = typeof scaleCalibrations.$inferSelect;

// WDF Pricing Tiers - Tiered per-pound pricing with weight breaks
export type InsertWdfPricingTier = z.infer<typeof insertWdfPricingTierSchema>;
export type WdfPricingTier = typeof wdfPricingTiers.$inferSelect;

// WDF Add-on Services - Optional services with pricing
export type InsertWdfAddon = z.infer<typeof insertWdfAddonSchema>;
export type WdfAddon = typeof wdfAddons.$inferSelect;

// WDF Subscriptions - Customer subscription plans with pound allocations
export type InsertWdfSubscription = z.infer<typeof insertWdfSubscriptionSchema>;
export type WdfSubscription = typeof wdfSubscriptions.$inferSelect;

// WDF Subscription Usage - Track pound usage per period
export type InsertWdfSubscriptionUsage = z.infer<typeof insertWdfSubscriptionUsageSchema>;
export type WdfSubscriptionUsage = typeof wdfSubscriptionUsage.$inferSelect;

// ============================================================================
// IOT & MACHINE MONITORING
// ============================================================================

// Machine Assets - Track all laundromat equipment
export type InsertMachineAsset = z.infer<typeof insertMachineAssetSchema>;
export type MachineAsset = typeof machineAssets.$inferSelect;

// Equipment maintenance logs
export const insertEquipmentMaintenanceLogSchema = createInsertSchema(equipmentMaintenanceLogs).omit({
  id: true,
  createdAt: true,
});
export type InsertEquipmentMaintenanceLog = z.infer<typeof insertEquipmentMaintenanceLogSchema>;
export type EquipmentMaintenanceLog = typeof equipmentMaintenanceLogs.$inferSelect;

// Square integration
export const insertSquareConnectionSchema = createInsertSchema(squareConnections).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertSquareConnection = z.infer<typeof insertSquareConnectionSchema>;
export type SquareConnection = typeof squareConnections.$inferSelect;
export type SquareDailyRevenue = typeof squareDailyRevenue.$inferSelect;

// Telemetry Events - Real-time sensor data
export type InsertMaintenancePlan = z.infer<typeof insertMaintenancePlanSchema>;
export type MaintenancePlan = typeof maintenancePlans.$inferSelect;

// Repair Tickets - Track service requests and repairs
export type InsertRepairTicket = z.infer<typeof insertRepairTicketSchema>;
export type RepairTicket = typeof repairTickets.$inferSelect;

// Parts Inventory - Track replacement parts
export type InsertPartsInventory = z.infer<typeof insertPartsInventorySchema>;
export type PartsInventory = typeof partsInventory.$inferSelect;

// Warranty Records - Track equipment warranties
export type InsertRoute = z.infer<typeof insertRouteSchema>;
export type Route = typeof routes.$inferSelect;

// Route Stops - Individual stops on a route
export type InsertRouteStop = z.infer<typeof insertRouteStopSchema>;
export type RouteStop = typeof routeStops.$inferSelect;

// Driver Sessions - Track driver activity
export type LoyaltyProgram = typeof loyaltyPrograms.$inferSelect;
export type InsertLoyaltyProgram = z.infer<typeof insertLoyaltyProgramSchema>;

// Customer loyalty balances
export type LoyaltyBalance = typeof loyaltyBalances.$inferSelect;
export type InsertLoyaltyBalance = z.infer<typeof insertLoyaltyBalanceSchema>;

// Loyalty transaction ledger
export type LoyaltyLedger = typeof loyaltyLedger.$inferSelect;
export type InsertLoyaltyLedger = z.infer<typeof insertLoyaltyLedgerSchema>;

// Wave A — CRM balance ledger entries
export type CustomerBalanceEntry = typeof customerBalanceEntries.$inferSelect;
export type InsertCustomerBalanceEntry = z.infer<typeof insertCustomerBalanceEntrySchema>;

// Wave A — WDF order timeline events
export type WdfOrderEvent = typeof wdfOrderEvents.$inferSelect;
export type InsertWdfOrderEvent = z.infer<typeof insertWdfOrderEventSchema>;

// Wave A — customer notification log rows
export type OrderNotification = typeof orderNotifications.$inferSelect;
export type InsertOrderNotification = z.infer<typeof insertOrderNotificationSchema>;

// Wave A — scan-to-weight estimates / calibration pairs
export type WeightEstimate = typeof weightEstimates.$inferSelect;
export type InsertWeightEstimate = z.infer<typeof insertWeightEstimateSchema>;

// ==================== COUNTER GIFT CARDS ====================
// Sold and redeemed at the counter. Only a hash of the code is stored, and
// cards do not expire.
export const giftCards = pgTable("gift_cards", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").notNull(),
  codeHash: text("code_hash").notNull(),
  last4: varchar("last4", { length: 4 }).notNull(),
  initialAmount: decimal("initial_amount", { precision: 10, scale: 2 }).notNull(),
  balance: decimal("balance", { precision: 10, scale: 2 }).notNull(),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  codeIdx: uniqueIndex("gift_cards_code_idx").on(table.codeHash),
  laundromatIdx: index("gift_cards_laundromat_idx").on(table.laundromatId),
}));

// ==================== TIMECLOCK ====================
export const timeEntries = pgTable("time_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").notNull(),
  staffName: text("staff_name").notNull(),
  role: text("role").notNull().default("attendant"),
  clockIn: timestamp("clock_in").notNull().defaultNow(),
  clockOut: timestamp("clock_out"),
  /** Set by the owner or a manager, never by the person clocking in. */
  hourlyRate: decimal("hourly_rate", { precision: 8, scale: 2 }),
  piecePay: decimal("piece_pay", { precision: 10, scale: 2 }).notNull().default("0.00"),
  createdBy: varchar("created_by"),
}, (table) => ({
  storeIdx: index("time_entries_store_idx").on(table.laundromatId, table.clockIn),
}));

// ==================== PLANT TRANSFERS ====================
export const plantTransfers = pgTable("plant_transfers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  code: text("code").notNull(),
  laundromatId: varchar("laundromat_id").notNull(),
  plantLaundromatId: varchar("plant_laundromat_id").notNull(),
  orderIds: jsonb("order_ids").notNull(),
  bags: integer("bags").notNull().default(0),
  weightLbs: decimal("weight_lbs", { precision: 10, scale: 2 }).notNull().default("0.00"),
  status: text("status").notNull().default("queued"),
  history: jsonb("history").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  originIdx: index("plant_transfers_origin_idx").on(table.laundromatId),
  plantIdx: index("plant_transfers_plant_idx").on(table.plantLaundromatId),
}));

// ==================== MACHINE BOOKING/RESERVATIONS ====================


/** Pictures an owner uploads for their public page. Resized in the browser before upload. */
export const siteImages = pgTable("site_images", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  laundromatId: varchar("laundromat_id").notNull(),
  mime: text("mime").notNull(),
  data: text("data").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});
