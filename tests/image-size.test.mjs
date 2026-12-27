import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { hasSaneSize } from "../lib/image-size.ts";

const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: "#d8d2c4" }, limitInputPixels: false });

test("accepts a poster in every format", async () => {
  for (const format of ["jpeg", "png", "webp", "avif"]) assert.equal(await hasSaneSize(await picture(600, 900).toFormat(format).toBuffer()), true, format);
});

test("accepts a 48 megapixel phone photo", async () => {
  assert.equal(await hasSaneSize(await picture(8064, 6048).jpeg().toBuffer()), true);
});

test("refuses a small file with a huge picture in it", async () => {
  const bomb = await picture(16000, 16000).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(bomb.length < 2_000_000);
  assert.equal(await hasSaneSize(bomb), false);
});

test("refuses what is not a picture", async () => {
  assert.equal(await hasSaneSize(Buffer.from("not a picture at all")), false);
});
