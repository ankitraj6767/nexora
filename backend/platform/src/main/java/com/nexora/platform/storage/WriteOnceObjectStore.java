package com.nexora.platform.storage;

import java.util.Optional;

/**
 * A write-once object store: an object, once created at a key, is never replaced through this port.
 *
 * <h2>Why a sibling of {@link ObjectStoragePort} rather than more methods on it</h2>
 * {@link ObjectStoragePort} is bound to the media credentials and the media buckets, and its writes overwrite. The
 * audit archive needs the opposite on both counts:
 *
 * <ul>
 *   <li><b>Separate everything.</b> A separate bucket, in a separate AWS account, reached with separate
 *       credentials and possibly a separate endpoint — so nothing that can touch media can touch the archive, and
 *       compromising the application's media role does not reach the evidence of what was done with it.</li>
 *   <li><b>Create-only.</b> {@link #putIfAbsent} is a conditional create ({@code If-None-Match: *} on S3). A
 *       second write to an existing key is refused and reported, never applied — which is what turns "the ledger
 *       in the database was rolled back and the sealer is re-sealing a position it already sealed" from a silent
 *       new object version into a detected conflict. Object Lock in compliance mode on the bucket is what makes
 *       the first write permanent; this is what makes a second write visible.</li>
 * </ul>
 *
 * <p>Reads are optional capability. The production bucket policy may grant the application {@code PutObject} only,
 * in which case {@link #read} throws {@link ReadNotPermitted} and callers report "not cross-checked" rather than
 * a pass.
 */
public interface WriteOnceObjectStore {

    /**
     * Creates the object if no object exists at the key.
     *
     * @return {@link PutOutcome#CREATED}, or {@link PutOutcome#ALREADY_EXISTS} when the key is taken — in which
     *         case nothing was written
     */
    PutOutcome putIfAbsent(String key, byte[] bytes, String contentType);

    /**
     * Reads an object, bounded.
     *
     * @return empty when no object exists at the key
     * @throws ReadNotPermitted when the store is write-only for this principal
     * @throws IllegalStateException when the object is larger than {@code maxBytes}
     */
    Optional<byte[]> read(String key, long maxBytes);

    /** A human-readable location for logs and ledgers, e.g. {@code s3://bucket}. Never includes credentials. */
    String location();

    enum PutOutcome {
        CREATED,
        ALREADY_EXISTS
    }

    /** The principal may write but not read. Expected under a PutObject-only bucket policy. */
    final class ReadNotPermitted extends RuntimeException {
        public ReadNotPermitted(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
