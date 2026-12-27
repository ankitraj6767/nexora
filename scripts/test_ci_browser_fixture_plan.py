import copy
import subprocess
import unittest

import ci_browser_fixture_plan as plan

BEFORE = "a" * 40
HEAD = "b" * 40
ENV = {"BEFORE_SHA": BEFORE, "GITHUB_SHA": HEAD, "GITHUB_EVENT_NAME": "push",
       "GITHUB_REPOSITORY": "owner/repo", "GITHUB_TOKEN": "synthetic"}
RUN = {"head_sha": BEFORE, "event": "push", "path": ".github/workflows/ci.yml",
       "status": "completed", "id": 123, "run_attempt": 1}
JOB = {"head_sha": BEFORE, "run_id": 123, "run_attempt": 1,
       "name": "Browser end-to-end (gif-positive)", "status": "completed", "conclusion": "success"}


class Planner(unittest.TestCase):
    def run_plan(self, *, paths=b"docs/guide.md\0", env=None, runs=None, jobs=None, git_error=False, api_error=False):
        env = ENV if env is None else env
        runs = [RUN] if runs is None else runs
        jobs = [JOB] if jobs is None else jobs

        def git(*args):
            if git_error:
                raise subprocess.CalledProcessError(1, "git")
            if args == ("rev-parse", "HEAD"):
                return (HEAD + "\n").encode()
            if args[0] == "rev-parse":
                return (BEFORE + "\n").encode()
            return paths if args[0] == "diff" else b""

        def api(path, token):
            if api_error:
                raise TimeoutError()
            self.assertEqual(token, "synthetic")
            if "/workflows/ci.yml/runs?" in path:
                return {"workflow_runs": runs, "total_count": len(runs)}
            self.assertIn("/runs/123/attempts/1/jobs?", path)
            return {"jobs": jobs, "total_count": len(jobs)}

        result = plan.choose(env, git, api)
        self.assertEqual(result[:2], list(plan.ORDINARY))
        return result

    def test_exact_documentation_after_verified_positive(self):
        self.assertEqual(self.run_plan(paths=b"docs/guide.md\0docs/sub/notes.md\0"), list(plan.ORDINARY))

    def test_source_and_uncertainty_include_positive(self):
        for paths in (b"", b"docs/a.md", b"README.md\0", b"docs/a.md\0apps/web/a.ts\0",
                      b".github/workflows/ci.yml\0", b"docs/../source.md\0", b"docs/a.md\0\0",
                      b"docs/a\xff.md\0", b"docs/a\n.md\0", b"docs//a.md\0"):
            with self.subTest(paths=paths):
                self.assertEqual(self.run_plan(paths=paths)[-1], plan.POSITIVE)

    def test_event_and_sha_and_auth_uncertainty(self):
        for key, value in (("GITHUB_EVENT_NAME", "pull_request"), ("BEFORE_SHA", "0" * 40),
                           ("GITHUB_SHA", "bad"), ("BEFORE_SHA", HEAD),
                           ("GITHUB_TOKEN", ""), ("GITHUB_REPOSITORY", "../bad/repo")):
            with self.subTest(key=key, value=value):
                self.assertEqual(self.run_plan(env={**ENV, key: value})[-1], plan.POSITIVE)

    def test_prior_missing_duplicate_pending_failed_and_wrong_identity(self):
        for jobs in ([], [JOB, JOB], [{**JOB, "status": "in_progress"}],
                     [{**JOB, "conclusion": "failure"}], [{**JOB, "name": "Browser end-to-end (chromium)"}],
                     [{**JOB, "head_sha": HEAD}], [{**JOB, "run_attempt": 2}]):
            with self.subTest(jobs=jobs):
                self.assertEqual(self.run_plan(jobs=jobs)[-1], plan.POSITIVE)
        for runs in ([], [RUN, RUN], [{**RUN, "head_sha": HEAD}],
                     [{**RUN, "status": "in_progress"}], [{**RUN, "path": ".github/workflows/other.yml"}]):
            with self.subTest(runs=runs):
                self.assertEqual(self.run_plan(runs=runs)[-1], plan.POSITIVE)

    def test_git_or_api_failure_and_incomplete_pagination(self):
        self.assertEqual(self.run_plan(git_error=True)[-1], plan.POSITIVE)
        self.assertEqual(self.run_plan(api_error=True)[-1], plan.POSITIVE)
        with self.assertRaises(ValueError):
            plan.exact_list({"jobs": [copy.deepcopy(JOB)], "total_count": 2}, "jobs", 100)


if __name__ == "__main__":
    unittest.main()
