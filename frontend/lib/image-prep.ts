// Turns any image the browser can open into a JPEG Instagram accepts: centred crop to 4:5 to
// 1.91:1, at most 1440 px wide, under 8 MB. Drawing on a canvas also drops the EXIF (GPS).
import { messages } from "@/lib/messages";
import { IMAGE_MAX_BYTES, WIDTH_MIN, cropFor } from "@/lib/schedule";

const m = messages.schedule.prep;

export class ImagePrepError extends Error {}

export async function prepareImage(file: File): Promise<{ blob: Blob; cropped: boolean }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ImagePrepError(m.unreadable(file.name));
  }
  try {
    const crop = cropFor(bitmap.width, bitmap.height);
    if (crop.width < WIDTH_MIN) {
      throw new ImagePrepError(m.tooSmall(file.name));
    }
    const canvas = document.createElement("canvas");
    canvas.width = crop.width;
    canvas.height = crop.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImagePrepError(m.noCanvas);
    ctx.fillStyle = "#fff"; // transparent PNGs get a white background, like on Instagram
    ctx.fillRect(0, 0, crop.width, crop.height);
    ctx.drawImage(bitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.width, crop.height);
    for (const quality of [0.92, 0.85, 0.75, 0.6]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      if (blob && blob.size <= IMAGE_MAX_BYTES) return { blob, cropped: crop.cropped };
    }
    throw new ImagePrepError(m.tooHeavy(file.name));
  } finally {
    bitmap.close();
  }
}
