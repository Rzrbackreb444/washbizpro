// WashBizPro server entry — standalone POS (extracted from washbizhub3).
import express from "express";
import path from "path";
import fs from "fs";
import { setupAuth } from "./auth";
import { registerPosRoutes } from "./pos-routes";
import { registerPaymentRoutes } from "./payments";
import { registerWdfRoutes } from "./wdf-routes";
import { registerPortalRoutes } from "./portal-routes";
import { registerBillingRoutes } from "./billing";
import { registerSquareRoutes } from "./square";
import { registerEquipmentRoutes } from "./equipment-routes";
import { registerCrmRoutes } from "./crm-routes";
import { registerWdfOrderRoutes } from "./wdf-orders-routes";
import { registerSettingsRoutes } from "./settings-routes";
import { registerTeamRoutes } from "./team-routes";
import { registerTrackingRoutes } from "./tracking-routes";
import { registerFloorOpsRoutes } from "./floor-ops-routes";
import { registerPricingIntelRoutes } from "./pricing-intel-routes";
import { registerMembershipRoutes } from "./membership";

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
registerSquareRoutes(app);
registerEquipmentRoutes(app);
registerCrmRoutes(app);
registerWdfOrderRoutes(app);
registerSettingsRoutes(app);
registerTeamRoutes(app);
registerTrackingRoutes(app);
registerFloorOpsRoutes(app);
registerPricingIntelRoutes(app);
registerMembershipRoutes(app);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "washbizpro" });
});

if (process.env.NODE_ENV === "development") {
  // Development (npm run dev, Google AI Studio preview): there is no built
  // client on disk, so serve it through Vite in middleware mode — otherwise
  // GET / falls through to Express's "Cannot GET /". Vite is loaded lazily
  // via dynamic import so the bundled production server never pulls it in.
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
  // Production: serve the built client.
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
