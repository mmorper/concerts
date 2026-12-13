// Test helper: the Durable Object's SQLite database, played by Node's built-in SQLite.
import { DatabaseSync } from "node:sqlite";
import type { Sql } from "./play-log.js";

export function fakeSql(): Sql & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    exec(query: string, ...bindings: unknown[]) {
      if (!bindings.length && query.trim().replace(/;\s*$/, "").includes(";")) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...(bindings as (string | number | null)[]));
      return { toArray: () => rows.map((r) => ({ ...r })) };
    },
  };
}
