export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const JPEG_QUALITY = 0.9;
export const MAX_EDGES = [4096, 3200, 2400, 1600];

export function fitWithin(width: number, height: number, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export async function firstThatFits(encode: (maxEdge: number) => Promise<Blob>): Promise<Blob> {
  let blob: Blob | undefined;
  for (const maxEdge of MAX_EDGES) {
    blob = await encode(maxEdge);
    if (blob.size <= MAX_UPLOAD_BYTES) break;
  }
  return blob as Blob;
}

function encodeJpeg(bitmap: ImageBitmap, maxEdge: number): Promise<Blob> {
  const { width, height } = fitWithin(bitmap.width, bitmap.height, maxEdge);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");

  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);

  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Photo couldn't be encoded"))),
      "image/jpeg",
      JPEG_QUALITY,
    ),
  );
}

export async function resizePhoto(file: Blob): Promise<Blob> {
  if (file.size <= MAX_UPLOAD_BYTES) return file;

  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return await firstThatFits((maxEdge) => encodeJpeg(bitmap, maxEdge));
  } finally {
    bitmap.close();
  }
}
