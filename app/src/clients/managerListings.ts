import { authUrl } from "@/clients/auth";
import type { Listing } from "@/clients/listings";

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

// Served from the same host as /auth/*, since that's where the session cookie lives
const MANAGER_LISTINGS_URL = () => authUrl("/manager/listings");

// Resolves null when signed out, so the caller can send the browser to sign in
export async function getMyListings(signal?: AbortSignal): Promise<Listing[] | null> {
  const response = await fetch(MANAGER_LISTINGS_URL(), { credentials: "include", signal });
  if (response.status === 401) return null;
  if (!response.ok) {
    throw new Error(`Listings request failed with status ${response.status}`);
  }

  const body: { listings: Listing[] } = await response.json();
  return body.listings;
}

export async function createListing(listing: NewListing): Promise<Listing | null> {
  const response = await fetch(MANAGER_LISTINGS_URL(), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(listing),
  });
  if (response.status === 401) return null;
  if (!response.ok) {
    throw new Error(`Create listing failed with status ${response.status}`);
  }

  const body: { listing: Listing } = await response.json();
  return body.listing;
}
