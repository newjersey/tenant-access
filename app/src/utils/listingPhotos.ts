import type { Listing } from "@/clients/listings";

type PhotoFields = Pick<Listing, "photoKeys" | "imageUrl">;

export function photoUrl(key: string): string {
  return `${import.meta.env.VITE_API_BASE_URL}/${key}`;
}

// fallback to legacy -- remove after full migration
export function listingImageUrls({ photoKeys, imageUrl }: PhotoFields): string[] {
  if (photoKeys?.length) return photoKeys.map(photoUrl);
  return imageUrl ? [imageUrl] : [];
}

export function listingImageUrl(listing: PhotoFields): string | null {
  return listingImageUrls(listing)[0] ?? null;
}
