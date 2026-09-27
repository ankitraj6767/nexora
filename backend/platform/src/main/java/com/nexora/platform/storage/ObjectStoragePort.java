package com.nexora.platform.storage;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;

/**
 * Object storage, abstracted so the media pipeline works identically against S3, MinIO and the local
 * filesystem.
 *
 * <p>Deliberately narrow: presign, head, copy, delete. Notice what is <b>missing</b> — there is no
 * method that reads or writes bytes through the application. That absence is the design. Bytes go
 * client → storage and storage → CDN, never through an API pod, because a 512 MiB upload proxied
 * through a request thread is a denial-of-service primitive and CDN-scale egress on origin instances
 * is a cost incident ({@code adr/0004}).
 *
 * <p>The local implementation exists so a developer can work on the media pipeline without MinIO
 * running, and so CI does not need a container for tests that only care about key generation.
 */
public interface ObjectStoragePort {

    /**
     * Presigns a single-object upload.
     *
     * <p>Implementations must pin {@code Content-Type} and exact {@code Content-Length}, and must allow
     * exactly one object at the given key. Without those conditions a ticket becomes a general-purpose
     * write capability into the bucket ({@code THREAT_MODEL.md} T-10).
     *
     * @param bucket        target bucket — always the uploads bucket, never the CDN-backed media bucket
     * @param key           server-generated key; the client never chooses it
     * @param contentType   exact declared type
     * @param contentLength exact declared length in bytes
     * @param ttl           validity, capped at 15 minutes by configuration
     */
    PresignedUpload presignUpload(String bucket,
                                  String key,
                                  String contentType,
                                  long contentLength,
                                  Duration ttl);

    /**
     * Presigns a read.
     *
     * <p>The caller must have already passed the privacy gate. This method does no authorization — it
     * mints a capability, and minting one for a viewer who should not have it is the caller's bug.
     *
     * <p>TTLs are short by policy: 5 minutes for private media, 60 for public. A forwarded URL therefore
     * stops working quickly, and revoking access (a block, an unfriend) takes effect on the next refresh
     * because that refresh runs the gate again.
     */
    PresignedRead presignRead(String bucket, String key, Duration ttl);

    /** Metadata without transferring the object. Used to verify a client's declared size and type. */
    Optional<ObjectMetadata> head(String bucket, String key);

    /**
     * Server-side copy, used to promote a validated object from uploads to media.
     *
     * <p>Server-side so the bytes never traverse the worker, which keeps promotion O(1) in worker
     * memory regardless of file size.
     */
    void copy(String sourceBucket, String sourceKey, String targetBucket, String targetKey);

    void delete(String bucket, String key);

    /**
     * Deletes every object under a prefix.
     *
     * <p>Used by the account-deletion saga, which then verifies the prefix is empty by listing it —
     * a delete that reports success without verification is how "we deleted your data" becomes untrue.
     */
    int deletePrefix(String bucket, String prefix);

    /** Lists keys under a prefix. Bounded; used for deletion verification and orphan reaping. */
    java.util.List<String> listPrefix(String bucket, String prefix, int maxKeys);

    boolean exists(String bucket, String key);

    /**
     * Reads an object into memory. <b>Server-side pipeline only.</b>
     *
     * <p>This and {@link #putDerived} are the two methods that do move bytes, and their presence needs
     * justifying against the class comment above. The rule that comment states is that <em>client</em> bytes
     * never traverse an API pod — a user's 512 MiB upload must not occupy a request thread, and feed media
     * must not be served from origin. Neither of those is what happens here:
     *
     * <ul>
     *   <li>The caller is the media processing worker, not a request thread. A slow decode delays one
     *       asset's {@code READY} transition; it does not consume the connection pool.</li>
     *   <li>The size is already known and already bounded, because completion compared the object against a
     *       pinned {@code Content-Length} before this can be reached. There is no path by which an
     *       unbounded object arrives here.</li>
     *   <li>Nothing on a read path calls either method. Viewers get presigned URLs.</li>
     * </ul>
     *
     * <p>Implementations must refuse an object larger than {@code maxBytes} <em>without</em> buffering it, so
     * that a mis-recorded size cannot become an out-of-memory error.
     *
     * @param maxBytes hard ceiling; exceeding it throws rather than truncating, because a truncated image is
     *                 a corrupt image and would be indistinguishable from a genuinely broken upload
     */
    byte[] getBoundedForProcessing(String bucket, String key, long maxBytes);

    /**
     * Streams an object to a local file. <b>Server-side pipeline only.</b>
     *
     * <p>The video counterpart of {@link #getBoundedForProcessing}: a 512 MiB upload cannot be held in heap, and
     * the transcoder reads from a file anyway. Same rules — the caller is a worker, the size was pinned at upload
     * and is re-checked here before any byte moves, and nothing on a read path calls it.
     *
     * @throws IllegalStateException when the object is absent or larger than {@code maxBytes}
     */
    void downloadForProcessing(String bucket, String key, java.nio.file.Path target, long maxBytes);

    /**
     * Writes a derived rendition. <b>Server-side pipeline only.</b>
     *
     * <p>The bytes here were produced by our own encoder from an already-validated original, so their size
     * and type are ours rather than a client's. See {@link #getBoundedForProcessing} for the full argument.
     *
     * <p>Deliberately not called {@code put}: a general-purpose name would invite a controller to use it,
     * which is the failure mode the narrow port was built to prevent.
     */
    void putDerived(String bucket, String key, byte[] bytes, String contentType);

    /**
     * Writes an already-assembled file. <b>Server-side pipeline only.</b>
     *
     * <p>Exists for exactly one caller: the data-export worker, which assembles an archive on disk. The
     * byte-array variant above cannot serve it, and the reason is not tidiness. An export's size is set by how
     * much one person has done, with no upper bound short of a product limit nobody has — so buffering it to
     * upload it would make the memory ceiling of the whole process a function of the most active account, and
     * the failure would surface as an {@code OutOfMemoryError} on an unrelated request thread.
     *
     * <p>Same justification as {@link #getBoundedForProcessing}: the caller is a worker rather than a request
     * thread, the bytes are ours rather than a client's, and no read path calls this. The distinct name is
     * deliberate for the same reason {@code putDerived} is not called {@code put} — a general-purpose name is an
     * invitation for a controller to stream a request body straight into storage.
     */
    void putDerivedFile(String bucket, String key, java.nio.file.Path file, String contentType);

    /** Public CDN URL for an object. Only valid for objects whose content is genuinely public. */
    String publicUrl(String key);

    /**
     * A presigned upload ticket.
     *
     * @param url     the URL to PUT to
     * @param method  always {@code PUT} — a single-object write, never a multipart form POST
     * @param headers headers the client must send exactly, including the pinned content type
     */
    record PresignedUpload(String url, String method, Map<String, String> headers, Instant expiresAt) {
        /** Never logs the URL: it carries a signature and is treated as a credential. */
        @Override
        public String toString() {
            return "PresignedUpload[method=%s, expiresAt=%s]".formatted(method, expiresAt);
        }
    }

    record PresignedRead(String url, Instant expiresAt) {
        @Override
        public String toString() {
            return "PresignedRead[expiresAt=%s]".formatted(expiresAt);
        }
    }

    record ObjectMetadata(String key, long contentLength, String contentType, String etag,
                          Instant lastModified) {
    }
}
