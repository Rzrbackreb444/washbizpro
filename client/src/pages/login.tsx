import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { signInWithGoogle } from "@/lib/firebase";

export default function Login() {
  const [, navigate] = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  async function routeAfterSignIn() {
    await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    try {
      const res = await apiRequest("GET", "/api/stores");
      const stores = await res.json();
      navigate(Array.isArray(stores) && stores.length > 0 ? "/pos-suite" : "/onboarding");
    } catch {
      navigate("/pos-suite");
    }
  }

  async function onGoogleSignIn() {
    setGoogleBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
      await apiRequest("POST", "/api/auth/firebase");
      await routeAfterSignIn();
    } catch (err: any) {
      const code = err?.code as string | undefined;
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setError(null);
      } else {
        setError("Google sign-in could not be completed. Please try again.");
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
      await apiRequest("POST", "/api/auth/login", { email, password });
      await routeAfterSignIn();
    } catch {
      setError("Invalid email or password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#1d3f63] px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl">Sign in to WashBizPro</CardTitle>
          <CardDescription>Operator sign-in for your laundromat POS.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            type="button"
            variant="outline"
            disabled={googleBusy || busy}
            onClick={onGoogleSignIn}
            className="w-full h-12 font-medium"
            data-testid="button-google-signin"
          >
            {googleBusy ? "Signing in with Google…" : "Continue with Google"}
          </Button>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-card px-2 text-muted-foreground">Or sign in with email</span>
            </div>
          </div>

          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-12" />
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" disabled={busy || googleBusy} className="w-full h-12 bg-[#17b3a6] hover:bg-[#0e8f84] text-white">
              {busy ? "Signing in…" : "Sign in"}
            </Button>
            <p className="text-sm text-center text-muted-foreground">
              New to WashBizPro?{" "}
              <Link href="/signup" className="text-[#17b3a6] underline">
                Create an account
              </Link>
            </p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
