#!/usr/bin/env python3
"""Bind both verification processes to artifacts from the current Maven reactor."""

import hashlib
import os
from pathlib import Path
import re
import zipfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def only_file(pattern, root):
    matches = list(root.glob(pattern))
    require(
        len(matches) == 1
        and matches[0].is_file()
        and matches[0].resolve() == matches[0],
        f"Expected one regular reactor file for {pattern}",
    )
    return matches[0]


def fingerprint(stream):
    digest = hashlib.sha256()
    for piece in iter(lambda: stream.read(1 << 20), b""):
        digest.update(piece)
    return digest.digest()


def verify_boot_jar(path, application, dependencies):
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        require(names.count("META-INF/MANIFEST.MF") == 1, "Missing or ambiguous manifest")
        # Unfold JAR manifest continuation lines, and inspect only its main section.
        manifest = archive.read("META-INF/MANIFEST.MF").decode("utf-8")
        manifest = manifest.replace("\r\n", "\n").replace("\n ", "").split("\n\n", 1)[0]
        lines = manifest.splitlines()
        require(
            [line for line in lines if line.startswith("Main-Class:")]
            == ["Main-Class: org.springframework.boot.loader.launch.JarLauncher"],
            "Not an executable Spring Boot JAR",
        )
        require(
            [line for line in lines if line.startswith("Start-Class:")]
            == [f"Start-Class: {application}"],
            "Wrong application entry point",
        )
        starter = "BOOT-INF/classes/" + application.replace(".", "/") + ".class"
        require(names.count(starter) == 1 and archive.getinfo(starter).file_size > 0,
                "Missing application class")
        for dependency in dependencies:
            name = f"BOOT-INF/lib/{dependency.name}"
            prefix = dependency.name.rsplit("-" + version_of(dependency.name), 1)[0] + "-"
            packaged = [
                item for item in names
                if item.startswith("BOOT-INF/lib/" + prefix) and item.endswith(".jar")
            ]
            require(packaged == [name], "Missing, stale, or ambiguous reactor dependency")
            with dependency.open("rb") as expected, archive.open(name) as actual:
                require(fingerprint(actual) == fingerprint(expected),
                        "Nested reactor dependency did not match the same build")


def version_of(name):
    match = re.fullmatch(
        r"nexora-(?:api|platform)-([0-9][A-Za-z0-9.\-]*)\.jar", name
    )
    require(bool(match), "Unexpected reactor library filename")
    return match[1]


def main():
    root = Path(os.environ["GITHUB_WORKSPACE"]).resolve(strict=True)
    api = only_file("api/target/nexora-api-*-app.jar", root / "backend")
    version = version_of(api.name.removesuffix("-app.jar") + ".jar")
    api_library = only_file(f"api/target/nexora-api-{version}.jar", root / "backend")
    platform = only_file(f"platform/target/nexora-platform-{version}.jar", root / "backend")
    realtime = only_file("realtime/target/nexora-realtime-*.jar", root / "backend")
    require(realtime.name == f"nexora-realtime-{version}.jar", "Different realtime reactor version")
    verify_boot_jar(api, "com.nexora.NexoraApiApplication", [platform])
    verify_boot_jar(realtime, "com.nexora.NexoraRealtimeApplication", [api_library, platform])
    require(all("\n" not in str(value) and "\r" not in str(value) for value in (api, realtime)),
            "Invalid reactor path")
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as env:
        env.write(f"NEXORA_VERIFY_API_JAR={api}\n")
        env.write(f"NEXORA_VERIFY_REALTIME_JAR={realtime}\n")
    print("Verified exact API and realtime reactor JARs and nested dependencies.")


if __name__ == "__main__":
    main()
