// Prepares a face photo as the first frame of a video message: fixed to one of
// three shapes the video model handles well, cropped around where faces usually
// are (a little above center), and re-encoded as a JPEG.

export interface FacePhoto {
  image: Blob;
  width: number;
  height: number;
}

export class PhotoError extends Error {}

const SHAPES = {
  portrait: { width: 576, height: 1024 },
  landscape: { width: 1024, height: 576 },
  square: { width: 768, height: 768 },
};

export async function prepareFace(file: Blob): Promise<FacePhoto> {
  if (!file.type.startsWith("image/")) throw new PhotoError("That isn't a photo. Try a JPG or PNG.");
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoError("Couldn't open that photo. Try a JPG or PNG.");
  }
  if (Math.min(bmp.width, bmp.height) < 256) throw new PhotoError("That photo is too small. Use one at least 512 pixels wide.");

  const ratio = bmp.width / bmp.height;
  const shape = ratio < 0.85 ? SHAPES.portrait : ratio > 1.2 ? SHAPES.landscape : SHAPES.square;
  const target = shape.width / shape.height;

  // Cover-crop to the target shape; bias the vertical crop upward, toward the face.
  let sw = bmp.width;
  let sh = bmp.height;
  if (ratio > target) sw = sh * target;
  else sh = sw / target;
  const sx = (bmp.width - sw) / 2;
  const sy = Math.max(0, Math.min(bmp.height - sh, (bmp.height - sh) * 0.35));

  const canvas = document.createElement("canvas");
  canvas.width = shape.width;
  canvas.height = shape.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoError("Couldn't prepare that photo.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, shape.width, shape.height);
  bmp.close();

  const image = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
  if (!image) throw new PhotoError("Couldn't prepare that photo.");
  return { image, width: shape.width, height: shape.height };
}
