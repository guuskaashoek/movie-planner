import { test } from "node:test";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import QRCode from "qrcode";
import sharp from "sharp";
import { decodeQrPayload, qrSvg } from "../lib/ticket-qr.ts";

test("a generated ticket QR round-trips to the same payload", async () => {
  const payload = "https://tickets.pathe.nl/preview/seat-12";
  const png = await QRCode.toBuffer(payload, { type: "png", margin: 2, width: 320, errorCorrectionLevel: "M" });
  assert.equal(await decodeQrPayload(png), payload);
  const svg = await qrSvg(payload);
  assert.match(svg, /<svg /);
  assert.match(svg, /<path /);
});

test("a QR inside a large phone photo is still found", async () => {
  const payload = "PATHE-4821-7730-SEAT-8-12";
  const qr = await QRCode.toBuffer(payload, { type: "png", margin: 2, width: 900, errorCorrectionLevel: "M" });
  const photo = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#d8d2c4" } })
    .composite([{ input: qr, left: 1500, top: 1000 }])
    .jpeg({ quality: 85 })
    .toBuffer();
  assert.equal(await decodeQrPayload(photo), payload);
  const sideways = await sharp(photo).rotate(90).jpeg({ quality: 85 }).toBuffer();
  assert.equal(await decodeQrPayload(sideways), payload);
});

test("an image with enormous dimensions is not scanned", async () => {
  // Under 1 MB as a file, 1 GB once unpacked.
  const bomb = await sharp({ create: { width: 16000, height: 16000, channels: 3, background: "#fff" } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  assert.ok(bomb.length < 2 * 1024 * 1024);
  const started = Date.now();
  assert.equal(await decodeQrPayload(bomb), null);
  assert.ok(Date.now() - started < 5000, "refused from the header, not after unpacking");
});

test("bytes that are not an image give no payload", async () => {
  assert.equal(await decodeQrPayload(Buffer.from("not an image at all")), null);
});

test("a photo full of noise does not hold up the rest of the app", { timeout: 60_000 }, async () => {
  const side = 2400;
  const noise = await sharp(randomBytes(side * side * 3), { raw: { width: side, height: side, channels: 3 } })
    .jpeg({ quality: 60 })
    .toBuffer();
  let longest = 0;
  let before = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - before);
    before = now;
  }, 10);
  const started = performance.now();
  assert.equal(await decodeQrPayload(noise), null);
  clearInterval(tick);
  assert.ok(performance.now() - started < 30_000, "the scan is stopped");
  assert.ok(longest < 1500, `the app stood still for ${Math.round(longest)} ms`);
});

test("a QR on a transparent background is found", async () => {
  const payload = "PATHE-TRANSPARENT-1";
  const png = await QRCode.toBuffer(payload, { type: "png", margin: 2, width: 400, color: { dark: "#000000ff", light: "#00000000" } });
  assert.equal(await decodeQrPayload(png), payload);
});
