import { authUrl } from "@/clients/auth";
import { resizePhoto } from "@/utils/resizePhoto";

export const MAX_PHOTOS_PER_LISTING = 20;
export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export type PhotoRejection = "tooLarge" | "wrongType" | "tooMany";

export class PhotoRejectedError extends Error {
  reason: PhotoRejection;

  constructor(reason: PhotoRejection) {
    super(`Photo rejected: ${reason}`);
    this.reason = reason;
  }
}

const REJECTIONS: Record<number, PhotoRejection> = {
  409: "tooMany",
  413: "tooLarge",
  415: "wrongType",
};

const photosUrl = (uid: number) => authUrl(`/manager/listings/${uid}/photos`);

async function readPhotoKeys(response: Response): Promise<string[] | null> {
  if (response.status === 401) return null;
  const rejection = REJECTIONS[response.status];
  if (rejection) throw new PhotoRejectedError(rejection);
  if (!response.ok) {
    throw new Error(`Photo request failed with status ${response.status}`);
  }

  const body: { photoKeys: string[] } = await response.json();
  return body.photoKeys;
}

// Both resolve null when signed out, and otherwise the listing's photo keys after the change
export async function uploadPhoto(uid: number, file: File): Promise<string[] | null> {
  const photo = await resizePhoto(file).catch(() => {
    throw new PhotoRejectedError("wrongType");
  });
  const response = await fetch(photosUrl(uid), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": photo.type },
    body: photo,
  });
  return readPhotoKeys(response);
}

export async function deletePhoto(uid: number, key: string): Promise<string[] | null> {
  const file = key.slice(key.lastIndexOf("/") + 1);
  const response = await fetch(`${photosUrl(uid)}/${encodeURIComponent(file)}`, {
    method: "DELETE",
    credentials: "include",
  });
  return readPhotoKeys(response);
}
