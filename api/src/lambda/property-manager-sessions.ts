import { getPool } from "./db.js";
import { hashSessionToken, newSessionToken } from "./session-token.js";

// From an ID token the auth Lambda has already validated and verified
export interface ResidentClaims {
  residentId: string;
  email: string;
  phoneNumber: string | null;
}

export interface PropertyManagerSession {
  propertyManagerId: string;
  email: string;
  expiresAt: Date;
}

// One statement, so the account and its session are created together or not at all.
// The first sign-in creates the account; later ones refresh the ProfileNJ mirror.
const START_SQL = `
  WITH manager AS (
    INSERT INTO property_managers (resident_id, email, phone_number)
    VALUES ($1, $2, $3)
    ON CONFLICT (resident_id) DO UPDATE SET
      email = EXCLUDED.email,
      phone_number = EXCLUDED.phone_number,
      last_signed_in_at = NOW()
    RETURNING id
  )
  INSERT INTO property_manager_sessions (token_hash, property_manager_id, expires_at)
  SELECT $4, id, $5 FROM manager
`;

const FIND_SQL = `
  SELECT pm.id AS "propertyManagerId", pm.email, s.expires_at AS "expiresAt"
  FROM property_manager_sessions s
  JOIN property_managers pm ON pm.id = s.property_manager_id
  WHERE s.token_hash = $1 AND s.expires_at > NOW()
`;

// Returns the token for the cookie. Only its hash is stored.
export async function startSession(claims: ResidentClaims, expiresAt: Date): Promise<string> {
  const pool = await getPool();
  const token = newSessionToken();
  await pool.query(START_SQL, [
    claims.residentId,
    claims.email,
    claims.phoneNumber,
    hashSessionToken(token),
    expiresAt,
  ]);

  await pool.query("DELETE FROM property_manager_sessions WHERE expires_at <= NOW()"); // affects all expired
  return token;
}

export async function findSession(token: string): Promise<PropertyManagerSession | undefined> {
  const pool = await getPool();
  const { rows } = await pool.query<PropertyManagerSession>(FIND_SQL, [hashSessionToken(token)]);
  return rows[0];
}

export async function endSession(token: string): Promise<void> {
  const pool = await getPool();
  await pool.query("DELETE FROM property_manager_sessions WHERE token_hash = $1", [
    hashSessionToken(token),
  ]);
}
