-- Migration: create_property_managers
-- Created: 2026-11-30 11:44:20

-- One row per ProfileNJ resident who has signed in to Listing Management.
-- email and phone_number mirror ProfileNJ and are overwritten on every sign-in;
-- ProfileNJ is the source of truth, so nothing in the app edits them.
CREATE TABLE property_managers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- ProfileNJ's stable key for a resident across all apps (docs say use this, not `sub`).
  -- Kept off URLs and API responses, which use id, so it can't link residents across apps.
  resident_id UUID NOT NULL UNIQUE,

  email TEXT NOT NULL,
  phone_number TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_signed_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Server-side sessions. The browser cookie holds only a random token; this holds its
-- SHA-256 hash, so reading this table doesn't give anyone a working session.
CREATE TABLE property_manager_sessions (
  token_hash BYTEA PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  property_manager_id UUID NOT NULL REFERENCES property_managers (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Never later than the ID token's exp, per ProfileNJ
  expires_at TIMESTAMPTZ NOT NULL
);
