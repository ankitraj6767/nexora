import json
import re
import sys
from pathlib import Path

BACKENDS = {"api": "8080", "realtime": "8081", "workers": "8090"}
LOCKED = {
    "postgres": "postgres:16.6-alpine", "redis": "redis:7.4-alpine",
    "minio": "pgsty/minio:RELEASE.2026-08-04T00-00-00Z",
    "minio-init": "pgsty/mc:RELEASE.2026-09-16T00-00-00Z",
}
HEALTHY, DONE, STARTED = "service_healthy", "service_completed_successfully", "service_started"
RUNTIME_DEPS = {"postgres": HEALTHY, "redis": HEALTHY, "minio": HEALTHY,
                "minio-init": DONE, "migrate": DONE}
GRAPH = {
    "backend-ready": dict.fromkeys(BACKENDS, STARTED),
    **dict.fromkeys(BACKENDS, RUNTIME_DEPS),
    "migrate": {"postgres": HEALTHY},
    "minio-init": {"minio": HEALTHY},
    "postgres": {}, "redis": {}, "minio": {},
}
SHARED = {
    "SPRING_PROFILES_ACTIVE": "local", "TZ": "UTC",
    "SPRING_DATASOURCE_URL": "jdbc:postgresql://postgres:5432/nexora",
    "SPRING_DATASOURCE_USERNAME": "nexora_api",
    "SPRING_DATASOURCE_PASSWORD": "nexora_api_local_only",
    "NEXORA_FLYWAY_ENABLED": "false", "REDIS_HOST": "redis", "REDIS_PORT": "6379",
    "NEXORA_S3_ENDPOINT": "http://minio:9000", "NEXORA_S3_ACCESS_KEY": "nexora_minio",
    "NEXORA_S3_SECRET_KEY": "nexora_minio_local_only", "SMTP_HOST": "mailpit",
    "SMTP_PORT": "1025", "NEXORA_CLAMAV_HOST": "clamav",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://otel-collector:4318",
    "NEXORA_EDGE_BFF_SHARED_SECRET": "nexora_edge_bff_secret_local_only",
}
ENV = {
    "postgres": {"POSTGRES_DB": "nexora", "POSTGRES_USER": "nexora",
                 "POSTGRES_PASSWORD": "nexora_local_only", "POSTGRES_INITDB_ARGS": "--encoding=UTF8 --locale=C",
                 "TZ": "UTC", "PGTZ": "UTC"},
    "minio": {"MINIO_ROOT_USER": "nexora_minio", "MINIO_ROOT_PASSWORD": "nexora_minio_local_only"},
    "migrate": {
        "SPRING_PROFILES_ACTIVE": "local", "TZ": "UTC",
        "SPRING_DATASOURCE_URL": "jdbc:postgresql://postgres:5432/nexora",
        "NEXORA_DB_MIGRATION_USER": "nexora", "NEXORA_DB_MIGRATION_PASSWORD": "nexora_local_only",
        "NEXORA_FLYWAY_LOCATIONS": "filesystem:/nexora/migrations",
    },
    **{n: dict(SHARED, SPRING_APPLICATION_NAME=n, NEXORA_OUTBOX_DRAIN_ENABLED=str(n=="workers").lower(),
               NEXORA_MEDIA_PROCESSING_ENABLED=str(n=="workers").lower(), **(
                   {"SERVER_PORT": p, "NEXORA_BOOTSTRAP_ADMIN_ENABLED": "false"} if n != "api" else {}
               )) for n,p in BACKENDS.items()},
}
DROP = {"ports", "container_name", "env_file", "profiles", "networks"}
ALLOW = {"build", "image", "restart", "environment", "command", "volumes",
         "healthcheck", "depends_on", "entrypoint", *DROP}

def require(valid, label):
    if not valid:
        raise ValueError(label)

def sanitize(raw, lock, root, project):
    require(re.fullmatch(r"nexora-readiness-[0-9]+-[0-9]+", project), "invalid project name")
    require(set(lock) == set(LOCKED), "missing reviewed fixture image lock")
    for n, tag in LOCKED.items():
        require(isinstance(lock[n], str) and re.fullmatch(re.escape(tag)+r"@sha256:[a-f0-9]{64}", lock[n]),
                "unreviewed fixture ref " + n)
    services = raw["services"]
    out = {}
    closure = ["backend-ready"]
    for n in closure:
        if n in out:
            continue
        require(n in GRAPH and n in services, "unexpected service graph")
        s = services[n].copy()
        require(set(s) <= ALLOW, "unexpected service attribute " + n)
        deps = s.get("depends_on", {})
        require(isinstance(deps, dict) and
                all(isinstance(v, dict) and set(v) <= {"condition", "required", "restart"} and
                    v.get("required", True) is True and v.get("restart", False) is False for v in deps.values())
                and {k: v.get("condition") for k,v in deps.items()} == GRAPH[n], "invalid dependency graph " + n)
        closure.extend(deps.keys())
        require(s.get("networks", {"default": None}) == {"default": None} or
                s.get("networks") == {"default": {}}, "nondefault network " + n)
        require(s.get("environment", {}) == ENV.get(n, {}), "unexpected environment " + n)
        for k in DROP:
            s.pop(k, None)
        s["restart"] = "no"
        s["logging"] = {"driver": "none"}
        if n in BACKENDS or n == "migrate":
            component = "workers" if n == "migrate" else n
            build = s.pop("build", None)
            require(isinstance(build, dict) and set(build) <= {"context", "dockerfile"}
                    and Path(build["context"]).resolve() == root
                    and build["dockerfile"] == "infrastructure/docker/Dockerfile." + component
                    and s.get("image") == "nexora/" + component + ":dev", "unexpected image recipe " + n)
            s["image"] = project + ":" + component
            s["environment"]["NEXORA_BOOTSTRAP_ADMIN_ENABLED"] = "false"
            # Trust canonical synthetic defaults, and only block test-created users / telemetry.
            s["environment"]["OTEL_SDK_DISABLED"] = "true"
            s.update(user="65532:65532", read_only=True, cap_drop=["ALL"],
                     security_opt=["no-new-privileges:true"],
                     tmpfs=["/tmp:rw,noexec,nosuid,nodev,mode=1777,size=128m"] + (
                         ["/var/export:rw,noexec,nosuid,nodev,uid=65532,gid=65532,mode=0700,size=64m"]
                         if component != "realtime" else []))
        else:
            fixture = "redis" if n == "backend-ready" else n
            require(s.get("image") == LOCKED[fixture] and "build" not in s, "unexpected fixture image " + n)
            s["image"] = lock[fixture]
        mounts = s.get("volumes", [])
        if n == "postgres":
            expected = {
                ("volume", "postgres-data", "/var/lib/postgresql/data", False),
                ("bind", str(root/"infrastructure/docker/postgres/initdb"), "/docker-entrypoint-initdb.d", True),
                ("bind", str(root/"infrastructure/docker/postgres"), "/nexora/postgres", True),
            }
        elif n == "minio":
            expected = {("volume", "minio-data", "/data", False)}
        else:
            expected = set()
        require(len(mounts) == len(expected) and
                {(v["type"], v["source"], v["target"], v.get("read_only", False)) for v in mounts} == expected,
                "invalid mount " + n)
        for v in mounts:
            require(set(v) <= {"type", "source", "target", "read_only", "bind", "volume"}
                    and set(v.get("bind", {})) <= {"create_host_path"}
                    and not v.get("volume", {}), "invalid mount options " + n)
            if v["type"] == "bind":
                require(Path(v["source"]).is_dir() and Path(v["source"]).resolve() == Path(v["source"]),
                        "unexpected PostgreSQL bind source")
                v["bind"] = {"create_host_path": False}
        s["pull_policy"] = "never"
        out[n] = s
    require(set(out) == set(GRAPH), "incomplete service graph")
    hc = out["backend-ready"]["healthcheck"]["test"]
    checks = ["wget -q -O /dev/null http://%s:%s/actuator/health/readiness" % (n,p) for n,p in BACKENDS.items()]
    require(hc[0] == "CMD-SHELL" and " ".join(hc[1].split()) == " && ".join(checks), "readiness paths changed")
    require(out["migrate"].get("command") == ["--nexora.migrate-only"], "canonical migration command changed")
    return {"name": project, "services": out,
            "volumes": {"postgres-data": {}, "minio-data": {}},
            "networks": {"default": {"internal": True}}}

if __name__ == "__main__":
    try:
        raw_path, lock_path, project, root = sys.argv[1:]
        output = sanitize(json.loads(Path(raw_path).read_text()),
                          json.loads(Path(lock_path).read_text()), Path(root).resolve(), project)
        print(json.dumps(output))
    except Exception as error:
        # No configuration/environment values, raw provider errors or paths.
        print("Packaged readiness safety preflight refused (%s)" % type(error).__name__, file=sys.stderr)
        sys.exit(2)
