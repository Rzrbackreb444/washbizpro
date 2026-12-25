import { useState } from "react";
import { Elements, PaymentElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { errorText } from "@/lib/api-error";
import { cardFormAvailable, stripeForStore } from "@/lib/store-stripe";

/**
 * Save a customer's card on file (Wave P1).
 *
 * Consent comes FIRST: the checkbox must be ticked before the server is
 * even asked for a SetupIntent — the server records the consent (who took
 * it, when) on the customer record before creating the intent, and
 * refuses without it. Stripe Elements collects the card; the server then
 * re-reads the SetupIntent and stores only brand/last4 + Stripe ids.
 */

function InnerForm({
  customerId,
  setupIntentId,
  onSaved,
  onCancel,
}: {
  customerId: string;
  setupIntentId: string;
  onSaved: (card: { brand: string | null; last4: string | null }) => void;
  onCancel: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!stripe || !elements) return;
    setSubmitting(true);
    setError(null);
    const { error: confirmError, setupIntent } = await stripe.confirmSetup({
      elements,
      redirect: "if_required",
    });
    if (confirmError) {
      setError(confirmError.message || "The card was not accepted. Please try again.");
      setSubmitting(false);
      return;
    }
    if (!setupIntent || setupIntent.status !== "succeeded") {
      setError("Card setup did not complete. Please try again.");
      setSubmitting(false);
      return;
    }
    try {
      const res = await apiRequest("POST", `/api/customers/${customerId}/card/confirm`, { setupIntentId });
      const data = await res.json();
      onSaved({ brand: data.cardBrand ?? null, last4: data.cardLast4 ?? null });
    } catch (e: any) {
      setError(
        "The card was verified with Stripe but saving it here didn't finish — try saving again; do not re-enter the card unless asked."
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3">
      <PaymentElement />
      {error && (
        <p className="text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          className="bg-[#0e8f84] hover:bg-[#0b7a70] text-white"
          disabled={!stripe || !elements || submitting}
          onClick={handleSave}
          data-testid="button-card-save"
        >
          {submitting ? "Saving…" : "Save card on file"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export default function CardOnFileForm({
  customerId,
  onSaved,
  onCancel,
}: {
  customerId: string;
  onSaved: (card: { brand: string | null; last4: string | null }) => void;
  onCancel: () => void;
}) {
  const [consent, setConsent] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [setupIntentId, setSetupIntentId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!cardFormAvailable) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-slate-500">
          Card payments are not configured for this store yet, so a card can't be saved. Ask the owner to finish the
          Stripe setup first.
        </p>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          Back
        </Button>
      </div>
    );
  }

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await apiRequest("POST", `/api/customers/${customerId}/card/setup-intent`, { consent: true });
      const data = await res.json();
      setAccountId(data.stripeAccountId);
      setClientSecret(data.clientSecret);
      setSetupIntentId(data.setupIntentId);
    } catch (e: any) {
      setError(errorText(e, "Card setup could not be started."));
    } finally {
      setStarting(false);
    }
  };

  if (!clientSecret || !setupIntentId || !accountId) {
    return (
      <div className="space-y-3">
        <label className="flex items-start gap-2 text-xs text-slate-600">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            data-testid="checkbox-card-consent"
          />
          <span>
            The customer agrees to keep this card on file for future wash &amp; fold orders and, if they enroll,
            membership billing. Consent is recorded on their customer record before the card is saved.
          </span>
        </label>
        {error && (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            className="bg-[#1d3f63] hover:bg-[#17b3a6] text-white"
            disabled={!consent || starting}
            onClick={start}
            data-testid="button-card-start"
          >
            {starting ? "Starting…" : "Continue to card entry"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Elements stripe={stripeForStore(accountId)} options={{ clientSecret, appearance: { theme: "stripe" } }}>
      <InnerForm customerId={customerId} setupIntentId={setupIntentId} onSaved={onSaved} onCancel={onCancel} />
    </Elements>
  );
}
