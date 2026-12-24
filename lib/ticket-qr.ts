import { join } from "node:path";
import { Worker } from "node:worker_threads";
import QRCode from "qrcode";
import sharp from "sharp";

const MAX_PAYLOAD = 2048;

/**
 * A ticket photo is at most 10 MB as a file, but a file that small can still
 * declare enormous dimensions: a blank 16000 x 16000 PNG is under 1 MB and
 * unpacks to 1 GB of pixels. Scanning that sixteen times took 27 seconds and
 * 4.7 GB of memory. Phone photos stay well under this limit; anything larger
 * is simply not scanned (the ticket is still stored, without a redrawn QR).
 */
const MAX_INPUT_PIXELS = 50_000_000;
/** Longest side of the copy that is actually scanned. A QR is readable far below this. */
const SCAN_SIDE = 2400;

type Raw = { data: Buffer; width: number; height: number };

/** Decode the photo once, bounded, into the small RGBA copy every scan pass works from. */
async function loadScanCopy(image: Buffer): Promise<Raw | null> {
  try {
    const { data, info } = await sharp(image, { limitInputPixels: MAX_INPUT_PIXELS })
      // A code on a transparent background is black on white to whoever looks at it.
      .flatten({ background: "#ffffff" })
      .ensureAlpha()
      .resize({ width: SCAN_SIDE, height: SCAN_SIDE, fit: "inside", withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    // Not decodable, or larger than MAX_INPUT_PIXELS.
    return null;
  }
}

/** Longest one photo may be scanned. A readable code is found in the first passes, well within it. */
const SCAN_MS = 20_000;
/** Photos that may wait for their turn; the ones after that are stored without a scan. */
const MAX_WAITING = 10;

/**
 * jsQR runs without a pause, and a photo full of noise keeps it busy for half
 * a minute per pass. On the main thread that is half a minute in which nobody
 * gets a page, so it runs on a thread of its own that can be stopped.
 * `eval`, because a worker file would have to survive the Next bundle; jsqr is
 * read from node_modules, which the image keeps.
 */
const SCANNER = `
const { parentPort, workerData } = require("node:worker_threads");
const loaded = require("node:module").createRequire(workerData.from)("jsqr");
const jsQR = loaded.default ?? loaded;
parentPort.on("message", ({ pixels, width, height }) => {
  let found = null;
  try {
    found = jsQR(new Uint8ClampedArray(pixels), width, height, { inversionAttempts: "attemptBoth" })?.data ?? null;
  } catch {}
  parentPort.postMessage(found);
});`;

type Scanner = { read(pixels: ArrayBuffer, width: number, height: number): Promise<string | null>; stop(): void };

function startScanner(): Scanner {
  const worker = new Worker(SCANNER, {
    eval: true,
    workerData: { from: join(process.cwd(), "package.json") },
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  let settle: { resolve(found: string | null): void; reject(error: Error): void } | null = null;
  let ended: Error | null = null;
  const end = (error: Error) => {
    ended ??= error;
    settle?.reject(ended);
  };
  worker.on("message", (found: string | null) => settle?.resolve(found));
  worker.on("error", (error: Error) => {
    console.error("[ticket qr] scan failed:", error);
    end(error);
  });
  worker.on("exit", () => end(new Error("the QR scan was stopped")));
  return {
    read: (pixels, width, height) =>
      new Promise((resolve, reject) => {
        if (ended) return reject(ended);
        settle = { resolve, reject };
        worker.postMessage({ pixels, width, height }, [pixels]);
      }),
    stop: () => void worker.terminate(),
  };
}

async function tryDecode(scanner: Scanner, copy: Raw, width: number, rotate: number) {
  const image = sharp(copy.data, { raw: { width: copy.width, height: copy.height, channels: 4 } }).rotate(rotate);
  const resized = width > 0 ? image.resize({ width, withoutEnlargement: true }) : image;
  const { data, info } = await resized.raw().toBuffer({ resolveWithObject: true });
  const pixels = new Uint8Array(data).buffer;
  const payload = (await scanner.read(pixels, info.width, info.height))?.trim() ?? "";
  return payload && payload.length <= MAX_PAYLOAD ? payload : null;
}

async function scan(image: Buffer): Promise<string | null> {
  const copy = await loadScanCopy(image);
  if (!copy) return null;
  const scanner = startScanner();
  let late = false;
  const deadline = setTimeout(() => {
    late = true;
    scanner.stop();
  }, SCAN_MS);
  try {
    // Every size first: jsQR finds a turned code by itself, so turning the photo is the last resort.
    for (const rotate of [0, 90, 180, 270]) {
      for (const width of [1200, 0, 800, 1600]) {
        if (late) return null;
        try {
          const payload = await tryDecode(scanner, copy, width, rotate);
          if (payload) return payload;
        } catch {
          // A bad rotation or resize should not abort the rest of the scan.
        }
      }
    }
    return null;
  } finally {
    clearTimeout(deadline);
    scanner.stop();
  }
}

let last: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Read the QR payload from a ticket photo. We store that string and draw a
 *  fresh code from it — never a traced copy of the pixels. One photo at a time. */
export async function decodeQrPayload(image: Buffer): Promise<string | null> {
  if (waiting >= MAX_WAITING) return null;
  waiting++;
  const mine = last.then(() => scan(image)).finally(() => { waiting--; });
  last = mine.catch(() => {});
  return mine;
}

export async function qrSvg(payload: string) {
  return QRCode.toString(payload, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: "#11150c", light: "#ffffff" },
  });
}
