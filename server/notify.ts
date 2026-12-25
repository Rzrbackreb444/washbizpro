// Outbound customer messages: texts through Twilio, email through Resend.
// Both are plain HTTPS calls (no SDK), both are optional, and both report
// truthfully whether a message actually left: callers must never tell an
// operator or a customer that something was sent when it was not.

/** Turn a US phone number as people type it into the +1XXXXXXXXXX form Twilio needs. */
export function toE164Us(phone: string): string | null {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export function smsConfigured(): boolean {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER
  );
}

/** Send one text. Resolves true only when Twilio accepted the message. */
export async function sendSms(toPhone: string, body: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  const to = toE164Us(toPhone);
  if (!sid || !token || !from || !to) return false;
  try {
    const auth = Buffer.from(`${sid}:${token}`).toString("base64");
    const params = new URLSearchParams({ To: to, From: from, Body: body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The verified sender address. NOTIFICATION_FROM_EMAIL is the setting the
 * order notifications (server/notifications.ts) already use, so one value
 * covers every email the app sends; EMAIL_FROM is accepted as well.
 */
function emailFrom(): string {
  return String(process.env.NOTIFICATION_FROM_EMAIL || process.env.EMAIL_FROM || "").trim();
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && emailFrom());
}

/** Send one plain-text email. Resolves true only when Resend accepted it. */
export async function sendEmail(message: { to: string; subject: string; text: string }): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = emailFrom();
  if (!apiKey || !from || !message.to) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The site's own public address, for links that go out in messages. It comes
 * from configuration only, never from the incoming request's Host header,
 * which a caller can set to anything.
 */
export function publicBaseUrl(): string | null {
  const raw = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+/i.test(raw) ? raw : null;
}
