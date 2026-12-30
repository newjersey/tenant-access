-- Migration: add_listing_owner
-- Created: 2026-12-03 11:18:35

-- NULL for listings scraped from the legacy site, which the nightly scrape owns.
-- Set for listings created on this platform, which the scrape must never touch.
ALTER TABLE listings
  ADD COLUMN owner_resident_id UUID REFERENCES property_managers (resident_id);

CREATE INDEX listings_owner_resident_id_idx ON listings (owner_resident_id)
  WHERE owner_resident_id IS NOT NULL;

-- Scraped listings keep the legacy site's uid (under 1.4M as of 2026-12), so listings
-- created here count up from far above it. get-listing accepts at most 9 digits.
CREATE SEQUENCE owned_listing_uid_seq START WITH 100000000 MAXVALUE 999999999;
