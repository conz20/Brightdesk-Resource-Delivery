---
name: brightdesk-evidence-verification
description: Use when running, interpreting, or reporting Brightdesk tests, GitHub Actions checks, audits, builds, installer validation, backups, or release evidence.
---

# Evidence-based Brightdesk verification

Every result must be tied to the exact revision and environment that produced it.

## Verification process

1. Record the repository, branch, commit SHA, workflow run ID, runner or platform, and relevant toolchain versions.
2. Confirm that the workflow checked out the same commit SHA currently being discussed. A successful run on main or an earlier PR head does not verify a newer head.
3. Read the actual job and step results. Inspect logs for failures and confirm which commands really ran.
4. Compare the checks that ran with the repository's documented validation requirements. A workflow starting or a job being allocated is not evidence that its tests ran.
5. Report each outcome accurately: passed, failed, skipped, cancelled, queued, unavailable, or not run. Give the reason for any gap.
6. Re-run only when it is useful and authorised. Do not poll repeatedly, bypass a rate limit, or change permissions to force access.

## Test quality

Tests should protect observable behaviour or a safety invariant that a plausible future change could break. Avoid tests that only restate constants, wiring, or implementation details.

For a bug fix, add a regression test that fails before the fix when practical. Never delete, weaken, ignore, quarantine without an approved policy, or skip a test just to make a check pass. A failing check is evidence to investigate, not a reason to suppress the check.

## Reporting limits

- Do not call a partial repository inventory complete.
- Do not count inaccessible or unchecked repositories as passed.
- Do not describe a queued, cancelled, skipped, or missing job as successful.
- A passing unit-test suite does not prove a live service, user workflow, installer, upgrade, uninstall, screen-reader experience, backup, restore, or customer release.
- A successful build proves only that the build command completed for the stated environment and revision.
- Keep historic evidence labelled with its date and SHA; do not present it as current evidence.

In the final report, state what was tested, what passed, what failed, what did not run, and what remains unverified. Never imply stronger assurance than the evidence supports.
