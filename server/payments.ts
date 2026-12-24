// Stripe payments for WashBizPro POS — see Phase 2.
// The webhook route is registered here (before express.json) because Stripe
// signature verification requires the raw request body.
import express from "express";
import type { Express } from "express";

export function registerPaymentRoutes(app: Express) {
  app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), (_req, res) => {
    // Implemented in Phase 2 (money path). Until then, acknowledge nothing.
    return res.status(501).json({ error: "Stripe webhook not yet configured" });
  });
}
