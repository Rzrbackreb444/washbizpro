// WashBizPro server entry — standalone POS (extracted from washbizhub3).
import express from "express";
import path from "path";
import fs from "fs";
import { setupAuth } from "./auth";
import { registerPosRoutes } from "./pos-routes";
import { registerPaymentRoutes } from "./payments";

const app = express();

// Stripe webhook needs the raw body for signature verification — mount it
// before the JSON body parser.
registerPaymentRoutes(app);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));

setupAuth(app);
registerPosRoutes(app);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "washbizpro" });
});

// Production: serve the built client.
const publicDir = path.resolve(import.meta.dirname, "public");
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });
}

const port = Number(process.env.PORT || 5000);
app.listen(port, () => {
  console.log(`WashBizPro server listening on port ${port}`);
});
