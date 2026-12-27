import sharp from "sharp";

/** Enough for a photo of any phone; a poster is a few megapixels. */
export const MAX_POSTER_PIXELS = 50_000_000;

/**
 * Whether a browser can show this picture. A PNG of 100 KB can say it is 30,000 x 30,000 pixels: every guest who opens the
 * invitation then needs 3.6 GB for the poster. Reads the header only, nothing is unpacked.
 */
export async function hasSaneSize(body: Buffer): Promise<boolean> {
  try {
    const { width, height } = await sharp(body, { limitInputPixels: false }).metadata();
    return !!width && !!height && width * height <= MAX_POSTER_PIXELS;
  } catch {
    return false; // not readable as a picture
  }
}
