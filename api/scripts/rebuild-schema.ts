import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";

const MIGRATIONS_DIR = join(import.meta.dirname, "../migrations");

export async function rebuildSchema(client: Client): Promise<number> {
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");

  const migrations = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of migrations) {
    await client.query(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  return migrations.length;
}
