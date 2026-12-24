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
    // Tests inject fake data layers and never open a real connection,
    // so dummy structured SQL_* values are fine here.
    env: {
      SQL_HOST: "127.0.0.1",
      SQL_USER: "test",
      SQL_PASSWORD: "test",
      SQL_DB_NAME: "test",
    },
  },
});
