import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getClient } from "../src/lambda/db.js";
import { buildBatchInsert } from "../src/lambda/update-listings.js";
import { parseListings } from "../src/scraper/parser.js";
import { rebuildSchema } from "./rebuild-schema.js";

const FIXTURE = join(import.meta.dirname, "../fixtures/full-listings-2026july24.html");
const BATCH_SIZE = 500;

const client = await getClient();
try {
  console.log(`Applied ${await rebuildSchema(client)} migrations`);

  const listings = parseListings(readFileSync(FIXTURE, "utf-8"), new Date("2026-07-24T00:00:00Z"));
  for (let i = 0; i < listings.length; i += BATCH_SIZE) {
    const { sql, values } = buildBatchInsert(listings.slice(i, i + BATCH_SIZE));
    await client.query(sql, values);
  }
  console.log(`Seeded ${listings.length} scraped listings`);
} finally {
  await client.end();
}
