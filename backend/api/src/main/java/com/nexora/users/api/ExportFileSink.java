package com.nexora.users.api;

import java.nio.file.Path;

/**
 * The export archive's file capability: lets an {@code AccountExport} participant put binary files — media originals —
 * into the archive, next to its datasets.
 *
 * <h2>How a participant reaches it</h2>
 * The {@code AccountExport.Sink} the export worker hands every participant also implements this interface, so a
 * participant that has files checks {@code sink instanceof ExportFileSink} and registers them; one that does not keeps
 * using the plain sink. It lives in {@code users.api} rather than on {@code platform.account.AccountExport.Sink} only
 * because platform was outside the change that introduced it; folding it into the platform SPI as a default method is
 * the natural follow-up, and would remove the one {@code media → users} edge it needs today.
 *
 * <h2>Registered now, fetched later, never buffered</h2>
 * {@link #file} records the file and returns immediately; nothing is fetched while the participant runs, which is
 * inside the export's read-only database transaction. The archive fetches each file afterwards, when it assembles the
 * part the file was planned into, by asking the {@link FileSource} to write it to a local path — so the bytes stream
 * from object storage to disk to the ZIP and are never held in memory, and no database connection is held while they
 * move.
 */
public interface ExportFileSink {

    /**
     * Registers one file.
     *
     * @param kind          the group it is listed under and the folder it is stored in: {@code files/<kind>/}. A plain
     *                      lower-case name
     * @param id            what the manifest maps to the file — for media, the asset id
     * @param fileName      the file's name inside its folder; letters, digits, {@code .}, {@code _} and {@code -} only
     * @param contentType   the stored content type, recorded in the manifest
     * @param declaredBytes the size the owner recorded, used to plan parts and as the fetch ceiling; {@code <= 0} when
     *                      unknown, in which case the part size is the ceiling
     * @param source        writes the bytes when the archive asks for them
     */
    void file(String kind, String id, String fileName, String contentType, long declaredBytes, FileSource source);

    /** Fetches one file's bytes to a local path chosen by the archive. */
    @FunctionalInterface
    interface FileSource {

        /**
         * Writes the file to {@code target}, streaming. Must refuse, not truncate, an object larger than
         * {@code maxBytes}: a truncated original is a corrupt one that looks like ours.
         */
        void copyTo(Path target, long maxBytes);
    }
}
