import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.cert.CertificateFactory;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.jar.JarFile;

// Takes the selected upload alias public certificate on stdin. Never reads a private key.
class VerifyBundleUploadSigner {
    // Minimum structure of this Android app (not a full bundletool validation).
    private static final Set<String> REQUIRED_RELEASE_ENTRIES = Set.of(
        "BundleConfig.pb", "base/manifest/AndroidManifest.xml", "base/dex/classes.dex");

    public static void main(String[] args) throws Exception {
        if (args.length != 1) throw new IllegalArgumentException("Expected one signed bundle path");
        var certs = CertificateFactory.getInstance("X.509").generateCertificates(System.in);
        if (certs.size() != 1) throw new IllegalArgumentException("Expected one upload certificate");
        var expected = sha256(certs.iterator().next().getEncoded());
        int payloadCount = 0;
        Set<String> seen = new HashSet<>();
        var missingRequired = new HashSet<>(REQUIRED_RELEASE_ENTRIES);
        try (var bundle = new JarFile(Path.of(args[0]).toFile(), true)) {
            var entries = bundle.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                if (!seen.add(entry.getName())) throw new SecurityException("Duplicate bundle entry");
                if (entry.isDirectory() || isSignatureMetadata(entry.getName())) continue;
                long payloadBytes;
                try (InputStream stream = bundle.getInputStream(entry)) {
                    payloadBytes = stream.transferTo(OutputStream.nullOutputStream());
                }
                // The JDK exposes the verified signers only after reaching the end of the entry.
                var signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1) {
                    throw new SecurityException("Each payload entry must have exactly one verified signer");
                }
                var chain = signers[0].getSignerCertPath().getCertificates();
                if (chain.isEmpty() || !MessageDigest.isEqual(expected, sha256(chain.get(0).getEncoded()))) {
                    throw new SecurityException("Bundle signer does not match the configured upload key");
                }
                if (payloadBytes > 0) missingRequired.remove(entry.getName());
                payloadCount++;
            }
        }
        if (payloadCount == 0) throw new SecurityException("Bundle contained no signed payload");
        if (!missingRequired.isEmpty()) {
            throw new SecurityException("Missing nonempty signed bundle entries");
        }
        System.out.println("Bundle payload and required entries verified against the configured upload certificate.");
    }

    private static byte[] sha256(byte[] value) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(value);
    }

    private static boolean isSignatureMetadata(String path) {
        String n = path.toUpperCase(Locale.ROOT);
        if (!n.startsWith("META-INF/")) return false;
        String leaf = n.substring("META-INF/".length());
        return !leaf.contains("/") && (leaf.equals("MANIFEST.MF") || leaf.endsWith(".SF")
            || leaf.endsWith(".RSA") || leaf.endsWith(".DSA") || leaf.endsWith(".EC") || leaf.startsWith("SIG-"));
    }
}
