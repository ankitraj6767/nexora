import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.util.zip.ZipFile;
import jdk.security.jarsigner.JarSigner;
class FixtureSigner {
    public static void main(String[] args) throws Exception {
        char[] pw = System.getenv("TEST_KEY_PASSWORD").toCharArray();
        var store = KeyStore.getInstance("PKCS12");
        try (var in = Files.newInputStream(Path.of(args[0]))) { store.load(in, pw); }
        var key = (KeyStore.PrivateKeyEntry) store.getEntry(args[1], new KeyStore.PasswordProtection(pw));
        try (var zip = new ZipFile(args[2]); var out = Files.newOutputStream(Path.of(args[3]))) {
            new JarSigner.Builder(key).signerName(args[1]).build().sign(zip, out);
        }
    }
}
