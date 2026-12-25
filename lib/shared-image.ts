/**
 * Images handed to anonymous visitors, read from storage once and shared.
 *
 * Passing the storage response straight on ties a storage connection to the
 * visitor's reading speed: 50 paused downloads used up every connection of the
 * S3 client, and then nobody's invite image or upload got through. Here the
 * image is read completely first (bounded in size and time), visitors asking
 * for the same one share that read, and slow readers share the same bytes.
 *
 * Pure (no @/ imports) so tests can load it directly.
 */
export type SharedImage = { bytes: Uint8Array; contentType: string };

export function createImageCache(load: (key: string) => Promise<SharedImage>, maxBytes: number) {
  const kept = new Map<string, SharedImage>();
  const loading = new Map<string, Promise<SharedImage>>();
  let total = 0;

  return function get(key: string): Promise<SharedImage> {
    const hit = kept.get(key);
    if (hit) {
      // Most recently used goes last; the first one is dropped first.
      kept.delete(key);
      kept.set(key, hit);
      return Promise.resolve(hit);
    }
    const busy = loading.get(key);
    if (busy) return busy;

    const mine = load(key)
      .then((image) => {
        if (image.bytes.byteLength <= maxBytes) {
          kept.set(key, image);
          total += image.bytes.byteLength;
          for (const [oldest, old] of kept) {
            if (total <= maxBytes) break;
            kept.delete(oldest);
            total -= old.bytes.byteLength;
          }
        }
        return image;
      })
      .finally(() => loading.delete(key));
    loading.set(key, mine);
    return mine;
  };
}

const CHUNK = 64 * 1024;

/** The bytes as a response body, without a copy per visitor. */
export function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset < bytes.byteLength) {
        controller.enqueue(bytes.subarray(offset, offset + CHUNK));
        offset += CHUNK;
      }
      if (offset >= bytes.byteLength) controller.close();
    },
  });
}
