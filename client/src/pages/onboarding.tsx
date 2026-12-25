import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Store, ArrowRight, Settings2 } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";

/**
 * First-run store setup. Before Wave 1 this flow did not exist: signup
 * created an account with zero stores, POST /api/stores existed but no UI
 * ever called it, and the register answered 400 "No laundromat associated
 * with user" behind a blank services grid. This page is the front door:
 * account → store → working register.
 */
export default function Onboarding() {
  const { data: stores, isLoading } = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const [form, setForm] = useState({ name: "", address: "", city: "", state: "", zipCode: "", phone: "" });
  const [created, setCreated] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function set(k: keyof typeof form) {
    return (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const store = await apiRequest("/api/stores", {
        method: "POST",
        body: JSON.stringify(form),
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/stores"] });
      setCreated(store);
    } catch (err: any) {
      setError("Could not create your store. Check the details and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-secondary">
        <p className="text-white/80 text-sm">Loading…</p>
      </div>
    );
  }

  const existing = Array.isArray(stores) && stores.length > 0 ? stores[0] : null;

  // Already set up — this page is a wrong turn, point back at the app.
  if (existing && !created) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-secondary px-4 py-10">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-2xl flex items-center gap-2">
              <CheckCircle2 className="h-6 w-6 text-accent" /> You're set up
            </CardTitle>
            <CardDescription>
              <span className="font-medium text-foreground">{existing.name}</span> is already connected to your account.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button className="w-full h-12 bg-accent hover:bg-accent/90 text-accent-foreground" asChild>
              <Link href="/pos-suite">Open the register <ArrowRight className="h-4 w-4 ml-2" /></Link>
            </Button>
            <Button variant="outline" className="w-full h-12" asChild>
              <Link href="/pos-command-center">Go to Command Center</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (created) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-secondary px-4 py-10">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-2xl flex items-center gap-2">
              <CheckCircle2 className="h-6 w-6 text-accent" /> {created.name} is live
            </CardTitle>
            <CardDescription>Your store is created and connected to the register.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-lg bg-muted p-4 space-y-2 text-sm">
              <p className="font-medium flex items-center gap-2"><Settings2 className="h-4 w-4 text-accent" /> One last step</p>
              <p className="text-muted-foreground">
                The register sells from your store's wash-dry-fold pricing. The default
                price book is ready to use — review it any time in the register's
                Settings tab and set your per-pound price and tax rate.
              </p>
            </div>
            <Button className="w-full h-12 bg-accent hover:bg-accent/90 text-accent-foreground" asChild>
              <Link href="/pos-suite">Open the register <ArrowRight className="h-4 w-4 ml-2" /></Link>
            </Button>
            <Button variant="outline" className="w-full h-12" asChild>
              <Link href="/pos-command-center">Go to Command Center</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-secondary px-4 py-10">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl flex items-center gap-2">
            <Store className="h-6 w-6 text-accent" /> Set up your store
          </CardTitle>
          <CardDescription>
            Step 2 of 2 — tell WashBizPro about your laundromat. This is what the
            register, orders, and reports are built on.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="storeName">Store name</Label>
              <Input id="storeName" required value={form.name} onChange={set("name")} placeholder="Sunshine Laundromat" className="h-12" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="address">Street address</Label>
              <Input id="address" required value={form.address} onChange={set("address")} placeholder="123 Main St" className="h-12" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="city">City</Label>
                <Input id="city" required value={form.city} onChange={set("city")} className="h-12" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="state">State</Label>
                <Input id="state" required value={form.state} onChange={set("state")} className="h-12" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="zipCode">ZIP code</Label>
                <Input id="zipCode" required value={form.zipCode} onChange={set("zipCode")} className="h-12" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Phone (optional)</Label>
                <Input id="phone" value={form.phone} onChange={set("phone")} className="h-12" />
              </div>
            </div>
            {error && <p className="text-sm text-red-400">{error}</p>}
            <Button type="submit" disabled={busy} className="w-full h-12 bg-accent hover:bg-accent/90 text-accent-foreground">
              {busy ? "Creating store…" : "Create my store"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
