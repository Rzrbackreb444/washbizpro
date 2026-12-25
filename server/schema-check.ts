/**
 * After new code is pulled, the database needs `npm run db:push`. Without it, screens fail to load with
 * no clue why, so this compares the tables the code expects with the ones that exist.
 */
import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@shared/schema";
import { db } from "./db";

export type DatabaseState = "current" | "needs-update" | "unreachable";
type Column = { table_name: string; column_name: string };

export function missingColumns(existing: Column[], tables: unknown[] = Object.values(schema)): string[] {
  const have = new Set(existing.map((c) => `${c.table_name}.${c.column_name}`));
  const names = new Set(existing.map((c) => c.table_name));
  const missing: string[] = [];
  for (const table of tables) {
    if (!is(table, PgTable)) continue;
    const config = getTableConfig(table);
    if (config.schema) continue;
    if (!names.has(config.name)) missing.push(config.name);
    else for (const column of config.columns) if (!have.has(`${config.name}.${column.name}`)) missing.push(`${config.name}.${column.name}`);
  }
  return [...new Set(missing)];
}

const readColumns = async (): Promise<Column[]> =>
  ((await db.execute(sql`select table_name, column_name from information_schema.columns where table_schema = current_schema()`)) as any).rows;

let last: { at: number; state: DatabaseState } | null = null;

export async function databaseState(read: () => Promise<Column[]> = readColumns, now = Date.now()): Promise<DatabaseState> {
  // A good answer is kept; a bad one is asked again soon, so the warning clears once it is fixed.
  if (last && now - last.at < (last.state === "current" ? 10 * 60_000 : 15_000)) return last.state;
  let state: DatabaseState;
  try {
    const missing = missingColumns(await read());
    state = missing.length ? "needs-update" : "current";
    if (missing.length) console.warn(`DATABASE IS BEHIND THE CODE. Run "npm run db:push". Missing: ${missing.slice(0, 40).join(", ")}${missing.length > 40 ? ` and ${missing.length - 40} more` : ""}`);
  } catch (error) {
    state = "unreachable";
    console.warn("Could not reach the database:", (error as Error).message);
  }
  last = { at: now, state };
  return state;
}

export const forgetDatabaseState = () => {
  last = null;
};
