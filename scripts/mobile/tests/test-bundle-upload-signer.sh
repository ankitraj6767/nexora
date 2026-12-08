#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Only locally-created fixture keys; never read release inputs.
export TEST_KEY_PASSWORD
TEST_KEY_PASSWORD="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
for alias in expected other; do
  keytool -genkeypair -alias "$alias" -keyalg RSA -keysize 2048 -validity 2 \
    -dname "CN=Nexora Synthetic $alias" -storetype PKCS12 \
    -keystore "$tmp/synthetic.p12" -storepass:env TEST_KEY_PASSWORD -noprompt >/dev/null 2>&1
done
keytool -exportcert -alias expected -keystore "$tmp/synthetic.p12" \
  -storepass:env TEST_KEY_PASSWORD >"$tmp/expected.der" 2>/dev/null
keytool -exportcert -alias other -keystore "$tmp/synthetic.p12" \
  -storepass:env TEST_KEY_PASSWORD >"$tmp/other.der" 2>/dev/null
python3 - "$tmp" <<'PY'
from pathlib import Path
from zipfile import ZipFile
import sys
p=Path(sys.argv[1])
payload = {
    'BundleConfig.pb': 'synthetic config',
    'base/manifest/AndroidManifest.xml': 'synthetic manifest',
    'base/dex/classes.dex': 'synthetic bytecode',
    'META-INF/services/NexoraFixture': 'synthetic service',
}
for name, entries in {
    'unsigned': payload,
    'ordinary-archive': {'fixture/readme.txt': 'synthetic signed archive'},
    'no-manifest': {k:v for k,v in payload.items() if k != 'base/manifest/AndroidManifest.xml'},
    'no-base-dex': {k:v for k,v in payload.items() if k != 'base/dex/classes.dex'},
    'empty-config': {**payload, 'BundleConfig.pb': ''},
}.items():
    with ZipFile(p/f'{name}.aab','w') as z:
        for path, contents in entries.items():
            z.writestr(path, contents)
with ZipFile(p/'empty.aab','w') as z:
    z.writestr('META-INF/MANIFEST.MF','Manifest-Version: 1.0\r\n\r\n')
PY
sign() { java "$root/FixtureSigner.java" "$tmp/synthetic.p12" "$1" "$tmp/$2.aab" "$tmp/$3.aab"; }
sign expected unsigned valid
sign other unsigned wrong-signer
sign other valid two-signers
for name in ordinary-archive no-manifest no-base-dex empty-config; do
  sign expected "$name" "signed-$name"
done
python3 - "$tmp" <<'PY'
from pathlib import Path
from zipfile import ZipFile
from shutil import copyfile
import sys,warnings
p=Path(sys.argv[1])
for n,path in [
    ('unsigned-extra','base/assets/additional.bin'),
    ('nested-metadata-lookalike','META-INF/child/lookalike.SF'),
    ('duplicate','base/dex/classes.dex'),
]:
    copyfile(p/'valid.aab',p/f'{n}.aab')
    with warnings.catch_warnings(), ZipFile(p/f'{n}.aab','a') as z:
        warnings.simplefilter('ignore',UserWarning)
        z.writestr(path,'synthetic extra')
with ZipFile(p/'valid.aab') as src, ZipFile(p/'tampered.aab','w') as out:
    for entry in src.infolist():
        out.writestr(entry, b'changed bytes' if entry.filename=='base/dex/classes.dex' else src.read(entry))
PY
cat "$tmp/expected.der" "$tmp/other.der" >"$tmp/both.der"
printf 'not a certificate' >"$tmp/invalid.der"
run() { java "$root/../VerifyBundleUploadSigner.java" "$tmp/$1.aab" <"$tmp/$2.der"; }
run valid expected
for pair in 'unsigned expected' 'wrong-signer expected' 'two-signers expected' 'unsigned-extra expected' 'nested-metadata-lookalike expected' 'duplicate expected' 'tampered expected' 'empty expected' 'valid other' 'valid both' 'valid invalid'; do
  read -r archive cert <<< "$pair"
  if run "$archive" "$cert" >"$tmp/check.log" 2>&1; then
    printf 'Incorrect acceptance: %s / %s\n' "$archive" "$cert" >&2
    exit 1
  fi
  grep -Eq 'SecurityException|CertificateException|IllegalArgumentException' "$tmp/check.log"
  printf 'Rejected %s / %s\n' "$archive" "$cert"
done

for name in ordinary-archive no-manifest no-base-dex empty-config; do
  if run "signed-$name" expected >"$tmp/check.log" 2>&1; then
    printf 'Incorrect acceptance of a correctly signed but incomplete bundle: %s\n' "$name" >&2
    exit 1
  fi
  grep -Fq 'Missing nonempty signed bundle entries' "$tmp/check.log"
  printf 'Rejected correctly signed but incomplete %s\n' "$name"
done
