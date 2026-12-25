import { NextRequest } from "next/server";
import { db } from "@/lib/db/client";
import { films } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { s3, BUCKET_NAME } from "@/lib/s3";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MAX_POSTER_BYTES } from "@/lib/images";
import { createImageCache, streamBytes } from "@/lib/shared-image";
import { isStorageUrl, storageKey } from "@/lib/storage-url";

const READ_MS = 20_000;

/** Keys are random and never rewritten, so a cached image cannot be outdated. */
const posterImage = createImageCache(async (key) => {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), READ_MS);
  try {
    const { Body, ContentLength, ContentType } = await s3.send(
      new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key }),
      { abortSignal: abort.signal }
    );
    if (!Body) throw new Error("empty storage answer");
    const body = Body as unknown as AsyncIterable<Uint8Array> & { destroy(): void };
    // The deadline has to end the body as well, not only the wait for the headers.
    abort.signal.addEventListener("abort", () => body.destroy());
    const chunks: Uint8Array[] = [];
    let size = 0;
    if ((ContentLength ?? 0) <= MAX_POSTER_BYTES) {
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > MAX_POSTER_BYTES) break;
        chunks.push(chunk);
      }
    }
    if ((ContentLength ?? 0) > MAX_POSTER_BYTES || size > MAX_POSTER_BYTES) {
      body.destroy();
      throw new Error("poster is larger than an upload may be");
    }
    if (abort.signal.aborted) throw new Error("storage took too long");
    return { bytes: Buffer.concat(chunks), contentType: ContentType ?? "image/jpeg" };
  } finally {
    clearTimeout(deadline);
  }
}, 4 * MAX_POSTER_BYTES);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;

  const [film] = await db
    .select({ posterUrl: films.posterUrl })
    .from(films)
    .where(eq(films.inviteToken, token))
    .limit(1);

  if (!film?.posterUrl || !isStorageUrl(film.posterUrl)) {
    return new Response(null, { status: 404 });
  }

  const key = storageKey(film.posterUrl);
  if (!key || !BUCKET_NAME) {
    return new Response(null, { status: 404 });
  }

  try {
    const image = await posterImage(key);
    return new Response(streamBytes(image.bytes), {
      headers: {
        "Content-Type": image.contentType,
        "Content-Length": String(image.bytes.byteLength),
        "Cache-Control": "public, max-age=86400, s-maxage=86400",
      },
    });
  } catch {
    return new Response(null, { status: 500 });
  }
}
