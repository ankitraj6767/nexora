package com.nexora.testing;

import com.nexora.platform.storage.WriteOnceObjectStore;

import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;

/**
 * An in-memory {@link WriteOnceObjectStore} for tests: create-only like the real one, with a switch to behave as a
 * write-only (PutObject-only) principal.
 */
public final class FakeWriteOnceObjectStore implements WriteOnceObjectStore {

    private final Map<String, byte[]> objects = new TreeMap<>();
    private boolean readable = true;

    @Override
    public synchronized PutOutcome putIfAbsent(String key, byte[] bytes, String contentType) {
        if (objects.containsKey(key)) {
            return PutOutcome.ALREADY_EXISTS;
        }
        objects.put(key, bytes.clone());
        return PutOutcome.CREATED;
    }

    @Override
    public synchronized Optional<byte[]> read(String key, long maxBytes) {
        if (!readable) {
            throw new ReadNotPermitted("write-only fake", null);
        }
        byte[] bytes = objects.get(key);
        if (bytes != null && bytes.length > maxBytes) {
            throw new IllegalStateException("over bound");
        }
        return Optional.ofNullable(bytes == null ? null : bytes.clone());
    }

    @Override
    public String location() {
        return "memory://audit-archive";
    }

    public synchronized Map<String, byte[]> objects() {
        return Map.copyOf(objects);
    }

    public synchronized void setReadable(boolean readable) {
        this.readable = readable;
    }
}
