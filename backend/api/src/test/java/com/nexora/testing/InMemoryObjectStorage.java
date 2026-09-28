package com.nexora.testing;

import com.nexora.platform.storage.ObjectStoragePort;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A fake {@link ObjectStoragePort} for tests: objects in a map keyed {@code bucket/key}.
 *
 * <p>The streaming methods stream — {@link #downloadForProcessing} copies from an {@link InputStream} to the target
 * file and {@link #putDerivedFile} reads the file — so a test can tell a streamed path from a buffered one by the
 * calls it makes. {@link #downloadForProcessing} refuses an absent or oversized object with
 * {@link IllegalStateException}, which is the port's contract.
 */
public final class InMemoryObjectStorage implements ObjectStoragePort {

    private final Map<String, byte[]> objects = new ConcurrentHashMap<>();

    public void put(String bucket, String key, byte[] bytes) {
        objects.put(bucket + "/" + key, bytes.clone());
    }

    public Optional<byte[]> get(String bucket, String key) {
        return Optional.ofNullable(objects.get(bucket + "/" + key));
    }

    public java.util.Set<String> keys() {
        return java.util.Set.copyOf(objects.keySet());
    }

    @Override
    public PresignedUpload presignUpload(String bucket, String key, String contentType, long contentLength,
                                         Duration ttl) {
        return new PresignedUpload("https://storage.test/" + bucket + "/" + key, "PUT", Map.of(), Instant.EPOCH);
    }

    @Override
    public PresignedRead presignRead(String bucket, String key, Duration ttl) {
        return new PresignedRead("https://storage.test/" + bucket + "/" + key + "?signed", Instant.EPOCH.plus(ttl));
    }

    @Override
    public Optional<ObjectMetadata> head(String bucket, String key) {
        return get(bucket, key).map(bytes -> new ObjectMetadata(key, bytes.length, null, null, null));
    }

    @Override
    public void copy(String sourceBucket, String sourceKey, String targetBucket, String targetKey) {
        get(sourceBucket, sourceKey).ifPresent(bytes -> put(targetBucket, targetKey, bytes));
    }

    @Override
    public void delete(String bucket, String key) {
        objects.remove(bucket + "/" + key);
    }

    @Override
    public int deletePrefix(String bucket, String prefix) {
        List<String> doomed = objects.keySet().stream().filter(k -> k.startsWith(bucket + "/" + prefix)).toList();
        doomed.forEach(objects::remove);
        return doomed.size();
    }

    @Override
    public List<String> listPrefix(String bucket, String prefix, int maxKeys) {
        return objects.keySet().stream()
                .filter(k -> k.startsWith(bucket + "/" + prefix))
                .map(k -> k.substring(bucket.length() + 1))
                .limit(maxKeys)
                .toList();
    }

    @Override
    public boolean exists(String bucket, String key) {
        return objects.containsKey(bucket + "/" + key);
    }

    @Override
    public byte[] getBoundedForProcessing(String bucket, String key, long maxBytes) {
        byte[] bytes = get(bucket, key).orElseThrow(() -> new IllegalStateException("No such object"));
        if (bytes.length > maxBytes) {
            throw new IllegalStateException("Object larger than " + maxBytes);
        }
        return bytes.clone();
    }

    @Override
    public void downloadForProcessing(String bucket, String key, Path target, long maxBytes) {
        byte[] bytes = get(bucket, key).orElseThrow(() -> new IllegalStateException("No such object " + key));
        if (bytes.length > maxBytes) {
            throw new IllegalStateException("Object larger than " + maxBytes);
        }
        try (InputStream in = new java.io.ByteArrayInputStream(bytes)) {
            Files.copy(in, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public void putDerived(String bucket, String key, byte[] bytes, String contentType) {
        put(bucket, key, bytes);
    }

    @Override
    public void putDerivedFile(String bucket, String key, Path file, String contentType) {
        try {
            put(bucket, key, Files.readAllBytes(file));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public String publicUrl(String key) {
        return "https://cdn.test/" + key;
    }
}
