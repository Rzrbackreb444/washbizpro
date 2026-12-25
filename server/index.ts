// WashBizPro server entry - standalone POS + Website Builder + CVRPTW Logistics + Floor Ops.
import express from "express";
import path from "path";
import fs from "fs";
import { setupAuth } from "./auth";
import { registerPosRoutes } from "./pos-routes";
import { registerPaymentRoutes } from "./payments";
import { registerWdfRoutes } from "./wdf-routes";
import { registerPortalRoutes } from "./portal-routes";
import { registerBillingRoutes } from "./billing";
import { injectMeta } from "@shared/storefront-extras";
import { publicBaseUrl } from "./notify";
import { registerWebsiteRoutes, storefrontMeta } from "./website-routes";
import { registerFloorOpsRoutes } from "./floor-ops-routes";
import { registerLogisticsRoutes } from "./logistics-routes";
import { registerSquareRoutes } from "./square";
import { registerEquipmentRoutes } from "./equipment-routes";
import { registerCrmRoutes } from "./crm-routes";
import { registerWdfOrderRoutes } from "./wdf-orders-routes";
import { registerSettingsRoutes } from "./settings-routes";
import { registerTeamRoutes } from "./team-routes";
import { registerTrackingRoutes } from "./tracking-routes";
import { registerFloorLoadRoutes } from "./floor-load-routes";
import { registerPricingIntelRoutes } from "./pricing-intel-routes";
import { registerTrustRoutes } from "./trust-routes";
import { registerGiftCardRoutes } from "./giftcard-routes";
import { registerOpsRoutes } from "./ops-routes";
import { registerInsightsRoutes } from "./insights-routes";
import { registerContentRoutes } from "./content-routes";
import { databaseState } from "./schema-check";
import { registerRouteMapRoutes } from "./route-map-routes";
import { registerRankRoutes, startRankSchedule } from "./rank-routes";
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
registerTrustRoutes(app);
registerGiftCardRoutes(app);
registerOpsRoutes(app);
registerInsightsRoutes(app);
registerContentRoutes(app);
registerRankRoutes(app);
startRankSchedule();
registerBillingRoutes(app);
registerWebsiteRoutes(app);
registerFloorOpsRoutes(app);
registerLogisticsRoutes(app);
registerRouteMapRoutes(app);
registerSquareRoutes(app);
registerEquipmentRoutes(app);
registerCrmRoutes(app);
registerWdfOrderRoutes(app);
registerSettingsRoutes(app);
registerTeamRoutes(app);
registerTrackingRoutes(app);
registerFloorLoadRoutes(app);
registerPricingIntelRoutes(app);
registerMembershipRoutes(app);

// Says once at start-up when the database still needs `npm run db:push`.
void databaseState();

app.get("/api/health", async (_req, res) => {
  res.json({
    ok: true,
    database: await databaseState(),
    service: "washbizpro",
    modules: ["pos", "payments", "wdf", "portal", "website-builder", "floor-ops", "cvrptw-logistics"],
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
    // Link previews and crawlers read the HTML as sent, so a store's own title,
    // description and picture are written into it here.
    app.get("/site/:slugOrId", async (req, res, next) => {
      try {
        const meta = await storefrontMeta(req.params.slugOrId, publicBaseUrl() || `${req.protocol}://${req.get("host")}`);
        if (!meta) return next();
        res.type("html").send(injectMeta(fs.readFileSync(path.join(publicDir, "index.html"), "utf-8"), meta));
      } catch (error) {
        console.error("Storefront meta failed:", error);
        next();
      }
    });
    app.get("*", (_req, res) => {
      res.sendFile(path.join(publicDir, "index.html"));
    });
  }
}

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => {
  console.log(`WashBizPro server listening on port ${port}`);
});
