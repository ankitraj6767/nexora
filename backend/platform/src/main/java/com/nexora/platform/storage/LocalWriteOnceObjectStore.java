package com.nexora.platform.storage;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Optional;

/**
 * {@link WriteOnceObjectStore} on a local directory. <b>Development only</b>: a directory the application can write
 * is a directory the application can delete from, so this has none of the archive's protection and exists so the
 * sealer can be exercised without MinIO. {@code CREATE_NEW} gives it the same create-only semantics.
 */
public class LocalWriteOnceObjectStore implements WriteOnceObjectStore {

    private final Path root;

    public LocalWriteOnceObjectStore(Path root) {
        this.root = root.toAbsolutePath().normalize();
    }

    @Override
    public PutOutcome putIfAbsent(String key, byte[] bytes, String contentType) {
        Path target = resolve(key);
        try {
            Files.createDirectories(target.getParent());
            Files.write(target, bytes, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            return PutOutcome.CREATED;
        } catch (FileAlreadyExistsException e) {
            return PutOutcome.ALREADY_EXISTS;
        } catch (IOException e) {
            throw new UncheckedIOException("Could not write archive object " + key, e);
        }
    }

    @Override
    public Optional<byte[]> read(String key, long maxBytes) {
        Path target = resolve(key);
        try {
            if (Files.size(target) > maxBytes) {
                throw new IllegalStateException("Archive object " + key + " is over the " + maxBytes + "-byte bound");
            }
            return Optional.of(Files.readAllBytes(target));
        } catch (NoSuchFileException e) {
            return Optional.empty();
        } catch (IOException e) {
            throw new UncheckedIOException("Could not read archive object " + key, e);
        }
    }

    @Override
    public String location() {
        return "file://" + root;
    }

    /** Refuses a key that would escape the root, so a malformed key cannot write elsewhere on disk. */
    private Path resolve(String key) {
        Path target = root.resolve(key).normalize();
        if (!target.startsWith(root)) {
            throw new IllegalArgumentException("Archive key escapes the archive root: " + key);
        }
        return target;
    }
}
