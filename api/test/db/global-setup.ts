import { Client } from "pg";
import { rebuildSchema } from "../../scripts/rebuild-schema.js";
import { TEST_DB } from "./support.js";

export async function setup() {
  const client = new Client(TEST_DB);
  await client.connect();
  try {
    await rebuildSchema(client);
  } finally {
    await client.end();
  }
}
