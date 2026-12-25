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
    // so dummy structured SQL_* values are fine here. The exception is
    // register-db.test.ts, which runs only when TEST_DATABASE names an empty
    // database to use (never point it at a live one).
    env: process.env.TEST_DATABASE
      ? {
          SQL_HOST: process.env.SQL_HOST || "127.0.0.1",
          SQL_USER: process.env.SQL_USER || "postgres",
          SQL_PASSWORD: process.env.SQL_PASSWORD || "postgres",
          SQL_DB_NAME: process.env.TEST_DATABASE,
          TZ: "UTC",
          PGOPTIONS: "-c timezone=UTC", // cloud databases run on UTC
        }
      : {
          SQL_HOST: "127.0.0.1",
          SQL_USER: "test",
          SQL_PASSWORD: "test",
          SQL_DB_NAME: "test",
        },
  },
});
