// WashBizPro server entry — Wave 3 Full Suite:
// POS + Website Builder + CVRPTW Logistics + Floor Ops + 24/7 AI Receptionist
// + WashBizHub Store Command Center (IoT Fleet / Service Guy AI / Utility Leak)
// + B2B Net-30 & Multi-Store HQ + Cloud SQL / Firebase Bridge.
import express from "express";
import path from "path";
import fs from "fs";
import { setupAuth } from "./auth";
import { registerPosRoutes } from "./pos-routes";
import { registerPaymentRoutes } from "./payments";
import { registerWdfRoutes } from "./wdf-routes";
import { registerPortalRoutes } from "./portal-routes";
import { registerBillingRoutes } from "./billing";
import { registerWebsiteRoutes } from "./website-routes";
import { registerFloorOpsRoutes } from "./floor-ops-routes";
import { registerLogisticsRoutes } from "./logistics-routes";
import { registerSquareRoutes } from "./square";
import { registerEquipmentRoutes } from "./equipment-routes";
import { registerCrmRoutes } from "./crm-routes";
import { registerWdfOrderRoutes } from "./wdf-orders-routes";
import { registerSettingsRoutes } from "./settings-routes";
import { registerPreviewGuards } from "./preview-state";
import { registerInfraRoutes } from "./firebase-bridge";
import { registerAiReceptionistRoutes } from "./ai-receptionist-routes";
import { registerFleetUtilityRoutes } from "./fleet-utility-routes";
import { registerGrowthB2bRoutes } from "./growth-b2b-routes";
import { registerPricingIntelRoutes } from "./pricing-intel-routes";

const app = express();

// Stripe webhook needs the raw body for signature verification — parse that
// path raw before the JSON body parser touches it.
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));

setupAuth(app);
registerPosRoutes(app);
registerPaymentRoutes(app);
registerWdfRoutes(app);
registerPortalRoutes(app);
registerBillingRoutes(app);
registerWebsiteRoutes(app);
registerFloorOpsRoutes(app);
registerLogisticsRoutes(app);
registerSquareRoutes(app);
registerEquipmentRoutes(app);
registerCrmRoutes(app);
registerWdfOrderRoutes(app);
registerSettingsRoutes(app);
// Waves 3 and 4 are previews on sample data: sign-in required, state kept
// per account, Twilio webhooks answered neutrally (see preview-state.ts).
registerPreviewGuards(app);
registerInfraRoutes(app);
registerAiReceptionistRoutes(app);
registerFleetUtilityRoutes(app);
registerGrowthB2bRoutes(app);
registerPricingIntelRoutes(app);

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "washbizpro",
    wave: 4,
    modules: [
      "pos",
      "payments",
      "wdf",
      "portal",
      "website-builder",
      "floor-ops",
      "cvrptw-logistics",
      "ai-receptionist",
      "fleet-command-service-guy",
      "utility-leak-detector",
      "b2b-net30-hq",
      "cloud-sql-firebase-bridge",
      "rbac-pricing-intel",
    ],
  });
});

if (process.env.NODE_ENV === "development") {
  const { createServer: createViteServer } = await import("vite");
  const clientDir = path.resolve(import.meta.dirname, "../client");
  const vite = await createViteServer({
    configFile: path.resolve(import.meta.dirname, "../vite.config.ts"),
    server: { middlewareMode: true },
    appType: "custom",
  });
  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    try {
      const template = fs.readFileSync(path.join(clientDir, "index.html"), "utf-8");
      const html = await vite.transformIndexHtml(req.originalUrl, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(html);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
} else {
  const publicDir = path.resolve(import.meta.dirname, "public");
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(publicDir, "index.html"));
    });
  }
}

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => {
  console.log(`WashBizPro server listening on port ${port}`);
});
