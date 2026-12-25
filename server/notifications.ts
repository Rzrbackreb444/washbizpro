/**
 * Customer notifications for WDF orders — honest by construction.
 *
 * Every notification attempt is recorded in order_notifications with a
 * truthful status:
 *   "sent"           — a configured provider accepted the message
 *   "not_configured" — no provider env vars are set (the default today)
 *   "failed"         — provider rejected/errored; error text is stored
 *   "skipped"        — no recipient on file for the channel
 *
 * Providers (either or both may be configured):
 *   SMS   — Twilio:  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
 *   Email — Resend:  RESEND_API_KEY, NOTIFICATION_FROM_EMAIL
 *
 * Templates live in the store's settings (laundromats.settings →
 * notificationTemplates) and merge over the defaults below. Placeholders:
 * {customerName} {orderNumber} {storeName} {total} {weight}.
 */

export const NOTIFICATION_TEMPLATE_KEYS = [
  "order_received",
  "order_ready",
  "order_out_for_delivery",
  "order_picked_up",
  "order_delivered",
  "order_cancelled",
] as const;

export type NotificationTemplateKey = (typeof NOTIFICATION_TEMPLATE_KEYS)[number];

export interface NotificationTemplate {
  sms?: string;
  emailSubject?: string;
  emailBody?: string;
}

export const DEFAULT_NOTIFICATION_TEMPLATES: Record<NotificationTemplateKey, NotificationTemplate> = {
  order_received: {
    sms: "Hi {customerName}, {storeName} received your wash & fold order {orderNumber} ({weight} lb, {total}). We'll text you when it's ready.",
    emailSubject: "Order {orderNumber} received — {storeName}",
    emailBody:
      "Hi {customerName},\n\nWe received your wash & fold order {orderNumber} at {storeName}.\nWeight: {weight} lb\nTotal: {total}\n\nWe'll let you know as soon as it's ready.\n\nThanks,\n{storeName}",
  },
  order_ready: {
    sms: "Hi {customerName}, your order {orderNumber} from {storeName} is ready for pickup!",
    emailSubject: "Order {orderNumber} is ready — {storeName}",
    emailBody:
      "Hi {customerName},\n\nGood news — your order {orderNumber} is washed, folded and ready for pickup at {storeName}.\n\nThanks,\n{storeName}",
  },
  order_out_for_delivery: {
    sms: "Hi {customerName}, your order {orderNumber} from {storeName} is out for delivery.",
    emailSubject: "Order {orderNumber} is on its way — {storeName}",
    emailBody:
      "Hi {customerName},\n\nYour order {orderNumber} from {storeName} is out for delivery and should reach you soon.\n\nThanks,\n{storeName}",
  },
  order_picked_up: {
    sms: "Hi {customerName}, thanks for picking up order {orderNumber} from {storeName}. See you next time!",
    emailSubject: "Order {orderNumber} picked up — {storeName}",
    emailBody:
      "Hi {customerName},\n\nThanks for picking up order {orderNumber}. We appreciate your business.\n\n{storeName}",
  },
  order_delivered: {
    sms: "Hi {customerName}, your order {orderNumber} from {storeName} has been delivered. Thanks!",
    emailSubject: "Order {orderNumber} delivered — {storeName}",
    emailBody:
      "Hi {customerName},\n\nYour order {orderNumber} has been delivered. Thanks for using {storeName}.\n\n{storeName}",
  },
  order_cancelled: {
    sms: "Hi {customerName}, your order {orderNumber} at {storeName} was cancelled. Please call us with any questions.",
    emailSubject: "Order {orderNumber} cancelled — {storeName}",
    emailBody:
      "Hi {customerName},\n\nYour order {orderNumber} at {storeName} was cancelled. If that wasn't expected, please contact us.\n\n{storeName}",
  },
};

/** Status → template key. Only these transitions notify the customer. */
export const STATUS_TEMPLATE_KEYS: Partial<Record<string, NotificationTemplateKey>> = {
  received: "order_received",
  ready: "order_ready",
  out_for_delivery: "order_out_for_delivery",
  picked_up: "order_picked_up",
  delivered: "order_delivered",
  cancelled: "order_cancelled",
};

export function resolveNotificationTemplates(settings: unknown): Record<NotificationTemplateKey, NotificationTemplate> {
  const stored = (settings as any)?.notificationTemplates || {};
  const out = {} as Record<NotificationTemplateKey, NotificationTemplate>;
  for (const key of NOTIFICATION_TEMPLATE_KEYS) {
    out[key] = { ...DEFAULT_NOTIFICATION_TEMPLATES[key], ...(stored[key] || {}) };
  }
  return out;
}

export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// ============================================================================
// Providers
// ============================================================================

export interface ProviderConfig {
  twilio: { accountSid: string; authToken: string; fromNumber: string } | null;
  resend: { apiKey: string; fromEmail: string } | null;
}

export function detectProviders(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const twilio =
    env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER
      ? {
          accountSid: env.TWILIO_ACCOUNT_SID,
          authToken: env.TWILIO_AUTH_TOKEN,
          fromNumber: env.TWILIO_FROM_NUMBER,
        }
      : null;
  const resend =
    env.RESEND_API_KEY && env.NOTIFICATION_FROM_EMAIL
      ? { apiKey: env.RESEND_API_KEY, fromEmail: env.NOTIFICATION_FROM_EMAIL }
      : null;
  return { twilio, resend };
}

export interface SendAttempt {
  status: "sent" | "not_configured" | "failed" | "skipped";
  provider: string | null;
  error: string | null;
}

export type Transport = (input: {
  channel: "sms" | "email";
  to: string;
  body: string;
  subject?: string;
  providers: ProviderConfig;
}) => Promise<SendAttempt>;

/** Real transport: Twilio Messages API / Resend API over fetch. */
export const defaultTransport: Transport = async ({ channel, to, body, subject, providers }) => {
  try {
    if (channel === "sms") {
      if (!providers.twilio) return { status: "not_configured", provider: null, error: null };
      const auth = Buffer.from(`${providers.twilio.accountSid}:${providers.twilio.authToken}`).toString("base64");
      const resp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${providers.twilio.accountSid}/Messages.json`,
        {
          method: "POST",
          headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ From: providers.twilio.fromNumber, To: to, Body: body }).toString(),
        }
      );
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return { status: "failed", provider: "twilio", error: `Twilio ${resp.status}: ${text.slice(0, 200)}` };
      }
      return { status: "sent", provider: "twilio", error: null };
    }
    // email
    if (!providers.resend) return { status: "not_configured", provider: null, error: null };
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${providers.resend.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: providers.resend.fromEmail, to, subject: subject || "", text: body }),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      return { status: "failed", provider: "resend", error: `Resend ${resp.status}: ${text.slice(0, 200)}` };
    }
    return { status: "sent", provider: "resend", error: null };
  } catch (err: any) {
    return {
      status: "failed",
      provider: channel === "sms" ? (providers.twilio ? "twilio" : null) : providers.resend ? "resend" : null,
      error: err?.message || "Transport error",
    };
  }
};
