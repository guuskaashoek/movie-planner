import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { shortCache } from "@/lib/batch";
import { isStorageUrl, storageKey } from "@/lib/storage-url";

export const s3 = new S3Client({
    region: process.env.WASABI_REGION ?? "eu-central-1",
    endpoint:
        process.env.WASABI_ENDPOINT ?? "https://s3.eu-central-1.wasabisys.com",
    credentials: {
        accessKeyId: process.env.WASABI_ACCESS_KEY ?? "",
        secretAccessKey: process.env.WASABI_SECRET_KEY ?? "",
    },
    // Without these a bucket that accepts a connection and never answers kept an upload waiting for good.
    // socketTimeout is silence, not the length of a transfer.
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 5_000, socketTimeout: 15_000 },
});

export const BUCKET_NAME = process.env.WASABI_BUCKET_NAME ?? "";

// Signing costs about as much as a query, and a board signs every poster. A link that is a few minutes old
// still works for nearly its whole lifetime, and an unchanged link lets the browser reuse the image it has.
const signedUrls = shortCache<string>(10 * 60_000, 5000);

export async function signPosterUrl(url: string | null, expiresIn: number = 3600): Promise<string | null> {
    if (!url) return null;

    // Check if it's a Wasabi URL
    if (!isStorageUrl(url)) {
        return url; // Return as is for external images or placeholders
    }

    try {
        // Extract key from URL
        // Format: https://s3.eu-central-1.wasabisys.com/bucket-name/KEY
        // OR: https://bucket-name.s3.eu-central-1.wasabisys.com/KEY

        // Simple heuristic: take everything after the last slash
        const key = storageKey(url);

        if (!key) return url;

        // Verify bucket name is in env
        if (!BUCKET_NAME) {
            console.warn("WASABI_BUCKET_NAME not set");
            return url;
        }

        const cacheKey = `${expiresIn} ${key}`;
        const known = signedUrls.get(cacheKey);
        if (known) return known;

        const command = new GetObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
        });

        // Generate signed URL
        const signedUrl = await getSignedUrl(s3, command, { expiresIn });
        signedUrls.set(cacheKey, signedUrl);
        return signedUrl;
    } catch (error) {
        console.error("Error signing URL:", error);
        return url; // Fallback to original URL
    }
}
