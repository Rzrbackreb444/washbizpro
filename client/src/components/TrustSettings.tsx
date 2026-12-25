import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import type { TrustConfig, ProtectionPlan } from "@shared/trust";

/** Owner settings for protection, fees, tips, approvals and the policy blocks. */

function Num({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block text-xs space-y-1">
      <span>{label}</span>
      <Input type="number" min={0} step="any" value={value} onChange={(e) => onChange(Number(e.target.value) || 0)} />
    </label>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export default function TrustSettings({ trust, onChange, laundromatId }: { trust: TrustConfig; onChange: (t: TrustConfig) => void; laundromatId?: string }) {
  const { data: waitlist } = useQuery<{ total: number; demandByZip: Array<{ zip: string; count: number }> }>({
    queryKey: [`/api/website/waitlist${laundromatId ? `?laundromatId=${laundromatId}` : ""}`],
  });
  const set = <K extends keyof TrustConfig>(key: K, value: TrustConfig[K]) => onChange({ ...trust, [key]: value });
  const setPlan = (i: number, patch: Partial<ProtectionPlan>) =>
    set("protection", { ...trust.protection, plans: trust.protection.plans.map((p, n) => (n === i ? { ...p, ...patch } : p)) });

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Order protection</CardTitle>
          <CardDescription>
            Off until you turn it on. These limits are your promise to customers, so set what you can actually pay and check your
            insurance first.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Toggle label="Offer protection plans" checked={trust.protection.enabled} onChange={(v) => set("protection", { ...trust.protection, enabled: v })} />
          {trust.protection.plans.map((plan, i) => (
            <div key={plan.id} className="border rounded-lg p-3 space-y-2">
              <Input value={plan.name} onChange={(e) => setPlan(i, { name: e.target.value })} aria-label="Plan name" />
              <div className="grid grid-cols-2 gap-2">
                {plan.kind === "flat" && <Num label="Price per order ($)" value={plan.price} onChange={(n) => setPlan(i, { price: n })} />}
                {plan.kind === "declared" && (
                  <>
                    <Num label="Rate on value (%)" value={plan.declaredRatePercent} onChange={(n) => setPlan(i, { declaredRatePercent: n })} />
                    <Num label="Minimum fee ($)" value={plan.declaredMinimumFee} onChange={(n) => setPlan(i, { declaredMinimumFee: n })} />
                    <Num label="Free up to ($)" value={plan.declaredFloor} onChange={(n) => setPlan(i, { declaredFloor: n })} />
                  </>
                )}
                <Num label="Limit per item ($)" value={plan.perItemLimit} onChange={(n) => setPlan(i, { perItemLimit: n })} />
                <Num label="Limit per order ($)" value={plan.perOrderLimit} onChange={(n) => setPlan(i, { perOrderLimit: n })} />
              </div>
            </div>
          ))}
          <Num label="Days to file a claim" value={trust.protection.claimWindowDays} onChange={(n) => set("protection", { ...trust.protection, claimWindowDays: n })} />
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Pickup distance, tips and weigh-in</CardTitle>
            <CardDescription>
              Distance fees are on top of your pickup fee and need your store's saved map location. Zero means off.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <Num label="Free miles" value={trust.delivery.freeRadiusMiles} onChange={(n) => set("delivery", { ...trust.delivery, freeRadiusMiles: n })} />
              <Num label="$ per extra mile" value={trust.delivery.perMileFee} onChange={(n) => set("delivery", { ...trust.delivery, perMileFee: n })} />
              <Num label="Max miles" value={trust.delivery.maxRadiusMiles} onChange={(n) => set("delivery", { ...trust.delivery, maxRadiusMiles: n })} />
            </div>
            <Toggle label="Take tips online" checked={trust.tips.enabled} onChange={(v) => set("tips", { ...trust.tips, enabled: v })} />
            {trust.tips.enabled && (
              <Input
                placeholder="Who gets the tip? e.g. 100% goes to the attendant and driver"
                value={trust.tips.note}
                onChange={(e) => set("tips", { ...trust.tips, note: e.target.value })}
              />
            )}
            <Toggle
              label="Customer approves big weight increases"
              checked={trust.weightApproval.enabled}
              onChange={(v) => set("weightApproval", { ...trust.weightApproval, enabled: v })}
            />
            <Num
              label="Ask when the weight is over the estimate by (%)"
              value={trust.weightApproval.tolerancePercent}
              onChange={(n) => set("weightApproval", { ...trust.weightApproval, tolerancePercent: n })}
            />
            <Toggle label="Show bag-by-bag progress to customers" checked={trust.custody.enabled} onChange={(v) => set("custody", { enabled: v })} />
            <Toggle label="Let customers message you from their order" checked={trust.messaging.enabled} onChange={(v) => set("messaging", { enabled: v })} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Page text</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Label>Items you don't accept (one per line)</Label>
            <Textarea
              rows={5}
              value={trust.notAcceptedItems.join("\n")}
              onChange={(e) => set("notAcceptedItems", e.target.value.split("\n"))}
            />
            <Label>How it works</Label>
            {trust.howItWorks.map((step, i) => (
              <div key={i} className="space-y-1">
                <Input
                  value={step.title}
                  onChange={(e) => set("howItWorks", trust.howItWorks.map((s, n) => (n === i ? { ...s, title: e.target.value } : s)))}
                />
                <Textarea
                  rows={2}
                  value={step.body}
                  onChange={(e) => set("howItWorks", trust.howItWorks.map((s, n) => (n === i ? { ...s, body: e.target.value } : s)))}
                />
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Waitlist demand</CardTitle>
            <CardDescription>{waitlist?.total || 0} people outside your area asked to be told.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {(waitlist?.demandByZip || []).slice(0, 20).map((z) => (
              <Button key={z.zip} variant="outline" size="sm" type="button">
                {z.zip}: {z.count}
              </Button>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
