import type { LegacyDetails } from "../scraper/detail-parser.js";
import type { Listing } from "../scraper/parser.js";

export const PRICING_TYPES = ["fixed_price", "income_based", "median_income_based"] as const;
export type PricingType = (typeof PRICING_TYPES)[number];

export const SELECTION_METHODS = ["first_come_first_served", "waitlist", "lottery"] as const;
export type SelectionMethod = (typeof SELECTION_METHODS)[number];

export const LISTING_SELECT_COLUMNS = `uid,
  last_updated       AS "lastUpdated",
  name,
  address,
  city,
  state,
  zip_code           AS "zipCode",
  rent,
  rent_max           AS "rentMax",
  bedrooms,
  bathrooms,
  unit_type          AS "unitType",
  image_id           AS "imageId",
  image_url          AS "imageUrl",
  phone_number       AS "phoneNumber",
  website,
  description,
  is_waitlist_open   AS "isWaitlistOpen",
  amenities,
  contact_name       AS "contactName",
  contact_organization AS "contactOrganization",
  full_listing_url   AS "fullListingUrl",
  rent_type          AS "rentType",
  deposit_range      AS "depositRange",
  photo_keys         AS "photoKeys",
  legacy_details     AS "legacyDetails",
  listing_expires_at AS "expiresAt",
  units,
  square_feet        AS "squareFeet",
  pricing_type       AS "pricingType",
  selection_method   AS "selectionMethod"`;

export interface ListingRow extends Listing {
  photoKeys: string[];
  legacyDetails: LegacyDetails | null;
  // Only set on listings created on this platform
  expiresAt: string | null;
  units: number | null;
  squareFeet: number | null;
  pricingType: PricingType | null;
  selectionMethod: SelectionMethod | null;
}
