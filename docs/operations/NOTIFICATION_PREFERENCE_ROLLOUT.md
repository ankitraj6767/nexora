# Notification preference rollout check

A successful save on the current client proves only that client's request path. Before releasing a notification preference change, verify that supported older clients cannot silently restore a setting the user already turned off. A green build, signed-out smoke test, or provider check does not establish this.

## Record the versions under test

Record the exact API image digest, Web build, and last distributed Android and iOS builds that the release will support. Also record the API and Web rollback targets. If a distributed artifact is unavailable, label any source or debug substitute as such and mark native behavior unverified. An empty GitHub Releases page does not show which mobile versions are in use.

## Check the same category from two signed-in sessions

Use only an isolated test or approved staging environment with a disposable account and test-only delivery configuration. Read preferences back independently; do not send real email or push notifications.

1. Sign in on clients A and B. Choose an editable category with Email and In-app enabled, and note its Push setting. Open the settings screen on B and keep that view open.
2. On A, turn Email off and confirm it is off using a fresh read.
3. On B, change only In-app without first reloading. Read the saved preferences from A. Email must remain off, Push must stay unchanged, and a confirmed In-app change must actually be stored. If B is asked to reload, verify that the refused request did not change any setting. Reload B and verify that an intentional In-app change can then be saved.
4. On a current client, deliberately turn Email on, then off again. Verify both changes by reading back before the next change. Silently ignoring Email changes is not a fix.

Record results for current/current clients, the older Web view left open across the rollout, and each supported older mobile build. Repeat against the documented rollback target for each affected client pair. A navigation or reload before B's first save would miss the case being tested.

## When to hold the release

- Hold if B restores another preference, the screen reports a save that did not happen, or a required supported client pair has not been verified. Resolve compatibility and then repeat this test; don't infer that old writers are gone from server health.
- A rejected change that preserves stored preferences is safer than a silent overwrite, but it is not a pass for a feature advertised as working on that version.
- Do not raise the global minimum mobile version, change the API contract, or enable delivery providers just to pass this check.

The existing v1 PATCH replaces the enabled channel set for each submitted category. Sending only one category protects unrelated categories, not other settings **within** that category. Without per-channel intent or a revision precondition, a valid older request can carry a stale Email setting that the server cannot distinguish from an intentional opt-in. Verify any future write contract and its rollback behavior before treating this gate as cleared.
