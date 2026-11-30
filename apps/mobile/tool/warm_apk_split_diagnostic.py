"""Same-job CI diagnosis only: fixed unsigned-for-delivery archive numbers, no extracts."""
import json
import os
from pathlib import Path
import re
import stat
import sys
from zipfile import BadZipFile, LargeZipFile, ZipFile

ABIS = ('armeabi-v7a', 'arm64-v8a', 'x86_64')
SPLITS = {f'app-{abi}-release.apk' for abi in ABIS}
MAX_BYTES = 40 * 1024 * 1024
FILE_CAP = 512 * 1024 * 1024
OUT = Path('build/app/outputs/flutter-apk')


def need(check):
    if not check:
        raise ValueError()


def inspect(dst, abis):
    """Check actual archive ABI entries, sizes only; never read entry bodies."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(dst, flags), 'rb') as f:
        info = os.fstat(f.fileno())
        need(stat.S_ISREG(info.st_mode) and 0 < info.st_size < FILE_CAP)
        with ZipFile(f) as z:
            seen = set()
            libs = set()
            engines = set()
            for e in z.infolist():
                name = e.filename
                need(name and name not in seen and not name.startswith('/') and '\\' not in name and
                     '..' not in name.split('/') and 0 <= e.compress_size <= info.st_size)
                seen.add(name)
                if not e.is_dir() and name.startswith('lib/'):
                    native = re.fullmatch(r'lib/([^/]+)/([^/]+)', name)
                    need(native is not None and e.file_size > 0)
                    libs.add(native[1])
                    if native[2] in ('libapp.so', 'libflutter.so'):
                        engines.add((native[1], native[2]))
            need('AndroidManifest.xml' in seen and any(re.fullmatch(r'classes[0-9]*\.dex', n) for n in seen))
            need(libs == set(abis) and
                 engines == {(a, n) for a in abis for n in ('libapp.so', 'libflutter.so')})
        after = os.fstat(f.fileno())
        need((after.st_size, after.st_mtime_ns, after.st_ctime_ns) ==
             (info.st_size, info.st_mtime_ns, info.st_ctime_ns))
    return info.st_size


def preflight(out, maximum=MAX_BYTES):
    need(out.is_dir() and out.absolute() == out.resolve())
    need(not any(out.glob('app-*-release.apk')))
    measured = inspect(out/'app-release.apk', ABIS)
    need(measured > maximum)
    return measured


def splits(out):
    need(out.is_dir() and out.absolute() == out.resolve())
    need({p.name for p in out.glob('app-*-release.apk')} == SPLITS)
    return {abi: inspect(out/f'app-{abi}-release.apk', (abi,)) for abi in ABIS}


def main(args):
    need(len(args) in (1, 2) and args[0] in ('before', 'after'))
    out = Path.cwd()/OUT
    if args == ['before']:
        print(preflight(out))
    else:
        phase, raw = args
        need(phase == 'after' and re.fullmatch(r'[1-9][0-9]{0,8}', raw))
        size = int(raw)
        need(MAX_BYTES < size < FILE_CAP)
        sizes = splits(out)
        print('Universal release remained over its 40 MiB budget (unchanged failure).')
        print(f'Original measured universal APK: {size} bytes')
        for abi, amount in sizes.items():
            print(f'Local release split {abi}: {amount} bytes')
        print('Split measurements are local archive sizes, not app-store download or device-install evidence.')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, TypeError, KeyError, NotImplementedError, BadZipFile, LargeZipFile):
        sys.exit('Warm Android archive diagnosis refused.')
