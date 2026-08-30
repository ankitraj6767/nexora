package com.nexora.users.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.platform.persistence.RawJson;
import com.nexora.platform.account.AccountExport;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Array;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.Temporal;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Builds one export archive on disk.
 *
 * <h2>On disk, not in the heap</h2>
 * An export is the one operation whose size is set by how much a single person has done, and there is no upper
 * bound on that short of a product limit nobody has. Buffering the archive to upload it would make the memory
 * ceiling of the whole API a function of the most active account, and the failure would arrive as an
 * {@code OutOfMemoryError} on an unrelated request thread. So each dataset streams to its own temporary file,
 * the ZIP is assembled from those files, and the upload reads from the ZIP.
 *
 * <h2>What "verifiable" means here, and what it does not</h2>
 * {@code manifest.json} carries a SHA-256 of every dataset file, and {@code privacy_data_request.manifest_hash}
 * carries a SHA-256 of the manifest. So a person who downloads the archive can check the datasets against the
 * manifest themselves, and can ask us what the manifest hash was and check that too.
 *
 * <p>That chain proves the archive was not altered <em>after</em> we built it. It proves nothing about whether
 * the archive is complete, because we computed both ends of it — a platform that omitted a dataset would produce
 * a perfectly self-consistent archive. Completeness is what {@code AccountExportCoverage} is for, and the README
 * says which of the two properties the hashes give. Presenting a hash as if it proved completeness would be the
 * kind of claim §69 of the brief exists to forbid.
 *
 * <h2>NDJSON rather than one JSON document</h2>
 * One object per line, one file per dataset. A single document containing an account's whole message history is
 * a file that most tools will refuse to open and that cannot be read without holding it all in memory — which
 * would move the problem this class avoids onto the person who asked for their data.
 *
 * <p>Not CSV, despite CSV being friendlier to a spreadsheet: half of these rows contain free text with newlines
 * in it, and a CSV that a spreadsheet silently misparses is worse than JSON somebody has to work at.
 */
final class ExportArchiveBuilder implements AccountExport.Sink, AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(ExportArchiveBuilder.class);

    /** Schema version of the archive layout. Bumped when a reader would need to behave differently. */
    static final int ARCHIVE_SCHEMA_VERSION = 1;

    private static final String DATA_DIR = "data/";

    /**
     * A dedicated mapper rather than the injected one.
     *
     * <p>The API's {@code ObjectMapper} is configured for reading requests — unknown properties rejected, and
     * whatever naming strategy the wire contract needs. An archive is a different contract with a different
     * audience, and inheriting request-parsing settings would mean a change made for the API silently altering
     * the format of files people have already downloaded.
     */
    private final ObjectMapper json = new ObjectMapper()
            .registerModule(new com.fasterxml.jackson.datatype.jsr310.JavaTimeModule())
            .disable(com.fasterxml.jackson.databind.SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);

    private final Path workDir;
    private final UUID requestId;
    private final UUID userId;
    private final String productName;
    private final Instant generatedAt;
    private final long maxBytes;

    private final List<DatasetFile> datasets = new ArrayList<>();
    private final List<Omission> omissions = new ArrayList<>();

    private FileDataset open;
    private long bytesWritten;

    ExportArchiveBuilder(Path workDir, UUID requestId, UUID userId, String productName,
                         Instant generatedAt, long maxBytes) {
        this.workDir = workDir;
        this.requestId = requestId;
        this.userId = userId;
        this.productName = productName;
        this.generatedAt = generatedAt;
        this.maxBytes = maxBytes;
    }

    // ------------------------------------------------------------------ Sink

    @Override
    public AccountExport.Dataset dataset(String name, String title, String description) {
        if (!name.matches("[a-z][a-z0-9_]{0,62}")) {
            // Straight into a file name inside a ZIP, so anything other than a plain name is a path-traversal
            // question nobody should have to think about again.
            throw new IllegalArgumentException("Dataset name must be a plain lower-case name: " + name);
        }
        boolean duplicate = datasets.stream().anyMatch(d -> d.name().equals(name));
        if (duplicate) {
            // Two participants writing one file would silently produce an archive missing one of them.
            throw new IllegalStateException("Dataset " + name + " has already been written");
        }

        closeOpenDataset();
        FileDataset created = new FileDataset(name, title, description, workDir.resolve(name + ".ndjson"));
        this.open = created;
        return created;
    }

    @Override
    public void omit(String what, String why) {
        omissions.add(new Omission(what, why));
    }

    // ------------------------------------------------------------------ assembly

    /**
     * Finishes every dataset, writes the manifest, index and README, and assembles the ZIP.
     *
     * @return the archive, and the manifest hash that goes on the request row
     */
    Built build() {
        closeOpenDataset();

        // The manifest is built before the ZIP so its own bytes can be hashed once and written once. Hashing it
        // after adding it to the ZIP would mean reading it back out of the archive to hash it, which is a
        // needless round trip through a compressed stream.
        byte[] manifest = manifestBytes();
        byte[] manifestHash = sha256(manifest);
        byte[] index = indexHtml().getBytes(StandardCharsets.UTF_8);
        byte[] readme = readme(manifestHash).getBytes(StandardCharsets.UTF_8);

        Path archive = workDir.resolve("export.zip");
        try (OutputStream out = new BufferedOutputStream(Files.newOutputStream(archive));
             ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {

            // README first, so a person unzipping into a file listing sees the explanation at the top.
            writeEntry(zip, "README.txt", readme);
            writeEntry(zip, "index.html", index);
            writeEntry(zip, "manifest.json", manifest);
            for (DatasetFile dataset : datasets) {
                writeEntry(zip, DATA_DIR + dataset.name() + ".ndjson", dataset.file());
            }
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to assemble the export archive", e);
        }

        long size;
        try {
            size = Files.size(archive);
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to size the export archive", e);
        }

        log.info("Export {} assembled: {} dataset(s), {} row(s), {} byte(s) compressed",
                requestId, datasets.size(), totalRows(), size);

        return new Built(archive, manifestHash, size, totalRows(), datasets.size(), omissions.size());
    }

    long totalRows() {
        return datasets.stream().mapToLong(DatasetFile::rows).sum();
    }

    @Override
    public void close() {
        closeOpenDataset();
    }

    private void closeOpenDataset() {
        if (open == null) {
            return;
        }
        FileDataset finished = open;
        this.open = null;
        datasets.add(finished.finish());
    }

    // ------------------------------------------------------------------ manifest, index, readme

    private byte[] manifestBytes() {
        ObjectNode root = json.createObjectNode();
        root.put("schemaVersion", ARCHIVE_SCHEMA_VERSION);
        root.put("product", productName);
        root.put("exportId", requestId.toString());
        root.put("accountId", userId.toString());
        root.put("generatedAt", generatedAt.toString());
        root.put("totalRows", totalRows());

        var datasetArray = root.putArray("datasets");
        for (DatasetFile dataset : datasets) {
            ObjectNode node = datasetArray.addObject();
            node.put("name", dataset.name());
            node.put("title", dataset.title());
            node.put("description", dataset.description());
            node.put("file", DATA_DIR + dataset.name() + ".ndjson");
            node.put("rowCount", dataset.rows());
            node.put("bytes", dataset.bytes());
            node.put("sha256", HexFormat.of().formatHex(dataset.sha256()));
        }

        var omissionArray = root.putArray("omissions");
        for (Omission omission : omissions) {
            ObjectNode node = omissionArray.addObject();
            node.put("what", omission.what());
            node.put("why", omission.why());
        }

        try {
            return json.writerWithDefaultPrettyPrinter().writeValueAsBytes(root);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Failed to serialise the export manifest", e);
        }
    }

    /**
     * A single self-contained page listing what is in the archive.
     *
     * <p>Self-contained deliberately: no stylesheet, no script, no external reference. An archive is downloaded
     * once and opened possibly years later, and a page that needs to fetch anything is a page that renders
     * broken the moment we change a URL. It is also opened from {@code file://}, where a fetch would be blocked
     * anyway.
     */
    private String indexHtml() {
        StringBuilder html = new StringBuilder(2048);
        html.append("<!doctype html>\n<html lang=\"en\">\n<head>\n")
                .append("<meta charset=\"utf-8\">\n")
                .append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n")
                .append("<title>").append(escape(productName)).append(" data export</title>\n")
                .append("<style>\n")
                .append("  :root { color-scheme: light dark; }\n")
                .append("  body { font: 16px/1.6 system-ui, -apple-system, Segoe UI, sans-serif;")
                .append(" max-width: 60rem; margin: 3rem auto; padding: 0 1.5rem; }\n")
                .append("  h1 { font-size: 1.6rem; margin-bottom: .25rem; }\n")
                .append("  .meta { opacity: .7; font-size: .9rem; margin-bottom: 2.5rem; }\n")
                .append("  table { border-collapse: collapse; width: 100%; margin-bottom: 2.5rem; }\n")
                .append("  th, td { text-align: left; padding: .6rem .75rem;")
                .append(" border-bottom: 1px solid rgba(128,128,128,.3); vertical-align: top; }\n")
                .append("  th { font-size: .8rem; text-transform: uppercase; letter-spacing: .05em;")
                .append(" opacity: .7; }\n")
                .append("  td.num { text-align: right; font-variant-numeric: tabular-nums; }\n")
                .append("  code { font-size: .85em; }\n")
                .append("</style>\n</head>\n<body>\n");

        html.append("<h1>Your ").append(escape(productName)).append(" data</h1>\n")
                .append("<p class=\"meta\">Export <code>").append(requestId)
                .append("</code> &middot; generated ").append(generatedAt)
                .append(" &middot; ").append(datasets.size()).append(" file(s), ")
                .append(totalRows()).append(" record(s)</p>\n");

        html.append("<table>\n<thead><tr><th>File</th><th>What it contains</th>")
                .append("<th>Records</th></tr></thead>\n<tbody>\n");
        for (DatasetFile dataset : datasets) {
            html.append("<tr><td><a href=\"").append(DATA_DIR).append(escape(dataset.name()))
                    .append(".ndjson\">").append(escape(dataset.title())).append("</a><br>")
                    .append("<code>").append(DATA_DIR).append(escape(dataset.name()))
                    .append(".ndjson</code></td><td>")
                    .append(escape(dataset.description())).append("</td><td class=\"num\">")
                    .append(dataset.rows()).append("</td></tr>\n");
        }
        html.append("</tbody>\n</table>\n");

        if (!omissions.isEmpty()) {
            // Rendered on the page rather than only in the README, because an omission that a person has to go
            // looking for is one they will not find.
            html.append("<h2>Not included</h2>\n<table>\n")
                    .append("<thead><tr><th>What</th><th>Why</th></tr></thead>\n<tbody>\n");
            for (Omission omission : omissions) {
                html.append("<tr><td>").append(escape(omission.what())).append("</td><td>")
                        .append(escape(omission.why())).append("</td></tr>\n");
            }
            html.append("</tbody>\n</table>\n");
        }

        html.append("<p>Each <code>.ndjson</code> file holds one JSON record per line. ")
                .append("<code>manifest.json</code> lists every file with its SHA-256 checksum.</p>\n")
                .append("</body>\n</html>\n");
        return html.toString();
    }

    private String readme(byte[] manifestHash) {
        StringBuilder text = new StringBuilder(2048);
        text.append(productName).append(" — your data\n")
                .append("=".repeat(productName.length() + 14)).append("\n\n")
                .append("Export ID:   ").append(requestId).append('\n')
                .append("Account ID:  ").append(userId).append('\n')
                .append("Generated:   ").append(generatedAt).append('\n')
                .append("Files:       ").append(datasets.size()).append('\n')
                .append("Records:     ").append(totalRows()).append("\n\n")
                .append("Open index.html for a readable list of everything in this archive.\n\n");

        text.append("Format\n------\n")
                .append("Every file under data/ is NDJSON: one JSON object per line, UTF-8. Timestamps are\n")
                .append("ISO-8601 in UTC. Identifiers are the same UUIDs the product uses internally, so a\n")
                .append("reference from one file to another can be followed.\n\n");

        text.append("Checking this archive\n---------------------\n")
                .append("manifest.json lists each file with its SHA-256. You can verify a file with:\n\n")
                .append("    shasum -a 256 data/<file>.ndjson\n\n")
                .append("The SHA-256 of manifest.json itself is:\n\n    ")
                .append(HexFormat.of().formatHex(manifestHash)).append("\n\n")
                .append("We store that value against your export request, so you can ask us for it and\n")
                .append("compare. Be clear about what this proves and what it does not: it shows the\n")
                .append("archive has not been altered since we built it. It cannot show the archive is\n")
                .append("complete, because we produced both the files and the checksums.\n\n");

        if (omissions.isEmpty()) {
            text.append("Not included\n------------\nNothing was deliberately left out of this archive.\n\n");
        } else {
            text.append("Not included\n------------\n")
                    .append("We hold the following and it is not in this archive:\n\n");
            for (Omission omission : omissions) {
                text.append("  * ").append(omission.what()).append('\n')
                        .append("    Why: ").append(omission.why()).append('\n');
            }
            text.append('\n');
        }

        text.append("Other people's data\n-------------------\n")
                .append("This archive is about you. Where a record names somebody else — who replied to\n")
                .append("you, who is in a conversation with you — it names them by identifier and,\n")
                .append("where the product would already show it to you, by handle. It does not contain\n")
                .append("their profile, their settings or their private data.\n\n");

        text.append("This archive expires\n--------------------\n")
                .append("The download link stops working ")
                .append(DataRequestEntity.EXPORT_AVAILABILITY.toDays())
                .append(" days after the export was produced, and the\n")
                .append("archive is then deleted from our storage. This is deliberate: a complete copy of\n")
                .append("your account is the single most sensitive object we hold about you, so we keep it\n")
                .append("for as little time as possible. Ask again whenever you need another.\n");

        return text.toString();
    }

    // ------------------------------------------------------------------ zip plumbing

    private void writeEntry(ZipOutputStream zip, String name, byte[] bytes) throws IOException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(bytes);
        zip.closeEntry();
    }

    private void writeEntry(ZipOutputStream zip, String name, Path file) throws IOException {
        zip.putNextEntry(new ZipEntry(name));
        Files.copy(file, zip);
        zip.closeEntry();
    }

    private static String escape(String value) {
        if (value == null) {
            return "";
        }
        return value.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    private static byte[] sha256(byte[] bytes) {
        return digest().digest(bytes);
    }

    private static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required and absent", e);
        }
    }

    // ------------------------------------------------------------------ types

    /** One dataset being written. Streams to its own file, hashing as it goes. */
    private final class FileDataset implements AccountExport.Dataset {

        private final String name;
        private final String title;
        private final String description;
        private final Path file;
        private final MessageDigest sha = digest();
        private final DigestOutputStream out;

        private long rows;
        private long bytes;

        private FileDataset(String name, String title, String description, Path file) {
            this.name = name;
            this.title = title;
            this.description = description;
            this.file = file;
            try {
                this.out = new DigestOutputStream(
                        new BufferedOutputStream(Files.newOutputStream(file)), sha);
            } catch (IOException e) {
                throw new UncheckedIOException("Cannot open export dataset " + name, e);
            }
        }

        @Override
        public void row(Map<String, ?> row) {
            byte[] line;
            try {
                Map<String, Object> normalised = new LinkedHashMap<>();
                row.forEach((key, value) -> normalised.put(key, normalise(value)));
                line = json.writeValueAsBytes(normalised);
            } catch (JsonProcessingException e) {
                throw new IllegalStateException("Cannot serialise a row of " + name, e);
            }

            bytesWritten += line.length + 1;
            if (bytesWritten > maxBytes) {
                // Refused rather than truncated. Handing somebody a silently shortened copy of their account
                // is the one outcome worse than telling them the export failed, because they have no way to
                // know a dataset stops early — and would reasonably conclude the missing part never existed.
                throw new ExportTooLargeException(
                        "Export exceeded the %d byte ceiling while writing %s".formatted(maxBytes, name));
            }

            try {
                out.write(line);
                out.write('\n');
            } catch (IOException e) {
                throw new UncheckedIOException("Cannot write a row of " + name, e);
            }
            rows++;
            bytes += line.length + 1;
        }

        @Override
        public long rowCount() {
            return rows;
        }

        private DatasetFile finish() {
            try {
                out.close();
            } catch (IOException e) {
                throw new UncheckedIOException("Cannot close export dataset " + name, e);
            }
            return new DatasetFile(name, title, description, file, rows, bytes, sha.digest());
        }
    }

    /**
     * Turns a JDBC value into something a person can read.
     *
     * <p>Four cases carry the weight. A {@code jsonb} column arrives as a {@code PGobject} whose {@code toString}
     * is JSON, and serialising it as a string would nest an escaped JSON document inside a JSON field —
     * technically correct and unusable. A {@code text[]} arrives as a {@code java.sql.Array} and would otherwise
     * serialise as an opaque object reference. Timestamps become ISO-8601 rather than epoch millis, because the
     * audience is a person. And {@code byte[]} becomes base64, since the alternative is an array of 32 signed
     * integers.
     */
    private Object normalise(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof RawJson raw) {
            try {
                return json.readTree(raw.value());
            } catch (JsonProcessingException e) {
                // Handed over as text rather than failing the whole export over one unparseable cell. The person
                // still receives the content; it is simply a string instead of a nested object.
                log.warn("Export could not parse a json value; exporting it as text");
                return raw.value();
            }
        }
        if (value instanceof Array array) {
            try {
                Object[] elements = (Object[]) array.getArray();
                List<Object> list = new ArrayList<>(elements.length);
                for (Object element : elements) {
                    list.add(normalise(element));
                }
                return list;
            } catch (SQLException e) {
                throw new IllegalStateException("Cannot read a SQL array for export", e);
            }
        }
        if (value instanceof Timestamp timestamp) {
            return timestamp.toInstant().toString();
        }
        if (value instanceof java.sql.Date date) {
            return date.toLocalDate().toString();
        }
        if (value instanceof Temporal || value instanceof UUID) {
            return value.toString();
        }
        if (value instanceof byte[] bytes) {
            return Base64.getEncoder().encodeToString(bytes);
        }
        return value;
    }

    private record DatasetFile(String name, String title, String description, Path file,
                               long rows, long bytes, byte[] sha256) {
    }

    private record Omission(String what, String why) {
    }

    /**
     * @param manifestSha256 goes onto the request row, so the person can be told what it was
     */
    record Built(Path archive, byte[] manifestSha256, long sizeBytes, long totalRows,
                 int datasetCount, int omissionCount) {
    }

    /** Thrown when an account is larger than the configured archive ceiling. */
    static final class ExportTooLargeException extends RuntimeException {
        ExportTooLargeException(String message) {
            super(message);
        }
    }
}
