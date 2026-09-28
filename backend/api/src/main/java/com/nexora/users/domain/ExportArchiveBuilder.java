package com.nexora.users.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.platform.persistence.RawJson;
import com.nexora.platform.account.AccountExport;
import com.nexora.users.api.ExportFileSink;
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
 * Builds one export archive on disk — one or more numbered parts, each a ZIP with its own manifest.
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
final class ExportArchiveBuilder implements AccountExport.Sink, ExportFileSink, AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(ExportArchiveBuilder.class);

    /**
     * Schema version of the archive layout. Bumped when a reader would need to behave differently.
     *
     * <p>2: a manifest describes one <em>part</em> ({@code part}, {@code partCount}), lists only the datasets and
     * files in that part, and carries a {@code files} array mapping each file's id (for media, the asset id) to its
     * path. A single-part archive is laid out exactly as before, plus those fields.
     */
    static final int ARCHIVE_SCHEMA_VERSION = 2;

    private static final String DATA_DIR = "data/";
    private static final String FILES_DIR = "files/";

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
    private final long maxPartBytes;
    private final long maxFileBytes;

    private final List<DatasetFile> datasets = new ArrayList<>();
    private final List<Omission> omissions = new ArrayList<>();
    private final List<PendingFile> files = new ArrayList<>();

    private FileDataset open;
    private long bytesWritten;
    private long fileBytesPlanned;

    /** A single-part archive with no file ceiling, as the builder was before parts existed. */
    ExportArchiveBuilder(Path workDir, UUID requestId, UUID userId, String productName,
                         Instant generatedAt, long maxBytes) {
        this(workDir, requestId, userId, productName, generatedAt, maxBytes, Long.MAX_VALUE, Long.MAX_VALUE);
    }

    /**
     * @param maxBytes     ceiling on the NDJSON written across all datasets — the ceiling the archive always had
     * @param maxPartBytes the size one part is planned to stay under; the archive is split into parts past it
     * @param maxFileBytes ceiling on the declared size of every registered file together
     */
    ExportArchiveBuilder(Path workDir, UUID requestId, UUID userId, String productName,
                         Instant generatedAt, long maxBytes, long maxPartBytes, long maxFileBytes) {
        this.workDir = workDir;
        this.requestId = requestId;
        this.userId = userId;
        this.productName = productName;
        this.generatedAt = generatedAt;
        this.maxBytes = maxBytes;
        this.maxPartBytes = maxPartBytes;
        this.maxFileBytes = maxFileBytes;
    }

    // ------------------------------------------------------------------ Sink

    @Override
    public AccountExport.Dataset dataset(String name, String title, String description) {
        if (!name.matches("[a-z][a-z0-9_]{0,62}")) {
            // Straight into a file name inside a ZIP, so anything other than a plain name is a path-traversal
            // question nobody should have to think about again.
            throw new IllegalArgumentException("Dataset name must be a plain lower-case name: " + name);
        }
        boolean duplicate = datasets.stream().anyMatch(d -> d.name().equals(name))
                || (open != null && open.name.equals(name));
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

    /**
     * Registers a binary file. Nothing is fetched here — see {@link ExportFileSink} — so this is cheap inside the
     * participants' read-only transaction; the ceiling on the total is enforced now, on the declared sizes, so an
     * account over it is refused before a byte moves.
     */
    @Override
    public void file(String kind, String id, String fileName, String contentType, long declaredBytes,
                     FileSource source) {
        if (kind == null || !kind.matches("[a-z][a-z0-9_]{0,30}")) {
            throw new IllegalArgumentException("File kind must be a plain lower-case name: " + kind);
        }
        if (fileName == null || !fileName.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,127}") || fileName.contains("..")) {
            // A ZIP entry name; the same path-traversal rule as a dataset name.
            throw new IllegalArgumentException("File name must be a plain name: " + fileName);
        }
        if (id == null || id.isBlank() || id.length() > 128) {
            throw new IllegalArgumentException("A file needs an id for the manifest");
        }
        String path = FILES_DIR + kind + "/" + fileName;
        if (files.stream().anyMatch(f -> f.path().equals(path))) {
            throw new IllegalStateException("File " + path + " has already been registered");
        }
        // Unknown size: fetched under the part ceiling and planned as a whole part, so it can never push a part over.
        long ceiling = declaredBytes > 0 ? declaredBytes : maxPartBytes;
        fileBytesPlanned += ceiling;
        if (fileBytesPlanned > maxFileBytes) {
            throw new ExportTooLargeException(
                    "Export files exceeded the %d byte ceiling at %s".formatted(maxFileBytes, path));
        }
        files.add(new PendingFile(files.size(), kind, id, path, contentType, ceiling, source));
    }

    // ------------------------------------------------------------------ assembly

    /** Receives each finished part; the builder deletes the part's ZIP as soon as this returns. */
    @FunctionalInterface
    interface PartConsumer {
        void accept(BuiltPart part);
    }

    /**
     * Finishes every dataset, plans the parts, and assembles them one at a time: fetch the part's files, write its
     * manifest, index and README, assemble its ZIP, hand it to {@code consumer}, delete it.
     *
     * <h2>Planned up front, assembled one at a time</h2>
     * Entries are packed in order — datasets first, then files — into parts that stay under the part size on the
     * sizes known before anything is fetched, so every manifest can say "part 2 of 3". An entry larger than a part on
     * its own gets a part to itself rather than being split: a half of a photograph is not a file. Only one part's
     * files and one ZIP are on disk at a time, so the temporary space an export needs is bounded by the part size and
     * not by the account.
     *
     * <p>A single-part export is laid out exactly as before: {@code README.txt}, {@code index.html},
     * {@code manifest.json}, {@code data/}, and now {@code files/}.
     *
     * @return what was produced; the ZIPs themselves are gone by the time this returns
     */
    Built build(PartConsumer consumer) {
        closeOpenDataset();

        List<PartPlan> plan = plan();
        int count = plan.size();
        List<BuiltPart> built = new ArrayList<>(count);
        for (int index = 0; index < count; index++) {
            BuiltPart part = assemble(plan.get(index), index + 1, count);
            try {
                consumer.accept(part);
            } finally {
                deleteQuietly(part.archive());
            }
            built.add(part);
        }

        long totalBytes = built.stream().mapToLong(BuiltPart::sizeBytes).sum();
        log.info("Export {} assembled: {} part(s), {} dataset(s), {} row(s), {} file(s), {} byte(s) compressed",
                requestId, count, datasets.size(), totalRows(), files.size(), totalBytes);
        return new Built(List.copyOf(built), totalBytes, totalRows(), datasets.size(), omissions.size(),
                files.size());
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

    /** Greedy, in order. Always at least one part, so an empty account still gets its README and manifest. */
    private List<PartPlan> plan() {
        List<PartPlan> parts = new ArrayList<>();
        PartPlan current = new PartPlan();
        for (DatasetFile dataset : datasets) {
            if (!current.isEmpty() && current.bytes + dataset.bytes() > maxPartBytes) {
                parts.add(current);
                current = new PartPlan();
            }
            current.datasets.add(dataset);
            current.bytes += dataset.bytes();
        }
        for (PendingFile file : files) {
            if (!current.isEmpty() && current.bytes + file.ceiling() > maxPartBytes) {
                parts.add(current);
                current = new PartPlan();
            }
            current.files.add(file);
            current.bytes += file.ceiling();
        }
        parts.add(current);
        return parts;
    }

    private BuiltPart assemble(PartPlan plan, int number, int count) {
        Path partDir;
        try {
            partDir = Files.createTempDirectory(workDir, "part-" + number + "-");
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot create a directory for export part " + number, e);
        }
        try {
            List<FetchedFile> fetched = new ArrayList<>(plan.files.size());
            for (PendingFile file : plan.files) {
                fetched.add(fetch(file, partDir));
            }
            Part part = new Part(number, count, List.copyOf(plan.datasets), List.copyOf(fetched));

            // The manifest is built before the ZIP so its own bytes can be hashed once and written once.
            byte[] manifest = manifestBytes(part);
            byte[] manifestHash = sha256(manifest);
            byte[] index = indexHtml(part).getBytes(StandardCharsets.UTF_8);
            byte[] readme = readme(part, manifestHash).getBytes(StandardCharsets.UTF_8);

            Path archive = workDir.resolve(count == 1 ? "export.zip" : "export-part-%03d.zip".formatted(number));
            try (OutputStream out = new BufferedOutputStream(Files.newOutputStream(archive));
                 ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
                // README first, so a person unzipping into a file listing sees the explanation at the top.
                writeEntry(zip, "README.txt", readme);
                writeEntry(zip, "index.html", index);
                writeEntry(zip, "manifest.json", manifest);
                for (DatasetFile dataset : part.datasets()) {
                    writeEntry(zip, DATA_DIR + dataset.name() + ".ndjson", dataset.file());
                }
                for (FetchedFile file : part.files()) {
                    if (file.local() != null) {
                        writeEntry(zip, file.pending().path(), file.local());
                        // Gone as soon as it is in the ZIP, so a part's files are never on disk twice over.
                        deleteQuietly(file.local());
                    }
                }
            } catch (IOException e) {
                throw new UncheckedIOException("Failed to assemble export part " + number, e);
            }
            return new BuiltPart(number, count, archive, manifestHash, sizeOf(archive),
                    part.datasets().size(), part.files().size());
        } finally {
            deleteRecursively(partDir);
        }
    }

    /**
     * Streams one file to disk and hashes it.
     *
     * <p>An object that is absent (or larger than its recorded size) is listed in the manifest as {@code unavailable}
     * rather than failing the export: it is permanent, and an export that can never finish is worse than one that says
     * exactly which file it could not read. Anything else — a storage outage — propagates, and the export is retried.
     */
    private FetchedFile fetch(PendingFile file, Path partDir) {
        Path target = partDir.resolve(file.ordinal() + ".bin");
        try {
            file.source().copyTo(target, file.ceiling());
        } catch (IllegalStateException e) {
            log.warn("Export {}: file {} could not be read and is listed as unavailable: {}",
                    requestId, file.path(), e.getMessage());
            deleteQuietly(target);
            return new FetchedFile(file, null, 0, null);
        }
        return new FetchedFile(file, target, sizeOf(target), sha256(target));
    }

    // ------------------------------------------------------------------ manifest, index, readme

    private byte[] manifestBytes(Part part) {
        ObjectNode root = json.createObjectNode();
        root.put("schemaVersion", ARCHIVE_SCHEMA_VERSION);
        root.put("product", productName);
        root.put("exportId", requestId.toString());
        root.put("accountId", userId.toString());
        root.put("generatedAt", generatedAt.toString());
        root.put("part", part.number());
        root.put("partCount", part.count());
        root.put("totalRows", totalRows());

        var datasetArray = root.putArray("datasets");
        for (DatasetFile dataset : part.datasets()) {
            ObjectNode node = datasetArray.addObject();
            node.put("name", dataset.name());
            node.put("title", dataset.title());
            node.put("description", dataset.description());
            node.put("file", DATA_DIR + dataset.name() + ".ndjson");
            node.put("rowCount", dataset.rows());
            node.put("bytes", dataset.bytes());
            node.put("sha256", HexFormat.of().formatHex(dataset.sha256()));
        }

        var fileArray = root.putArray("files");
        for (FetchedFile file : part.files()) {
            ObjectNode node = fileArray.addObject();
            node.put("id", file.pending().id());
            node.put("kind", file.pending().kind());
            node.put("file", file.pending().path());
            node.put("contentType", file.pending().contentType());
            if (file.local() == null) {
                node.put("status", "unavailable");
            } else {
                node.put("status", "included");
                node.put("bytes", file.bytes());
                node.put("sha256", HexFormat.of().formatHex(file.sha256()));
            }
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
     * A single self-contained page listing what is in this part.
     *
     * <p>Self-contained deliberately: no stylesheet, no script, no external reference. An archive is downloaded
     * once and opened possibly years later, and a page that needs to fetch anything is a page that renders
     * broken the moment we change a URL. It is also opened from {@code file://}, where a fetch would be blocked
     * anyway.
     */
    private String indexHtml(Part part) {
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
                .append("</code> &middot; generated ").append(generatedAt);
        if (part.count() > 1) {
            html.append(" &middot; part ").append(part.number()).append(" of ").append(part.count());
        }
        html.append(" &middot; ").append(part.datasets().size()).append(" data file(s), ")
                .append(part.files().size()).append(" media file(s)</p>\n");

        if (part.count() > 1) {
            html.append("<p>Your export is split into ").append(part.count())
                    .append(" parts. Each part lists only what it contains; download every part to have ")
                    .append("everything.</p>\n");
        }

        if (!part.datasets().isEmpty()) {
            html.append("<table>\n<thead><tr><th>File</th><th>What it contains</th>")
                    .append("<th>Records</th></tr></thead>\n<tbody>\n");
            for (DatasetFile dataset : part.datasets()) {
                html.append("<tr><td><a href=\"").append(DATA_DIR).append(escape(dataset.name()))
                        .append(".ndjson\">").append(escape(dataset.title())).append("</a><br>")
                        .append("<code>").append(DATA_DIR).append(escape(dataset.name()))
                        .append(".ndjson</code></td><td>")
                        .append(escape(dataset.description())).append("</td><td class=\"num\">")
                        .append(dataset.rows()).append("</td></tr>\n");
            }
            html.append("</tbody>\n</table>\n");
        }

        if (!part.files().isEmpty()) {
            html.append("<h2>Files</h2>\n<table>\n<thead><tr><th>File</th><th>Id</th>")
                    .append("<th>Type</th></tr></thead>\n<tbody>\n");
            for (FetchedFile file : part.files()) {
                html.append("<tr><td>");
                if (file.local() == null) {
                    html.append("<code>").append(escape(file.pending().path())).append("</code> (could not be read)");
                } else {
                    html.append("<a href=\"").append(escape(file.pending().path())).append("\"><code>")
                            .append(escape(file.pending().path())).append("</code></a>");
                }
                html.append("</td><td><code>").append(escape(file.pending().id())).append("</code></td><td>")
                        .append(escape(file.pending().contentType())).append("</td></tr>\n");
            }
            html.append("</tbody>\n</table>\n");
        }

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
                .append("<code>manifest.json</code> lists every file in this part with its SHA-256 checksum, ")
                .append("and maps each media file to the id it has in the data files.</p>\n")
                .append("</body>\n</html>\n");
        return html.toString();
    }

    private String readme(Part part, byte[] manifestHash) {
        StringBuilder text = new StringBuilder(2048);
        text.append(productName).append(" — your data\n")
                .append("=".repeat(productName.length() + 14)).append("\n\n")
                .append("Export ID:   ").append(requestId).append('\n')
                .append("Account ID:  ").append(userId).append('\n')
                .append("Generated:   ").append(generatedAt).append('\n');
        if (part.count() > 1) {
            text.append("Part:        ").append(part.number()).append(" of ").append(part.count()).append('\n');
        }
        text.append("Files:       ").append(part.datasets().size()).append('\n')
                .append("Media files: ").append(part.files().size()).append('\n')
                .append("Records:     ").append(totalRows()).append(part.count() > 1 ? " (all parts)" : "")
                .append("\n\n")
                .append("Open index.html for a readable list of everything in this archive.\n\n");

        if (part.count() > 1) {
            text.append("This export is in parts\n-----------------------\n")
                    .append("Your account's data did not fit in one archive, so it is split into ")
                    .append(part.count()).append(" parts.\n")
                    .append("Each part has its own manifest.json listing only what that part contains.\n")
                    .append("Download every part to have everything.\n\n");
        }

        text.append("Format\n------\n")
                .append("Every file under data/ is NDJSON: one JSON object per line, UTF-8. Timestamps are\n")
                .append("ISO-8601 in UTC. Identifiers are the same UUIDs the product uses internally, so a\n")
                .append("reference from one file to another can be followed.\n\n")
                .append("Files under files/ are the originals we hold, named by their id. manifest.json maps\n")
                .append("each id to its file, so a row in data/media_uploads.ndjson can be matched to its\n")
                .append("picture.\n\n");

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

    private static byte[] sha256(Path file) {
        MessageDigest sha = digest();
        try (var in = new java.security.DigestInputStream(
                new java.io.BufferedInputStream(Files.newInputStream(file)), sha)) {
            in.transferTo(OutputStream.nullOutputStream());
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot hash export file " + file.getFileName(), e);
        }
        return sha.digest();
    }

    private static long sizeOf(Path file) {
        try {
            return Files.size(file);
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to size " + file.getFileName(), e);
        }
    }

    private static void deleteQuietly(Path file) {
        if (file == null) {
            return;
        }
        try {
            Files.deleteIfExists(file);
        } catch (IOException e) {
            log.warn("Could not delete export temporary file {}", file.getFileName(), e);
        }
    }

    private static void deleteRecursively(Path directory) {
        if (directory == null || !Files.exists(directory)) {
            return;
        }
        try (java.util.stream.Stream<Path> walk = Files.walk(directory)) {
            walk.sorted(java.util.Comparator.reverseOrder()).forEach(ExportArchiveBuilder::deleteQuietly);
        } catch (IOException e) {
            log.warn("Could not clean export part directory {}", directory.getFileName(), e);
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
    /** One registered file, before it is fetched. {@code ceiling} is both its planned size and its fetch limit. */
    private record PendingFile(int ordinal, String kind, String id, String path, String contentType, long ceiling,
                               FileSource source) {
    }

    /** A fetched file; {@code local} is null when it could not be read. */
    private record FetchedFile(PendingFile pending, Path local, long bytes, byte[] sha256) {
    }

    /** What one part will hold. */
    private static final class PartPlan {
        private final List<DatasetFile> datasets = new ArrayList<>();
        private final List<PendingFile> files = new ArrayList<>();
        private long bytes;

        private boolean isEmpty() {
            return datasets.isEmpty() && files.isEmpty();
        }
    }

    /** One part being written. */
    private record Part(int number, int count, List<DatasetFile> datasets, List<FetchedFile> files) {
    }

    /**
     * One finished part. {@code archive} exists only while the {@link PartConsumer} runs.
     *
     * @param manifestSha256 SHA-256 of this part's {@code manifest.json}, stored against the part
     */
    record BuiltPart(int number, int count, Path archive, byte[] manifestSha256, long sizeBytes,
                     int datasetCount, int fileCount) {
    }

    /**
     * @param parts     every part, in order; there is always at least one
     * @param sizeBytes compressed bytes across all parts
     */
    record Built(List<BuiltPart> parts, long sizeBytes, long totalRows, int datasetCount, int omissionCount,
                 int fileCount) {

        /** Part 1's manifest hash: the value the request row has always carried. */
        byte[] manifestSha256() {
            return parts.get(0).manifestSha256();
        }
    }

    /** Thrown when an account is larger than a configured ceiling. */
    static final class ExportTooLargeException extends RuntimeException {
        ExportTooLargeException(String message) {
            super(message);
        }
    }
}
