import sharp, { type Metadata } from "sharp";

/** Enough for a photo of any phone; a poster is a few megapixels. */
export const MAX_POSTER_PIXELS = 50_000_000;
/** A moving picture is unpacked again for every frame, on every screen that shows it, for as long as the page is open. */
export const MAX_MOVING_PIXELS = 2_000_000;
/** Longest side of a picture that is written again to take the metadata out. */
const MAX_CLEAN_SIDE = 2400;

/** A moving PNG has an acTL chunk before the picture data, a moving AVIF says so in its first box, a moving WebP has pages. */
function isMoving(body: Buffer, meta: Metadata): boolean {
  if ((meta.pages ?? 1) > 1) return true;
  if (body.toString("latin1", 4, 8) === "ftyp") {
    return body.toString("latin1", 8, Math.min(body.readUInt32BE(0), 256)).includes("avis");
  }
  if (body.toString("latin1", 1, 4) !== "PNG") return false;
  for (let pos = 8, chunks = 0; pos + 8 <= body.length && chunks < 5000; chunks++) {
    const name = body.toString("latin1", pos + 4, pos + 8);
    if (name === "acTL") return true;
    if (name === "IDAT") return false;
    pos += 12 + body.readUInt32BE(pos);
  }
  return false;
}

/**
 * The picture as it may be stored, or null when a browser should not be asked to show it. A PNG of 100 KB can say it is
 * 30,000 x 30,000 pixels: every guest who opens the invitation then needs 3.6 GB for the poster.
 *
 * Invitations are public and a phone writes the place a photo was taken into the file, so a picture with such data is
 * written again without it. Every other picture stays as it is, byte for byte.
 */
export async function cleanPicture(body: Buffer): Promise<Buffer | null> {
  try {
    const meta = await sharp(body, { limitInputPixels: false }).metadata();
    if (!meta.width || !meta.height) return null;
    const pixels = meta.width * meta.height; // of one frame
    if (isMoving(body, meta)) return pixels <= MAX_MOVING_PIXELS ? body : null;
    if (pixels > MAX_POSTER_PIXELS) return null;
    if (!meta.exif && !meta.xmp) return body;
    return await sharp(body, { limitInputPixels: MAX_POSTER_PIXELS })
      .autoOrient()
      .resize({ width: MAX_CLEAN_SIDE, height: MAX_CLEAN_SIDE, fit: "inside", withoutEnlargement: true })
      .keepIccProfile()
      .toBuffer();
  } catch {
    return null; // not readable as a picture
  }
}
