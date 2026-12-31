import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { crc32 } from "node:zlib";
import { cleanPicture } from "../lib/image-size.ts";

const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: "#d8d2c4" }, limitInputPixels: false });

test("accepts a poster in every format", async () => {
  for (const format of ["jpeg", "png", "webp", "avif"]) {
    const poster = await picture(600, 900).toFormat(format).toBuffer();
    assert.equal(await cleanPicture(poster), poster, format);
  }
});

test("accepts a 48 megapixel phone photo", async () => {
  const photo = await picture(8064, 6048).jpeg().toBuffer();
  assert.equal(await cleanPicture(photo), photo);
});

test("refuses a small file with a huge picture in it", async () => {
  const bomb = await picture(16000, 16000).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(bomb.length < 2_000_000);
  assert.equal(await cleanPicture(bomb), null);
});

test("refuses what is not a picture", async () => {
  assert.equal(await cleanPicture(Buffer.from("not a picture at all")), null);
});

const PLACE = { IFD0: { Make: "Phone" }, IFD3: { GPSLatitude: "52/1 22/1 0/1", GPSLatitudeRef: "N" } };

test("takes the place out of a photo, in every format, and keeps it upright", async () => {
  for (const format of ["jpeg", "png", "webp", "avif"]) {
    const photo = await picture(3000, 1000).withExif(PLACE).withMetadata({ orientation: 6 }).toFormat(format).toBuffer();
    assert.ok((await sharp(photo).metadata()).exif, format);
    const clean = await cleanPicture(photo);
    const meta = await sharp(clean).metadata();
    assert.equal(meta.exif, undefined, format);
    assert.equal(meta.format, (await sharp(photo).metadata()).format);
    assert.equal(Math.max(meta.width, meta.height), 2400, format);
    if (format === "jpeg") assert.deepEqual([meta.width, meta.height], [800, 2400]);
  }
});

const moving = async (width, height) => {
  const frames = await Promise.all(["#d8d2c4", "#202020"].map((background) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()));
  return sharp(frames, { join: { animated: true } }).webp({ effort: 0 }).toBuffer();
};

test("a small moving picture is fine, a large one is refused", async () => {
  const small = await moving(400, 600);
  assert.equal((await sharp(small).metadata()).pages, 2);
  assert.equal(await cleanPicture(small), small);
  assert.equal(await cleanPicture(await moving(3000, 3000)), null);
});

test("a moving PNG counts as moving", async () => {
  const still = await picture(3000, 3000).png().toBuffer();
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8, 0);
  chunk.write("acTL", 4, "latin1");
  chunk.writeUInt32BE(3, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 16)), 16);
  assert.equal(await cleanPicture(still), still);
  assert.equal(await cleanPicture(Buffer.concat([still.subarray(0, 33), chunk, still.subarray(33)])), null);
});
