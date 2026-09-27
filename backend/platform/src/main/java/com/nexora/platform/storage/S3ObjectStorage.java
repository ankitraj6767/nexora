package com.nexora.platform.storage;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.Delete;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedGetObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * S3 (and MinIO, which speaks the same protocol) implementation of {@link ObjectStoragePort}.
 *
 * <h2>What the presigned PUT actually pins</h2>
 * A presigned URL is a bearer capability: whoever holds it can perform exactly the request that was
 * signed. That "exactly" is doing all the work, and getting it wrong is the difference between an upload
 * ticket and a write capability into the bucket ({@code THREAT_MODEL.md} T-10). Three things are pinned
 * here:
 *
 * <ul>
 *   <li><b>The key</b>, generated server-side from the owner's id. A client that could choose its key
 *       could write into another account's prefix, or overwrite an already-moderated object.</li>
 *   <li><b>{@code Content-Type}</b>, signed into the request. Without it a ticket issued for a JPEG
 *       uploads an HTML file, which — served from a bucket origin — is stored XSS on our domain.</li>
 *   <li><b>{@code Content-Length}</b>, exact. Without it a ticket for a 2 MiB avatar uploads 2 GiB, and
 *       the storage bill is the attack.</li>
 * </ul>
 *
 * <p>The SDK signs {@code contentType} and {@code contentLength} into the canonical request when they are
 * set on the underlying {@link PutObjectRequest}, and S3 rejects a PUT whose actual headers differ. The
 * returned header map is therefore not advice — a client that omits or alters one gets a 403 from S3, not
 * from us.
 *
 * <h2>Why there is no {@code putObject} that takes bytes</h2>
 * Because the port has none. See {@link ObjectStoragePort} — the absence is the design, not an omission.
 * The {@link PutObjectRequest} built here is never executed; it exists only to be signed.
 */
public class S3ObjectStorage implements ObjectStoragePort {

    private static final Logger log = LoggerFactory.getLogger(S3ObjectStorage.class);

    /**
     * Hard ceiling on any signed URL's validity, regardless of what a caller asks for.
     *
     * <p>Enforced here rather than trusted from configuration because a long-lived signed URL is
     * indistinguishable from a public object once it leaks into a referrer header, a chat message or a
     * client-side log. Fifteen minutes is long enough for a slow mobile upload to finish and short enough
     * that a leaked URL is worthless by the time anybody finds it.
     */
    private static final Duration MAX_TTL = Duration.ofMinutes(15);

    /** S3 refuses more than 1000 keys per bulk delete. */
    private static final int DELETE_BATCH = 1000;

    private final S3Client s3;
    private final S3Presigner presigner;
    private final String cdnBaseUrl;

    public S3ObjectStorage(S3Client s3, S3Presigner presigner, NexoraProperties.Storage storage) {
        this.s3 = s3;
        this.presigner = presigner;
        this.cdnBaseUrl = trimTrailingSlash(storage.cdnBaseUrl());
    }

    @Override
    public PresignedUpload presignUpload(String bucket,
                                         String key,
                                         String contentType,
                                         long contentLength,
                                         Duration ttl) {
        if (contentLength <= 0) {
            // A zero-length pin would sign a request that matches any length, silently removing the
            // size condition. Refusing is the only safe reading of "exact".
            throw new IllegalArgumentException("contentLength must be positive to be pinned");
        }
        if (contentType == null || contentType.isBlank()) {
            throw new IllegalArgumentException("contentType must be pinned into the signature");
        }

        PutObjectRequest put = PutObjectRequest.builder()
                .bucket(bucket)
                .key(key)
                .contentType(contentType)
                .contentLength(contentLength)
                .build();

        PresignedPutObjectRequest signed = presigner.presignPutObject(
                PutObjectPresignRequest.builder()
                        .signatureDuration(cap(ttl))
                        .putObjectRequest(put)
                        .build());

        // Only the headers the client must reproduce. The SDK also reports host, which the HTTP client
        // sets itself; sending it explicitly from a browser is either ignored or refused.
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", contentType);
        headers.put("Content-Length", Long.toString(contentLength));

        return new PresignedUpload(
                signed.url().toString(),
                "PUT",
                Map.copyOf(headers),
                signed.expiration());
    }

    @Override
    public PresignedRead presignRead(String bucket, String key, Duration ttl) {
        PresignedGetObjectRequest signed = presigner.presignGetObject(
                GetObjectPresignRequest.builder()
                        .signatureDuration(cap(ttl))
                        .getObjectRequest(GetObjectRequest.builder().bucket(bucket).key(key).build())
                        .build());
        return new PresignedRead(signed.url().toString(), signed.expiration());
    }

    @Override
    public Optional<ObjectMetadata> head(String bucket, String key) {
        try {
            HeadObjectResponse response = s3.headObject(
                    HeadObjectRequest.builder().bucket(bucket).key(key).build());
            return Optional.of(new ObjectMetadata(
                    key,
                    response.contentLength() == null ? 0L : response.contentLength(),
                    response.contentType(),
                    response.eTag(),
                    response.lastModified()));
        } catch (NoSuchKeyException e) {
            return Optional.empty();
        } catch (SdkException e) {
            // A 404 from HeadObject can arrive as a generic S3Exception depending on bucket policy,
            // because a bucket that denies ListBucket returns 403 for a missing key rather than 404.
            // Both mean "not usable", and distinguishing them would leak the bucket's policy.
            log.debug("head({}, {}) failed: {}", bucket, key, e.getMessage());
            return Optional.empty();
        }
    }

    @Override
    public void copy(String sourceBucket, String sourceKey, String targetBucket, String targetKey) {
        s3.copyObject(CopyObjectRequest.builder()
                .sourceBucket(sourceBucket)
                .sourceKey(sourceKey)
                .destinationBucket(targetBucket)
                .destinationKey(targetKey)
                .build());
    }

    @Override
    public void delete(String bucket, String key) {
        s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
    }

    @Override
    public int deletePrefix(String bucket, String prefix) {
        requireNonEmptyPrefix(prefix);

        int deleted = 0;
        String continuation = null;
        do {
            ListObjectsV2Response listing = s3.listObjectsV2(ListObjectsV2Request.builder()
                    .bucket(bucket)
                    .prefix(prefix)
                    .maxKeys(DELETE_BATCH)
                    .continuationToken(continuation)
                    .build());

            List<ObjectIdentifier> batch = listing.contents().stream()
                    .map(object -> ObjectIdentifier.builder().key(object.key()).build())
                    .toList();

            if (!batch.isEmpty()) {
                s3.deleteObjects(DeleteObjectsRequest.builder()
                        .bucket(bucket)
                        .delete(Delete.builder().objects(batch).quiet(true).build())
                        .build());
                deleted += batch.size();
            }

            continuation = Boolean.TRUE.equals(listing.isTruncated())
                    ? listing.nextContinuationToken()
                    : null;
        } while (continuation != null);

        return deleted;
    }

    @Override
    public List<String> listPrefix(String bucket, String prefix, int maxKeys) {
        requireNonEmptyPrefix(prefix);

        List<String> keys = new ArrayList<>();
        String continuation = null;
        do {
            ListObjectsV2Response listing = s3.listObjectsV2(ListObjectsV2Request.builder()
                    .bucket(bucket)
                    .prefix(prefix)
                    .maxKeys(Math.min(DELETE_BATCH, maxKeys - keys.size()))
                    .continuationToken(continuation)
                    .build());
            listing.contents().forEach(object -> keys.add(object.key()));
            continuation = Boolean.TRUE.equals(listing.isTruncated()) && keys.size() < maxKeys
                    ? listing.nextContinuationToken()
                    : null;
        } while (continuation != null);

        return List.copyOf(keys);
    }

    @Override
    public boolean exists(String bucket, String key) {
        return head(bucket, key).isPresent();
    }

    @Override
    public byte[] getBoundedForProcessing(String bucket, String key, long maxBytes) {
        // HEAD first, so an oversized object is refused before a single byte is transferred. Streaming and
        // counting would also work and would be strictly worse: it moves the bytes we are trying not to move.
        ObjectMetadata metadata = head(bucket, key)
                .orElseThrow(() -> new IllegalStateException("Object absent: " + bucket + "/" + key));
        if (metadata.contentLength() > maxBytes) {
            throw new IllegalStateException(
                    "Object %s/%s is %d bytes, over the %d byte processing ceiling"
                            .formatted(bucket, key, metadata.contentLength(), maxBytes));
        }
        return s3.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key).build())
                .asByteArray();
    }

    @Override
    public void downloadForProcessing(String bucket, String key, java.nio.file.Path target, long maxBytes) {
        ObjectMetadata metadata = head(bucket, key)
                .orElseThrow(() -> new IllegalStateException("Object absent: " + bucket + "/" + key));
        if (metadata.contentLength() > maxBytes) {
            throw new IllegalStateException(
                    "Object %s/%s is %d bytes, over the %d byte processing ceiling"
                            .formatted(bucket, key, metadata.contentLength(), maxBytes));
        }
        try {
            java.nio.file.Files.deleteIfExists(target);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException("Cannot prepare " + target, e);
        }
        // Streams to disk; the SDK refuses to overwrite, hence the delete above.
        s3.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build(),
                software.amazon.awssdk.core.sync.ResponseTransformer.toFile(target));
    }

    @Override
    public void putDerived(String bucket, String key, byte[] bytes, String contentType) {
        s3.putObject(
                PutObjectRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .contentType(contentType)
                        .contentLength((long) bytes.length)
                        .build(),
                software.amazon.awssdk.core.sync.RequestBody.fromBytes(bytes));
    }

    @Override
    public void putDerivedFile(String bucket, String key, java.nio.file.Path file, String contentType) {
        long length;
        try {
            length = java.nio.file.Files.size(file);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException("Cannot size " + file + " for upload", e);
        }
        s3.putObject(
                PutObjectRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .contentType(contentType)
                        .contentLength(length)
                        .build(),
                // fromFile streams from the filesystem. fromBytes(Files.readAllBytes(..)) would defeat the
                // entire reason this method exists.
                software.amazon.awssdk.core.sync.RequestBody.fromFile(file));
    }

    @Override
    public String publicUrl(String key) {
        return cdnBaseUrl + "/" + key;
    }

    /**
     * Clamps a requested TTL to {@link #MAX_TTL}.
     *
     * <p>Silently, and without an error. A caller asking for an hour has made a judgement about
     * convenience; storage has made a judgement about credential lifetime, and storage's is the one that
     * has to hold. Refusing would push callers to work around it by re-signing in a loop, which is worse.
     */
    private static Duration cap(Duration requested) {
        if (requested == null || requested.isNegative() || requested.isZero()) {
            return MAX_TTL;
        }
        return requested.compareTo(MAX_TTL) > 0 ? MAX_TTL : requested;
    }

    /**
     * Refuses an empty or root prefix.
     *
     * <p>{@code deletePrefix(bucket, "")} matches every object in the bucket. The account-deletion saga
     * builds its prefix from a user id, so an empty one can only mean a bug upstream — and the blast
     * radius of letting that bug through once is the whole bucket.
     */
    private static void requireNonEmptyPrefix(String prefix) {
        if (prefix == null || prefix.isBlank() || prefix.equals("/")) {
            throw new IllegalArgumentException(
                    "A blank prefix matches every object in the bucket and is refused");
        }
    }

    private static String trimTrailingSlash(String value) {
        return value != null && value.endsWith("/") ? value.substring(0, value.length() - 1) : value;
    }
}
