"""Offline helper checks: never issue HTTP or touch PostgreSQL/Redis."""
import json
import os
from pathlib import Path
import subprocess
import unittest

HELPER = Path(__file__).resolve().parent / "lib" / "notification-group-smoke.sh"
GUARD_ENV = {
    "NEXORA_NOTIFICATION_GROUP_LEDGER_ENABLED": "true",
    "GITHUB_ACTIONS": "true", "CI": "true", "GITHUB_JOB": "notification-group-ledger-positive",
    "BASE": "http://localhost:8080",
    "SPRING_DATASOURCE_URL": "jdbc:postgresql://localhost:5432/nexora",
    "SPRING_DATASOURCE_USERNAME": "nexora", "SPRING_DATASOURCE_PASSWORD": "nexora_ci_only",
    "NEXORA_PG_HOST": "localhost", "NEXORA_PG_PORT": "5432",
    "NEXORA_PG_DB": "nexora", "NEXORA_PG_USER": "nexora",
    "NEXORA_PG_PASSWORD": "nexora_ci_only", "NEXORA_PG_MODE": "direct",
    "NEXORA_REDIS_HOST": "localhost", "NEXORA_REDIS_PORT": "6379",
    "NEXORA_PG_CONTAINER": "a" * 64, "NEXORA_REDIS_CONTAINER": "b" * 64,
}


def run_guard(env):
    return subprocess.run(
        ["bash", "-c", 'source "$1"; nexora_notification_group_mode', "test", str(HELPER)],
        env={"PATH": os.environ["PATH"], **env}, capture_output=True, text=True, timeout=5,
    )


def check_group(mode, status, payload, actors=("b", "c")):
    script = r'''
source "$1"
request() { [[ "$1" == GET && "$2" == /api/v1/notifications/groups/g && "$4" == owner ]] || return 1; printf '%s' "$STATUS"; }
body() { printf '%s' "$PAYLOAD"; }
json() { python3 -c 'import json,sys; v=json.load(sys.stdin).get(sys.argv[1]); print("" if v is None else v)' "$1"; }
failures=0; checks_done=0
check() { checks_done=$((checks_done+1)); [[ "$2" == "$3" ]] || failures=$((failures+1)); }
shift
nexora_check_notification_group_owner "$MODE" g owner p "$#" label "$@"
printf '%d:%d\n' "$checks_done" "$failures"
[[ "$failures" == 0 ]]
'''
    return subprocess.run(
        ["bash", "-c", script, "test", str(HELPER), *actors],
        env={"PATH": os.environ["PATH"], "MODE": mode, "STATUS": str(status),
             "PAYLOAD": json.dumps(payload)}, capture_output=True, text=True, timeout=5,
    )


class NotificationGroupSmoke(unittest.TestCase):
    def test_default_off_and_exact_positive_guard(self):
        for env, expected in (({}, "false"), (GUARD_ENV, "true")):
            result = run_guard(env)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), expected)

    def test_positive_rejects_external_or_uncertain_fixture(self):
        for key, value in (("BASE", "https://example.invalid"), ("GITHUB_ACTIONS", "false"),
                           ("GITHUB_JOB", "other"), ("CI", ""), ("NEXORA_PG_MODE", "docker"),
                           ("NEXORA_REDIS_HOST", "example.invalid"),
                           ("NEXORA_PG_CONTAINER", "b" * 64), ("NEXORA_PG_PORT", "5440"),
                           ("NEXORA_NOTIFICATION_GROUP_LEDGER_ENABLED", "unknown")):
            with self.subTest(key=key):
                result = run_guard({**GUARD_ENV, key: value})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")

    def test_default_off_requires_404_without_count(self):
        self.assertEqual(check_group("false", 404, {}).stdout.strip(), "2:0")
        for status, payload in ((200, {"actorCount": 2}), (404, {"actorCount": 2})):
            result = check_group("false", status, payload)
            self.assertNotEqual(result.returncode, 0)

    def test_positive_requires_exact_owned_group_and_distinct_visible_actors(self):
        payload={"id":"g", "targetId":"p", "category":"REACTION", "targetType":"POST",
                 "actorCount":2, "recentActorIds":["c","b"]}
        self.assertEqual(check_group("true", 200, payload).stdout.strip(), "3:0")
        self.assertEqual(check_group("true", 200, {**payload, "actorCount":1,
                                                  "recentActorIds":["b"]}, ("b",)).stdout.strip(), "3:0")
        for status, changes in ((404, {}), (200, {"actorCount":1}), (200, {"actorCount":"2"}),
                                (200, {"recentActorIds":["b","b"]}), (200, {"recentActorIds":["b","x"]}),
                                (200, {"targetId":"other"}), (200, {"id":"other"}),
                                (200, {"category":"COMMENT"}), (200, {"targetType":"COMMENT"})):
            with self.subTest(status=status, changes=changes):
                result = check_group("true", status, {**payload, **changes})
                self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
