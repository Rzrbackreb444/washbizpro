import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { signInWithGoogle } from "@/lib/firebase";
import { errorText } from "@/lib/api-error";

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
        setError(errorText(err, "Google sign-in could not be completed. Please try again."));
      }
    } finally {
      setGoogleBusy(false);
    }
  }

  // Forgot / Reset Password Modal
  const [showReset, setShowReset] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetStep, setResetStep] = useState<"request" | "confirm" | "done">("request");
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  // The reset email links to /login?resetToken=...: open the dialog on the
  // new-password step with the code already filled in.
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("resetToken");
    if (fromLink) {
      setResetToken(fromLink);
      setResetStep("confirm");
      setResetMsg("Choose a new password for your account.");
      setShowReset(true);
    }
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest("POST", "/api/auth/login", { email, password });
      await routeAfterSignIn();
    } catch (err) {
      setError(errorText(err, "Sign-in could not be completed. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function onRequestReset(e: React.FormEvent) {
    e.preventDefault();
    setResetMsg(null);
    try {
      const res = await apiRequest("POST", "/api/auth/forgot-password", { email: resetEmail });
      const data = await res.json();
      if (data.devResetToken) {
        setResetToken(data.devResetToken);
      }
      setResetMsg(data.message);
      setResetStep("confirm");
    } catch (err: any) {
      setResetMsg(errorText(err, "Could not request password reset."));
    }
  }

  async function onConfirmReset(e: React.FormEvent) {
    e.preventDefault();
    setResetMsg(null);
    try {
      await apiRequest("POST", "/api/auth/reset-password", {
        token: resetToken,
        newPassword,
      });
      setResetStep("done");
      setResetMsg("Password updated! You can now sign in.");
    } catch (err: any) {
      setResetMsg(errorText(err, "Invalid or expired reset token."));
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#1d3f63] px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
            <Link href="/" className="hover:underline">
              ← Back to WashBizPro
            </Link>
            <Link href="/demo" className="text-[#0e8f84] font-semibold hover:underline">
              Try Live Demo
            </Link>
          </div>
          <CardTitle className="text-2xl">Sign in to WashBizPro</CardTitle>
          <CardDescription>Operator sign-in for your laundromat POS &amp; Website Studio.</CardDescription>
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
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-12"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                <button
                  type="button"
                  onClick={() => {
                    setResetEmail(email);
                    setResetStep("request");
                    setResetMsg(null);
                    setShowReset(true);
                  }}
                  className="text-xs text-[#0e8f84] hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <Input
                id="password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-12"
              />
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button
              type="submit"
              disabled={busy || googleBusy}
              className="w-full h-12 bg-[#17b3a6] hover:bg-[#0e8f84] text-white"
            >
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

      <Dialog open={showReset} onOpenChange={setShowReset}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Operator Password</DialogTitle>
            <DialogDescription>
              We'll email a reset code that works for 1 hour.
            </DialogDescription>
          </DialogHeader>
          {resetStep === "request" && (
            <form onSubmit={onRequestReset} className="space-y-3">
              <div>
                <Label className="text-xs">Account Email</Label>
                <Input
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full bg-[#0e8f84] text-white">
                Email Me a Reset Code
              </Button>
            </form>
          )}
          {resetStep === "confirm" && (
            <form onSubmit={onConfirmReset} className="space-y-3">
              {resetMsg && <p className="text-xs text-muted-foreground">{resetMsg}</p>}
              <div>
                <Label className="text-xs">Reset Code (from the email)</Label>
                <Input
                  required
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
              <div>
                <Label className="text-xs">New Password (8+ characters)</Label>
                <Input
                  type="password"
                  minLength={8}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full bg-[#0e8f84] text-white">
                Update Password
              </Button>
            </form>
          )}
          {resetStep === "done" && (
            <div className="space-y-3">
              <p className="text-sm text-emerald-700 font-medium">{resetMsg}</p>
              <Button onClick={() => setShowReset(false)} className="w-full">
                Return to Sign In
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
