import { useEffect, useState } from "react";
import { Elements, PaymentElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";

/**
 * Real card payment for a register transaction.
 *
 * The server created the transaction with server-computed totals; this form
 * asks the server for a PaymentIntent for that transaction, collects the
 * card through Stripe Elements, and then asks the SERVER to confirm — the
 * transaction is only "paid" once the server has verified the succeeded
 * intent (or the Stripe webhook lands). Nothing here can name a price.
 */

const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;
const stripePromise = publishableKey ? loadStripe(publishableKey) : null;

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

function InnerForm({
  transactionId,
  onPaid,
  onCancel,
}: {
  transactionId: string;
  onPaid: () => void;
  onCancel: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePay = async () => {
    if (!stripe || !elements) return;
    setSubmitting(true);
    setError(null);
    const { error: confirmError, paymentIntent } = await stripe.confirmPayment({
      elements,
      redirect: "if_required",
    });
    if (confirmError) {
      setError(confirmError.message || "The card was not accepted. Please try again.");
      setSubmitting(false);
      return;
    }
    if (!paymentIntent) {
      setError("Payment did not complete. Please try again.");
      setSubmitting(false);
      return;
    }
    try {
      // Server re-reads the intent from Stripe and marks paid only on a
      // verified success for the exact server-side amount.
      await apiRequest(`/api/pos/transactions/${transactionId}/confirm-payment`, {
        method: "POST",
        body: JSON.stringify({ paymentIntentId: paymentIntent.id }),
      });
      onPaid();
    } catch (e: any) {
      setError(
        paymentIntent.status === "succeeded"
          ? "The card was charged but confirmation is pending — check the order in a moment; do not charge the customer again."
          : "Payment has not succeeded yet. Please try again."
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PaymentElement />
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          className="flex-1 min-h-[48px] bg-accent hover:bg-accent/90 text-accent-foreground"
          disabled={!stripe || !elements || submitting}
          onClick={handlePay}
        >
          {submitting ? "Processing…" : "Charge Card"}
        </Button>
        <Button type="button" variant="outline" className="min-h-[48px]" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export default function CardPaymentForm({
  transactionId,
  total,
  onPaid,
  onCancel,
}: {
  transactionId: string;
  total: number;
  onPaid: () => void;
  onCancel: () => void;
}) {
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest(`/api/pos/transactions/${transactionId}/payment`, {
          method: "POST",
          body: JSON.stringify({ paymentMethod: "card" }),
        });
        if (!cancelled) setClientSecret(res.clientSecret);
      } catch (e: any) {
        if (!cancelled) setLoadError(e?.message || "Card payments could not be started.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [transactionId]);

  if (!stripePromise) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Card payments are not configured for this store yet. Take cash for this sale, or ask the
          owner to finish the Stripe setup.
        </p>
        <Button type="button" variant="outline" className="min-h-[48px] w-full" onClick={onCancel}>
          Back
        </Button>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-destructive" role="alert">
          {loadError}
        </p>
        <Button type="button" variant="outline" className="min-h-[48px] w-full" onClick={onCancel}>
          Back
        </Button>
      </div>
    );
  }

  if (!clientSecret) {
    return <p className="text-sm text-muted-foreground py-6 text-center">Preparing secure card payment…</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm">
        Total due: <span className="font-semibold">{formatCurrency(total)}</span>
      </p>
      <Elements stripe={stripePromise} options={{ clientSecret, appearance: { theme: "stripe" } }}>
        <InnerForm transactionId={transactionId} onPaid={onPaid} onCancel={onCancel} />
      </Elements>
    </div>
  );
}
