#!/usr/bin/env python3
"""Offline gate for a previously signed and exported flattened image."""
import argparse, json, tarfile
p=argparse.ArgumentParser()
p.add_argument("image",choices=["java","node"])
p.add_argument("architecture",choices=["amd64","arm64"])
p.add_argument("archive")
p.add_argument("config")
a=p.parse_args()
with open(a.config) as f:
    config=json.load(f)
if config.get("architecture") != a.architecture or config.get("os") != "linux":
    raise SystemExit("unexpected OS or architecture")
if config.get("config",{}).get("User","").split(":")[0] != "65532":
    raise SystemExit("image must run nonroot as uid 65532")
entries={}
forbidden={"sh","bash","dash","ash","zsh","env","busybox"}
with tarfile.open(a.archive, "r:*") as t:
    for m in t:
        n=m.name.removeprefix("./").lstrip("/")
        parts=n.split("/")
        if (len(parts)==2 and parts[0] in ("bin","sbin") or len(parts)==3 and parts[:2] in (["usr","bin"],["usr","sbin"])) and parts[-1] in forbidden:
            raise SystemExit("default runtime shell/launcher is present")
        pkgpath=n.removeprefix("var/lib/dpkg/status.d/")
        if n!="var/lib/dpkg/status" and not (pkgpath!=n and pkgpath in ("libc6","libc-bin","libc6:amd64","libc6:arm64","libc-bin:amd64","libc-bin:arm64")):
            continue
        if not m.isfile() or m.size>4*1024*1024:
            raise SystemExit("invalid package manifest")
        raw=t.extractfile(m).read().decode("utf-8")
        for para in raw.split("\n\n"):
            fields={k:v for l in para.splitlines() if not l.startswith((" ","\t")) and ": " in l for k,v in [l.split(": ",1)]}
            package=fields.get("Package")
            if package in ("libc6","libc-bin"):
                if package in entries:
                    raise SystemExit("duplicate required package projection")
                if fields.get("Status","install ok installed")!="install ok installed":
                    raise SystemExit("package is not installed")
                entries[package]=fields.get("Version")
if "libc6" not in entries or (a.image=="java" and "libc-bin" not in entries):
    raise SystemExit("required package missing from exact image")
if any(x!="2.41-12+deb13u6" for x in entries.values()):
    raise SystemExit("package version differs from currently qualified Debian fix")
print(a.image, config.get("architecture","unknown"), entries)
