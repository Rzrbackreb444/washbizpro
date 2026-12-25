import { describe, expect, it, vi } from "vitest";
import { pgTable, text, varchar } from "drizzle-orm/pg-core";
import { databaseState, forgetDatabaseState, missingColumns } from "../server/schema-check";

const things = pgTable("things", { id: varchar("id"), name: text("name") });
const row = (table_name: string, column_name: string) => ({ table_name, column_name });

describe("database check", () => {
  it("names a missing table or column", () => {
    expect(missingColumns([], [things])).toEqual(["things"]);
    expect(missingColumns([row("things", "id")], [things])).toEqual(["things.name"]);
    expect(missingColumns([row("things", "id"), row("things", "name")], [things, "not a table"])).toEqual([]);
  });

  it("reports a database that is behind, and one it cannot reach", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    forgetDatabaseState();
    expect(await databaseState(async () => [], 0)).toBe("needs-update");
    forgetDatabaseState();
    expect(await databaseState(async () => Promise.reject(new Error("down")), 0)).toBe("unreachable");
    quiet.mockRestore();
    forgetDatabaseState();
  });
});
