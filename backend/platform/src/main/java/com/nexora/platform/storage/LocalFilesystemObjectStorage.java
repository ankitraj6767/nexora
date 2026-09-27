package com.nexora.platform.storage;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.time.Duration;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * Filesystem implementation of {@link ObjectStoragePort}, for local development and for tests that care
 * about key generation rather than about S3.
 *
 * <h2>The signature is real, the URL is not remote</h2>
 * There is no meaningful way to presign a filesystem write, so the "presigned" URL points at a local
 * endpoint that accepts the bytes. That is a genuine difference in trust model from S3 and it is stated
 * plainly rather than papered over: with this provider the bytes <em>do</em> pass through the application,
 * which is exactly what {@code adr/0004} forbids in production. The provider is therefore refused outright
 * in staging and production by {@link com.nexora.platform.config.StartupSafetyValidator}, so the difference
 * cannot reach an environment where it matters.
 *
 * <h2>Path traversal</h2>
 * Every key is resolved against the base directory and then checked to still be inside it. Keys are
 * server-generated, so a traversal attempt implies a bug rather than an attack — but a bug that writes
 * outside the media directory is indistinguishable from an attack once it has happened.
 */
public class LocalFilesystemObjectStorage implements ObjectStoragePort {

    private static final Logger log = LoggerFactory.getLogger(LocalFilesystemObjectStorage.class);

    private final Path base;
    private final String uploadEndpointBaseUrl;
    private final String cdnBaseUrl;
    private final Clock clock;

    public LocalFilesystemObjectStorage(NexoraProperties.Storage storage,
                                        NexoraProperties.Branding branding,
                                        Clock clock) {
        this.base = Path.of(storage.localBasePath() == null ? "./.data/media" : storage.localBasePath())
                .toAbsolutePath()
                .normalize();
        this.uploadEndpointBaseUrl = trimTrailingSlash(branding.apiBaseUrl()) + "/api/v1/media/local-upload";
        this.cdnBaseUrl = trimTrailingSlash(storage.cdnBaseUrl());
        this.clock = clock;

        try {
            Files.createDirectories(base);
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot create local storage directory " + base, e);
        }
        log.warn("Local filesystem object storage is active at {}. Bytes transit the application with "
                + "this provider, which is why it is refused in staging and production.", base);
    }

    @Override
    public PresignedUpload presignUpload(String bucket, String key, String contentType,
                                         long contentLength, Duration ttl) {
        // No signature to compute. The endpoint re-derives authorization from the caller's own session and
        // the ticket row, so an unsigned URL is not a capability here — it is just a route.
        return new PresignedUpload(
                "%s?bucket=%s&key=%s".formatted(
                        uploadEndpointBaseUrl,
                        urlEncode(bucket),
                        urlEncode(key)),
                "PUT",
                Map.of("Content-Type", contentType, "Content-Length", Long.toString(contentLength)),
                clock.instant().plus(ttl == null ? Duration.ofMinutes(15) : ttl));
    }

    @Override
    public PresignedRead presignRead(String bucket, String key, Duration ttl) {
        return new PresignedRead(
                "%s/%s/%s".formatted(cdnBaseUrl, bucket, key),
                clock.instant().plus(ttl == null ? Duration.ofMinutes(5) : ttl));
    }

    @Override
    public Optional<ObjectMetadata> head(String bucket, String key) {
        Path path = resolve(bucket, key);
        if (!Files.isRegularFile(path)) {
            return Optional.empty();
        }
        try {
            return Optional.of(new ObjectMetadata(
                    key,
                    Files.size(path),
                    Files.probeContentType(path),
                    null,
                    Files.getLastModifiedTime(path).toInstant()));
        } catch (IOException e) {
            return Optional.empty();
        }
    }

    @Override
    public void copy(String sourceBucket, String sourceKey, String targetBucket, String targetKey) {
        Path source = resolve(sourceBucket, sourceKey);
        Path target = resolve(targetBucket, targetKey);
        try {
            Files.createDirectories(target.getParent());
            Files.copy(source, target, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new UncheckedIOException("Copy failed", e);
        }
    }

    @Override
    public void downloadForProcessing(String bucket, String key, Path target, long maxBytes) {
        Path source = resolve(bucket, key);
        try {
            if (!Files.isRegularFile(source)) {
                throw new IllegalStateException("Object absent: " + bucket + "/" + key);
            }
            if (Files.size(source) > maxBytes) {
                throw new IllegalStateException("Object %s/%s is over the %d byte processing ceiling"
                        .formatted(bucket, key, maxBytes));
            }
            Files.copy(source, target, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new UncheckedIOException("Download failed", e);
        }
    }

    @Override
    public void delete(String bucket, String key) {
        try {
            Files.deleteIfExists(resolve(bucket, key));
        } catch (IOException e) {
            throw new UncheckedIOException("Delete failed", e);
        }
    }

    @Override
    public int deletePrefix(String bucket, String prefix) {
        if (prefix == null || prefix.isBlank() || prefix.equals("/")) {
            throw new IllegalArgumentException(
                    "A blank prefix matches everything under the bucket and is refused");
        }
        Path root = resolve(bucket, prefix);
        if (!Files.exists(root)) {
            return 0;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            List<Path> descending = walk.sorted(Comparator.reverseOrder()).toList();
            int files = 0;
            for (Path path : descending) {
                if (Files.isRegularFile(path)) {
                    files++;
                }
                Files.deleteIfExists(path);
            }
            return files;
        } catch (IOException e) {
            throw new UncheckedIOException("Prefix delete failed", e);
        }
    }

    @Override
    public List<String> listPrefix(String bucket, String prefix, int maxKeys) {
        Path bucketRoot = resolve(bucket, "");
        Path root = resolve(bucket, prefix);
        if (!Files.exists(root)) {
            return List.of();
        }
        try (Stream<Path> walk = Files.walk(root)) {
            return walk.filter(Files::isRegularFile)
                    .limit(maxKeys)
                    .map(path -> bucketRoot.relativize(path).toString())
                    .toList();
        } catch (IOException e) {
            throw new UncheckedIOException("Prefix listing failed", e);
        }
    }

    @Override
    public boolean exists(String bucket, String key) {
        return Files.isRegularFile(resolve(bucket, key));
    }

    @Override
    public byte[] getBoundedForProcessing(String bucket, String key, long maxBytes) {
        Path path = resolve(bucket, key);
        try {
            long size = Files.size(path);
            if (size > maxBytes) {
                throw new IllegalStateException(
                        "Object %s/%s is %d bytes, over the %d byte processing ceiling"
                                .formatted(bucket, key, size, maxBytes));
            }
            return Files.readAllBytes(path);
        } catch (IOException e) {
            throw new UncheckedIOException("Read failed", e);
        }
    }

    @Override
    public void putDerived(String bucket, String key, byte[] bytes, String contentType) {
        Path path = resolve(bucket, key);
        try {
            Files.createDirectories(path.getParent());
            Files.write(path, bytes);
        } catch (IOException e) {
            throw new UncheckedIOException("Write failed", e);
        }
    }

    @Override
    public void putDerivedFile(String bucket, String key, Path file, String contentType) {
        Path path = resolve(bucket, key);
        try {
            Files.createDirectories(path.getParent());
            // Copy rather than move: the caller owns the source and deletes its own work directory. A move
            // would leave the worker's cleanup deleting a path that is now the stored object.
            Files.copy(file, path, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new UncheckedIOException("Write failed", e);
        }
    }

    @Override
    public String publicUrl(String key) {
        return cdnBaseUrl + "/" + key;
    }

    /**
     * Accepts the bytes a client PUTs to the local upload endpoint.
     *
     * <p>Present on the implementation and not on the port, because it exists only to substitute for a
     * presigned PUT that a filesystem cannot express. Nothing in production reaches it.
     */
    public void acceptLocalUpload(String bucket, String key, byte[] bytes) {
        putDerived(bucket, key, bytes, "application/octet-stream");
    }

    private Path resolve(String bucket, String key) {
        Path resolved = base.resolve(bucket).resolve(key == null ? "" : key).normalize();
        if (!resolved.startsWith(base)) {
            throw new IllegalArgumentException("Resolved path escapes the storage root");
        }
        return resolved;
    }

    private static String urlEncode(String value) {
        return java.net.URLEncoder.encode(value, java.nio.charset.StandardCharsets.UTF_8);
    }

    private static String trimTrailingSlash(String value) {
        return value != null && value.endsWith("/") ? value.substring(0, value.length() - 1) : value;
    }
}
