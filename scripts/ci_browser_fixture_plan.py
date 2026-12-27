"""Optional extra fixture selection; uncertainty always includes positive GIF."""

import json
import os
import re
import subprocess
import urllib.request
from pathlib import PurePosixPath

ORDINARY = (
    {"project": "chromium", "fixture": "ordinary"},
    {"project": "mobile", "fixture": "ordinary"},
)
POSITIVE = {"project": "chromium", "fixture": "gif-positive"}
MAX_BYTES = 1024 * 1024
SHA = re.compile(r"[0-9a-f]{40}")
REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")


def valid_sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) and value != "0" * 40


def docs_only(raw):
    if not raw or len(raw) > MAX_BYTES or not raw.endswith(b"\0"):
        return False
    paths = raw[:-1].decode("utf-8", errors="strict").split("\0")
    return all(
        path.startswith("docs/")
        and path.endswith(".md")
        and str(PurePosixPath(path)) == path
        and ".." not in PurePosixPath(path).parts
        and all(ord(char) >= 32 and ord(char) != 127 for char in path)
        for path in paths
    )


def git(*args):
    return subprocess.run(
        ["git", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=True, timeout=20,
    ).stdout


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def api_get(path, token):
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
    request = urllib.request.Request(
        "https://api.github.com" + path,
        headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                 "X-GitHub-Api-Version": "2022-11-28"},
    )
    with opener.open(request, timeout=5) as response:
        raw = response.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("oversized fixture history")
    return json.loads(raw)


def exact_list(data, key, limit):
    rows = data[key]
    total = data["total_count"]
    if type(total) is not int or not isinstance(rows, list) or total != len(rows) or total > limit:
        raise ValueError("incomplete fixture history")
    if any(not isinstance(row, dict) for row in rows):
        raise ValueError("invalid fixture history")
    return rows


def prior_success(repo, before, token, fetch=api_get):
    if not REPO.fullmatch(repo) or not token:
        return False
    base = "/repos/" + repo + "/actions"
    runs = exact_list(fetch(
        base + "/workflows/ci.yml/runs?head_sha=" + before + "&event=push&per_page=20",
        token,
    ), "workflow_runs", 20)
    # Only an unambiguous completed prior run at the exact predecessor may qualify.
    matches = [run for run in runs if run.get("head_sha") == before
               and run.get("event") == "push" and run.get("path") == ".github/workflows/ci.yml"]
    if len(matches) != 1 or matches[0].get("status") != "completed":
        return False
    run = matches[0]
    run_id, attempt = run.get("id"), run.get("run_attempt")
    if type(run_id) is not int or run_id <= 0 or type(attempt) is not int or attempt <= 0:
        return False
    jobs = exact_list(fetch(
        f"{base}/runs/{run_id}/attempts/{attempt}/jobs?per_page=100", token,
    ), "jobs", 100)
    positive = [job for job in jobs if job.get("name") == "Browser end-to-end (gif-positive)"]
    return len(positive) == 1 and all(
        positive[0].get(key) == value
        for key, value in {"head_sha": before, "run_id": run_id, "run_attempt": attempt,
                           "status": "completed", "conclusion": "success"}.items()
    )


def choose(env, run_git=git, fetch=api_get):
    full = [*ORDINARY, POSITIVE]
    try:
        before, head = env.get("BEFORE_SHA"), env.get("GITHUB_SHA")
        if env.get("GITHUB_EVENT_NAME") != "push" or not valid_sha(before) or not valid_sha(head) or before == head:
            return full
        if run_git("rev-parse", "HEAD").strip() != head.encode("ascii"):
            return full
        try:
            run_git("cat-file", "-e", before + "^{commit}")
        except subprocess.CalledProcessError:
            run_git("fetch", "--quiet", "--no-tags", "--depth=1", "origin", before)
        if run_git("rev-parse", before + "^{commit}").strip() != before.encode("ascii"):
            return full
        if not docs_only(run_git("diff", "--no-renames", "--name-only", "-z", before, head, "--")):
            return full
        if prior_success(env.get("GITHUB_REPOSITORY", ""), before, env.get("GITHUB_TOKEN"), fetch):
            return list(ORDINARY)
    except Exception:
        # This is an optimization only. Missing/unexpected history cannot remove a test.
        pass
    return full


if __name__ == "__main__":
    print(json.dumps({"include": choose(os.environ)}, separators=(",", ":")))
