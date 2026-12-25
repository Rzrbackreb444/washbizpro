import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { errorText } from "@/lib/api-error";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CreditCard } from "lucide-react";

/**
 * Connect this store's own Stripe account. Card money goes from the customer
 * straight to that account; WashBizPro never holds it. Owner only.
 */
interface CardPaymentState {
  configured: boolean;
  connected: boolean;
  chargesEnabled: boolean;
  needsInfo: boolean;
  stale?: boolean;
}

export default function CardPaymentsPanel({ storeId, returned }: { storeId: string; returned: string | null }) {
  const status = useQuery<CardPaymentState>({
    queryKey: [`/api/stores/${storeId}/card-payments`],
    enabled: !!storeId,
    staleTime: 0,
  });
  const connect = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/stores/${storeId}/card-payments/connect`)).json(),
    onSuccess: (d: { url: string }) => {
      window.location.href = d.url;
    },
  });
  const s = status.data;

  const line = !s
    ? null
    : !s.configured
    ? "Card payments are not turned on for this WashBizPro server yet. Cash sales work as usual."
    : !s.connected
    ? "Connect your own Stripe account to take cards. The money goes straight to you, and Stripe pays it out to your bank."
    : s.chargesEnabled
    ? s.needsInfo
      ? "This store can take cards. Stripe is asking for more details, so finish them to keep cards working."
      : "This store can take cards. Sales go straight to your Stripe account."
    : "Your Stripe account is started but cannot take cards yet. Finish the questions Stripe asked.";

  const action = !s?.configured
    ? null
    : !s.connected
    ? "Connect Stripe"
    : !s.chargesEnabled || s.needsInfo
    ? "Continue with Stripe"
    : null;

  return (
    <Card data-testid="card-payments-panel">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-[#1d3f63]">
          <CreditCard className="h-5 w-5 text-[#17b3a6]" /> Card payments
          {s?.connected && (
            <Badge className={s.chargesEnabled ? "bg-[#17b3a6] text-white" : "bg-amber-500 text-white"}>
              {s.chargesEnabled ? "On" : "Not finished"}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {status.isLoading && <p className="text-sm text-slate-500">Checking with Stripe...</p>}
        {status.isError && (
          <p className="text-sm text-red-600">{errorText(status.error, "Could not load card payment settings.")}</p>
        )}
        {returned === "expired" && action && (
          <p className="text-sm text-amber-700">That Stripe link ran out. Press the button for a new one.</p>
        )}
        {line && <p className="text-sm text-slate-600">{line}</p>}
        {s?.stale && <p className="text-xs text-slate-500">Stripe did not answer just now. This is the last known status.</p>}
        {connect.isError && (
          <p className="text-sm text-red-600" role="alert">
            {errorText(connect.error, "Stripe could not start the setup. Please try again.")}
          </p>
        )}
        {action && (
          <Button
            className="min-h-[44px] bg-[#1d3f63] hover:bg-[#16314d] text-white"
            disabled={connect.isPending}
            onClick={() => connect.mutate()}
            data-testid="button-connect-stripe"
          >
            {connect.isPending ? "Opening Stripe..." : action}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
