package com.nexora.platform.storage;

import software.amazon.awssdk.core.ResponseBytes;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.ChecksumAlgorithm;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;

import java.util.Optional;

/**
 * {@link WriteOnceObjectStore} on S3 (or MinIO), with its own client.
 *
 * <h2>Two headers that are the whole point</h2>
 * <ul>
 *   <li>{@code If-None-Match: *} — a conditional create. S3 answers {@code 412 Precondition Failed} when the key
 *       exists (and {@code 409} when a concurrent conditional write to the same key is in flight), and neither
 *       writes anything. That is {@link PutOutcome#ALREADY_EXISTS}.</li>
 *   <li>An explicit SHA-256 checksum. S3 requires an integrity checksum on any PutObject into a bucket with Object
 *       Lock retention; the SDK's default checksum would satisfy it too, but stating it means an SDK default change
 *       cannot turn every seal into a {@code 400}.</li>
 * </ul>
 *
 * <p>No retention headers are sent. The bucket's default retention (compliance mode, set in Terraform) applies to
 * every object, and a retention chosen per request by the application would be a retention the application could
 * choose to shorten.
 */
public class S3WriteOnceObjectStore implements WriteOnceObjectStore {

    private final S3Client s3;
    private final String bucket;

    public S3WriteOnceObjectStore(S3Client s3, String bucket) {
        if (bucket == null || bucket.isBlank()) {
            throw new IllegalStateException("nexora.audit.archive.bucket is required with provider=s3");
        }
        this.s3 = s3;
        this.bucket = bucket;
    }

    @Override
    public PutOutcome putIfAbsent(String key, byte[] bytes, String contentType) {
        try {
            s3.putObject(PutObjectRequest.builder()
                            .bucket(bucket)
                            .key(key)
                            .contentType(contentType)
                            .contentLength((long) bytes.length)
                            .ifNoneMatch("*")
                            .checksumAlgorithm(ChecksumAlgorithm.SHA256)
                            .build(),
                    RequestBody.fromBytes(bytes));
            return PutOutcome.CREATED;
        } catch (S3Exception e) {
            if (e.statusCode() == 412 || e.statusCode() == 409) {
                return PutOutcome.ALREADY_EXISTS;
            }
            throw e;
        }
    }

    @Override
    public Optional<byte[]> read(String key, long maxBytes) {
        try {
            long length = s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build())
                    .contentLength();
            if (length > maxBytes) {
                throw new IllegalStateException("Archive object %s is %d bytes, over the %d-byte bound"
                        .formatted(key, length, maxBytes));
            }
            ResponseBytes<GetObjectResponse> body =
                    s3.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key).build());
            return Optional.of(body.asByteArray());
        } catch (NoSuchKeyException e) {
            return Optional.empty();
        } catch (S3Exception e) {
            if (e.statusCode() == 404) {
                return Optional.empty();
            }
            if (e.statusCode() == 403) {
                // Under a PutObject-only policy S3 answers 403 for a missing key as well as an existing one, so
                // "absent" cannot be inferred from it. Reported as a capability gap, not as absence.
                throw new ReadNotPermitted("The archive principal may not read " + location(), e);
            }
            throw e;
        }
    }

    @Override
    public String location() {
        return "s3://" + bucket;
    }
}
