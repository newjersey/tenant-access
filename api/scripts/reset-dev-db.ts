import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getClient } from "../src/lambda/db.js";
import { buildBatchInsert } from "../src/lambda/update-listings.js";
import { parseListings } from "../src/scraper/parser.js";

const MIGRATIONS_DIR = join(import.meta.dirname, "../migrations");
const FIXTURE = join(import.meta.dirname, "../fixtures/full-listings-2026july24.html");
const BATCH_SIZE = 500;

const client = await getClient();
try {
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");

  const migrations = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of migrations) {
    await client.query(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  console.log(`Applied ${migrations.length} migrations`);

  const listings = parseListings(readFileSync(FIXTURE, "utf-8"), new Date("2026-07-24T00:00:00Z"));
  for (let i = 0; i < listings.length; i += BATCH_SIZE) {
    const { sql, values } = buildBatchInsert(listings.slice(i, i + BATCH_SIZE));
    await client.query(sql, values);
  }
  console.log(`Seeded ${listings.length} scraped listings`);
} finally {
  await client.end();
}
