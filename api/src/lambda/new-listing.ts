export interface NewListing {
  name: string;
  address: string;
  city: string;
  zipCode: string;
  rent: number;
  bedrooms: number;
  bathrooms: number;
  description: string | null;
}

const MAX_SHORT_TEXT = 200;
const MAX_DESCRIPTION = 5000;
const ZIP_PATTERN = /^\d{5}$/;

const text = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
};

const wholeNumber = (value: unknown, min: number, max: number): number | undefined =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max
    ? (value as number)
    : undefined;

const bathroomCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value * 2) && value >= 0.5 && value <= 10
    ? value
    : undefined;

const optionalText = (value: unknown, maxLength: number): string | null | undefined =>
  value === undefined || value === null || value === "" ? null : text(value, maxLength);

// Returns undefined for anything that isn't a complete, valid listing
export function parseNewListing(body: string | null): NewListing | undefined {
  let input: unknown;
  try {
    input = JSON.parse(body ?? "");
  } catch {
    return undefined;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;

  const fields = input as Record<string, unknown>;
  const zipCode = text(fields.zipCode, 5);
  const listing = {
    name: text(fields.name, MAX_SHORT_TEXT),
    address: text(fields.address, MAX_SHORT_TEXT),
    city: text(fields.city, MAX_SHORT_TEXT),
    zipCode: zipCode && ZIP_PATTERN.test(zipCode) ? zipCode : undefined,
    rent: wholeNumber(fields.rent, 1, 999_999),
    bedrooms: wholeNumber(fields.bedrooms, 0, 10),
    bathrooms: bathroomCount(fields.bathrooms),
    description: optionalText(fields.description, MAX_DESCRIPTION),
  };

  return Object.values(listing).some((value) => value === undefined)
    ? undefined
    : (listing as NewListing);
}

// true to publish, false to unpublish, undefined for anything else
export function parsePublished(body: string | null): boolean | undefined {
  let input: unknown;
  try {
    input = JSON.parse(body ?? "");
  } catch {
    return undefined;
  }
  const status = (input as { status?: unknown } | null)?.status;
  if (status === "published") return true;
  if (status === "draft") return false;
  return undefined;
}
