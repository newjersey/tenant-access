import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getClient } from "./db.js";

const s3 = new S3Client();

// small results are returned
// big results saved in S3 and linked to, and deleted in 7 days
const MAX_INLINE_BYTES = 5 * 1024 * 1024;

export interface QueryEvent {
  sql?: string;
}

const respond = (statusCode: number, body: unknown) => ({
  statusCode,
  body: JSON.stringify(body),
});

export const handler = async (event: QueryEvent = {}) => {
  if (!event.sql) {
    return respond(400, { success: false, error: 'Invoke with {"sql": "SELECT ..."}' });
  }

  const bucket = process.env.BUCKET_NAME;
  if (!bucket) throw new Error("BUCKET_NAME is not set");

  const client = await getClient();

  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '30s'");
    const result = await client.query({ name: "debug-query", text: event.sql });
    console.log(`Query returned ${result.rowCount} row(s)`);

    const rows = JSON.stringify(result.rows);
    if (Buffer.byteLength(rows) <= MAX_INLINE_BYTES) {
      return respond(200, { success: true, count: result.rowCount, rows: result.rows });
    }

    // Too big to return directly
    const key = `query-results/${new Date().toISOString()}.json`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: rows,
        ContentType: "application/json",
      }),
    );
    return respond(200, {
      success: true,
      count: result.rowCount,
      location: `s3://${bucket}/${key}`,
    });
  } catch (error) {
    console.error("Query failed:", error);
    return respond(500, { success: false, error: error instanceof Error && error.message });
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
};
