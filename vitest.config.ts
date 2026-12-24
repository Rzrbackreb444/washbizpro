import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "server/**/*.test.ts"],
    // Server modules require DATABASE_URL at import time. Tests inject fake
    // data layers and never open a connection, so a dummy URL is fine here.
    env: { DATABASE_URL: "postgres://u:p@127.0.0.1:5999/test" },
  },
});
