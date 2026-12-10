import { authUrl } from "@/clients/auth";
import type { Listing } from "@/clients/listings";

export interface NewListing {
  name: string;
  address: string;
  city: string;
  zipCode: string;
  rent: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  description: string | null;
}

export type ListingStatus = "draft" | "published";

export interface ManagedListing extends Listing {
  status: ListingStatus;
  missingFields: string[];
}

// Served from the same host as /auth/*, since that's where the session cookie lives
const MANAGER_LISTINGS_URL = () => authUrl("/manager/listings");
const managerListingUrl = (uid: number) => authUrl(`/manager/listings/${uid}`);

const JSON_HEADERS = { "Content-Type": "application/json" };

// Resolves null when signed out, so the caller can send the browser to sign in
export async function getMyListings(signal?: AbortSignal): Promise<ManagedListing[] | null> {
  const response = await fetch(MANAGER_LISTINGS_URL(), { credentials: "include", signal });
  if (response.status === 401) return null;
  if (!response.ok) {
    throw new Error(`Listings request failed with status ${response.status}`);
  }

  const body: { listings: ManagedListing[] } = await response.json();
  return body.listings;
}

export class ListingNotFoundError extends Error {
  constructor() {
    super("Listing not found among the manager's own");
  }
}

export async function getMyListing(
  uid: number,
  signal?: AbortSignal,
): Promise<ManagedListing | null> {
  const response = await fetch(managerListingUrl(uid), { credentials: "include", signal });
  if (response.status === 401) return null;
  if (response.status === 404) throw new ListingNotFoundError();
  if (!response.ok) {
    throw new Error(`Listing request failed with status ${response.status}`);
  }

  const body: { listing: ManagedListing } = await response.json();
  return body.listing;
}

export class TooManyDraftsError extends Error {
  constructor() {
    super("Manager already has the most unpublished listings allowed");
  }
}

export async function createListing(listing: NewListing): Promise<ManagedListing | null> {
  const response = await fetch(MANAGER_LISTINGS_URL(), {
    method: "POST",
    credentials: "include",
    headers: JSON_HEADERS,
    body: JSON.stringify(listing),
  });
  if (response.status === 409) throw new TooManyDraftsError();
  if (response.status === 401) return null;
  if (!response.ok) {
    throw new Error(`Create listing failed with status ${response.status}`);
  }

  const body: { listing: ManagedListing } = await response.json();
  return body.listing;
}

export async function setListingStatus(
  uid: number,
  status: ListingStatus,
): Promise<ManagedListing | null> {
  const response = await fetch(managerListingUrl(uid), {
    method: "PATCH",
    credentials: "include",
    headers: JSON_HEADERS,
    body: JSON.stringify({ status }),
  });
  if (response.status === 401) return null;
  if (response.status === 409 && status === "draft") throw new TooManyDraftsError();
  if (!response.ok) {
    throw new Error(`Update listing failed with status ${response.status}`);
  }

  const body: { listing: ManagedListing } = await response.json();
  return body.listing;
}

export class IncompleteListingError extends Error {
  missingFields: string[];

  constructor(missingFields: string[]) {
    super("Published listing must stay complete");
    this.missingFields = missingFields;
  }
}

export async function updateListing(
  uid: number,
  listing: NewListing,
): Promise<ManagedListing | null> {
  const response = await fetch(managerListingUrl(uid), {
    method: "PUT",
    credentials: "include",
    headers: JSON_HEADERS,
    body: JSON.stringify(listing),
  });
  if (response.status === 401) return null;
  if (response.status === 409) {
    const body: { missingFields: string[] } = await response.json();
    throw new IncompleteListingError(body.missingFields);
  }
  if (!response.ok) {
    throw new Error(`Update listing failed with status ${response.status}`);
  }

  const body: { listing: ManagedListing } = await response.json();
  return body.listing;
}

export async function deleteListing(uid: number): Promise<boolean> {
  const response = await fetch(managerListingUrl(uid), {
    method: "DELETE",
    credentials: "include",
  });
  if (response.status === 401) return false; // signed out
  if (!response.ok) {
    throw new Error(`Delete listing failed with status ${response.status}`);
  }
  return true;
}
