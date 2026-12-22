-- Migration: add_listing_dashboard_details
-- Created: 2026-12-21 21:24:47

-- Details managers set on listings created on this platform. All NULL for listings
-- scraped from the legacy site, which never get them.

-- Set when a listing is published, and pushed back by each edit of a published listing.
-- NULL for drafts. Search hides listings once this has passed; NULL never expires.
ALTER TABLE listings ADD COLUMN listing_expires_at TIMESTAMPTZ;

-- Number of units, for a property with several
ALTER TABLE listings
  ADD COLUMN units INTEGER CHECK (units BETWEEN 1 AND 50);

-- Square feet of one unit
ALTER TABLE listings
  ADD COLUMN square_feet INTEGER CHECK (square_feet BETWEEN 1 AND 5000);

-- How the rent is set. Separate from the free-text rent_type the scrape fills in.
ALTER TABLE listings
  ADD COLUMN pricing_type TEXT
  CHECK (pricing_type IN ('fixed_price', 'income_based', 'median_income_based'));

-- How tenants are chosen. Separate from is_waitlist_open, which the scrape fills in.
ALTER TABLE listings
  ADD COLUMN selection_method TEXT
  CHECK (selection_method IN ('first_come_first_served', 'waitlist', 'lottery'));
