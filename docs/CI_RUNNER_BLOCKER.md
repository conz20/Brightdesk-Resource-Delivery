# GitHub Actions runner dispatch blocker

**Status (22 December 2026):** no longer blocking. Hosted runners are being assigned again, and [run 50945355201](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/50945355201) passed on Linux, Windows and macOS. GitHub's annotation on an earlier failed run gave an account billing or spending limit as the reason the job was not started.

macOS jobs can wait an hour or more for a runner. A queued job is not a failure.

The rest of this document is the historical record from when the failures were first observed.

## Evidence

The last confirmed runner-assignment failure in the retained evidence is [run 46419318841](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/46419318841), job [141850057342](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/46419318841/job/141850057342). It ended in failure with runner ID `0`, an empty runner name and no steps. The job log endpoint returned no log blob. The most recent previously observed run on a draft PR head was [run 48020147418](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/48020147418); it completed with `skipped` because the PR was a draft, so it did not allocate a runner or execute any test steps.

The latest run after this matrix was added is [run 48025067289](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/48025067289); it completed as `skipped` because the pull request remains a draft. GitHub did not allocate any platform runners and no tests ran.

The quality workflow now uses a sequential three-platform matrix on standard GitHub-hosted runners: `ubuntu-24.04`, `windows-2025` and `macos-26` (Apple Silicon). Every platform installs the exact Node.js `26.14.0` LTS release and runs the same `npm run verify` command. `max-parallel: 1` prevents simultaneous runner allocations; `fail-fast: false` allows the remaining platforms to report their own results if one platform fails. Immutable action commit references are retained. To avoid automatic jobs on drafts, the workflow listens for opened, synchronize, reopened and ready_for_review pull-request events, but its job-level condition skips draft pull requests. Once a draft is marked ready, that event starts the matrix; later commits to the ready PR trigger another run. Maintainers can also manually dispatch the workflow against a selected branch after runner access is restored. Other earlier runner-assignment failures for the pull request ended immediately:

- Run: [46418984728](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/46418984728)
- Job: [141848922147](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/46418984728/job/141848922147)
- Job conclusion: failure
- Runner ID: `0`
- Runner name: empty
- Steps: empty
- Job logs: unavailable

The job never reached a runner. This is a dispatch/startup failure, not evidence that Node, npm, the test suite or an action step failed. Rewriting the test commands cannot fix a job that has not started.

## Checks for the repository owner

Check the following in the GitHub account that owns this private repository:

1. **Actions enabled:** repository Settings → Actions → General. Confirm Actions and GitHub-hosted runners are allowed.
2. **Account policy:** confirm there is no account-level or organization-level policy blocking Actions or standard hosted runners.
3. **Included compute:** inspect the account's current included compute usage and billing-cycle reset date. Private-repository hosted-runner use draws from included compute; additional usage can be billed after it is exhausted.
4. **Budget/payment restriction:** check whether an Actions budget or spending cap is blocking further use. Do not raise the spending limit or enable paid usage just to clear this check.
5. **GitHub service status/support:** if Actions is enabled and included usage remains, provide GitHub Support with the run and job IDs above and ask why the runner was rejected before assignment.

GitHub's current billing documentation explains that standard hosted runners for private repositories draw from included compute, while standard hosted runners for public repositories and self-hosted runners are free. This repository must remain private; do not make Brightdesk source public merely to obtain free runner minutes. The three-platform matrix uses private-repository included compute on each platform; any usage beyond the included allowance may be billed. Do not enable paid usage or raise a spending limit to make these checks run. The current PR remains draft, so no matrix jobs have been dispatched.

## Zero-paid fallback

- Keep the same test commands available for local execution with the exact pinned Node.js version.
- If a trusted owner-controlled machine is later approved for CI, a self-hosted runner is a possible no-hosted-minute route. It must be isolated, ephemeral where practical, least-privileged, and never used to build or publish customer releases from an unattended personal laptop.
- Do not add a paid runner provider, payment method, or paid usage budget as a workaround.

## Release rule

A local pass is useful evidence but does not replace the exact-head GitHub Actions result or cross-platform qualification. Do not merge or release while the required CI check is failing or the runner restriction remains unexplained.
