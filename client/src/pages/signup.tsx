import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { signInWithGoogle } from "@/lib/firebase";

const PLAN_OPTIONS = [
  { id: "free", name: "Free", price: "$0", blurb: "Try the register" },
  { id: "standard", name: "Standard", price: "$99/mo", blurb: "Single location, analytics included" },
  { id: "enterprise", name: "Enterprise", price: "$299/mo", blurb: "Multiple locations" },
] as const;

export default function Signup() {
  const [, navigate] = useLocation();
  const [form, setForm] = useState({ email: "", password: "", firstName: "", lastName: "", companyName: "" });
  const [plan, setPlan] = useState<string>(() => {
    const p = new URLSearchParams(window.location.search).get("plan");
    return p === "standard" || p === "enterprise" ? p : "free";
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  function set(k: keyof typeof form) {
    return (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  }

  async function continueAfterAccountCreation() {
    await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    if (plan !== "free") {
      try {
        const res = await apiRequest("POST", "/api/billing/checkout", { plan });
        const data = await res.json();
        if (data?.url) {
          window.location.href = data.url;
          return;
        }
      } catch {
        // Account exists either way; the upgrade page can retry checkout.
      }
      navigate("/upgrade");
      return;
    }
    try {
      const res = await apiRequest("GET", "/api/stores");
      const stores = await res.json();
      navigate(Array.isArray(stores) && stores.length > 0 ? "/pos-suite" : "/onboarding");
    } catch {
      navigate("/onboarding");
    }
  }

  async function onGoogleSignup() {
    setGoogleBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
      await apiRequest("POST", "/api/auth/firebase");
      await continueAfterAccountCreation();
    } catch (err: any) {
      const code = err?.code as string | undefined;
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setError(null);
      } else {
        setError("Google sign-up could not be completed. Please try again.");
      }
    } finally {
      setGoogleBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest("POST", "/api/auth/signup", form);
      await continueAfterAccountCreation();
    } catch (err: any) {
      setError(err?.message?.includes("409") ? "An account with this email already exists." : "Could not create your account. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-secondary px-4 py-10">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl">Create your WashBizPro account</CardTitle>
          <CardDescription>Set up the POS for your laundromat in minutes.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            type="button"
            variant="outline"
            disabled={googleBusy || busy}
            onClick={onGoogleSignup}
            className="w-full h-12 font-medium"
            data-testid="button-google-signup"
          >
            {googleBusy ? "Continuing with Google…" : "Continue with Google"}
          </Button>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-card px-2 text-muted-foreground">Or create with email</span>
            </div>
          </div>

          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="firstName">First name</Label>
                <Input id="firstName" value={form.firstName} onChange={set("firstName")} className="h-12" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="lastName">Last name</Label>
                <Input id="lastName" value={form.lastName} onChange={set("lastName")} className="h-12" />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="companyName">Business name</Label>
              <Input id="companyName" value={form.companyName} onChange={set("companyName")} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" required value={form.email} onChange={set("email")} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" required minLength={8} value={form.password} onChange={set("password")} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label>Plan</Label>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Choose a plan">
                {PLAN_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={plan === option.id}
                    onClick={() => setPlan(option.id)}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      plan === option.id ? "border-accent bg-accent/10" : "border-input hover:bg-muted/50"
                    }`}
                  >
                    <span className="block font-medium text-sm">{option.name}</span>
                    <span className="block font-bold">{option.price}</span>
                    <span className="block text-xs text-muted-foreground mt-1">{option.blurb}</span>
                  </button>
                ))}
              </div>
              {plan !== "free" && (
                <p className="text-xs text-muted-foreground">
                  You'll finish at Stripe checkout right after creating the account.
                  The plan activates when payment confirms.
                </p>
              )}
            </div>
            {error && <p className="text-sm text-red-400">{error}</p>}
            <Button type="submit" disabled={busy || googleBusy} className="w-full h-12 bg-accent hover:bg-accent/90 text-accent-foreground">
              {busy ? "Creating account…" : plan === "free" ? "Create account" : "Create account & continue to payment"}
            </Button>
            <p className="text-sm text-center text-muted-foreground">
              Already have an account?{" "}
              <Link href="/login" className="text-accent underline">
                Sign in
              </Link>
            </p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
