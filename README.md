# Brightdesk Resource Delivery

Shared infrastructure for securely downloading, verifying, installing, updating and removing approved Brightdesk resource payloads.

> **Reviewed: 9 December 2026. Main branch status: implementation foundation present; not production-approved.** The shared resource lifecycle implementation is now part of `main`. This repository remains private Brightdesk engineering infrastructure, not a customer product or an eleventh application. Its current implementation is not approved for customer downloads, production release or product runtime integration.

## Purpose

Brightdesk-Resource-Delivery manages approved, non-customer-content resource payloads used by Brightdesk products and supporting components. It does not install, update or uninstall the desktop applications themselves.

The repository remains local-first and privacy-preserving. Products must continue to work offline with resources already installed. Network access is limited to official Brightdesk-controlled update and language-resource locations.

## Relationship to local media workflows

Resource Delivery owns approved Brightdesk resource payloads, signed manifests, integrity checks, installation and removal. It is not a general downloader for user-selected documents, images, audio or video. Product imports and previews follow the Suite's [local media and background-work architecture](https://github.com/conz20/Brightdesk-suite/blob/main/docs/architecture/LOCAL_MEDIA_AND_BACKGROUND_WORK.md) and must not send customer files to a network service or bypass the approved resource channel. See the [repository hand-off map](https://github.com/conz20/Brightdesk-suite/blob/main/docs/architecture/REPOSITORY_HANDOFF_MAP.md).

## Latest main-branch update

As of 9 December 2026, `main` includes the Codex skill-discovery entry at `.agents/skills/brightdesk-engineering/SKILL.md`, added by merged [PR #3](https://github.com/conz20/Brightdesk-Resource-Delivery/pull/3). It directs Codex to the repository's canonical shared engineering procedures and any repository-specific skills. This is an engineering-documentation change; it does not change the runtime, customer product scope or production approval status.

The current recorded `main` head is [`da33f46a2f23c9555da8d03c114b1b9855de2bef`](https://github.com/conz20/Brightdesk-Resource-Delivery/commit/da33f46a2f23c9555da8d03c114b1b9855de2bef).

## Implemented foundation on `main`

The repository now contains a zero-dependency Node.js ESM implementation aligned to Node.js 26.14.0, its built-in test suite, security and integration documentation, and the shared Brightdesk engineering procedures.

Implemented capabilities include:

- Ed25519 signed-manifest verification over exact manifest bytes, including duplicate-key rejection, key identity, expiry and sequence/digest rollback checks.
- Approved HTTPS-origin enforcement; redirects, URL credentials, queries and fragments are rejected.
- Bounded streamed downloads with cancellation, exact byte-size and SHA-256 verification, and atomic no-clobber file publication.
- Safe resource descriptors and portable paths.
- Deterministic install, update, unchanged and removal-candidate planning. Missing manifest entries are not automatically deleted.
- Single-resource installation and batch updates using immutable versioned storage, a shared cross-product lock and a consumer-owned inventory persistence contract.
- Ownership-aware uninstall planning and deletion, canonical inventory fingerprints, and read-back verification after inventory persistence.
- Conservative staging recovery using valid installer markers with bounded marker reads and cancellation checks.
- Inventory-aware orphan recovery: when the complete current inventory is read under the shared lock, recovery may remove only old, empty immutable-version directories that are not referenced by that inventory. Removal uses non-recursive `rmdir`; non-empty payload directories are never recursively deleted. Without the inventory reader, immutable-version pruning is disabled.
- **128 automated test declarations across 14 Node.js test files.**

The implementation is a shared lifecycle foundation. Each consuming product must still provide a durable, atomic, concurrency-safe inventory adapter and shared cross-process lock.

## Verification status

The exact implementation head `03e68b2a700efa02a4095b11409727082b6fffc3` passed the full `npm run verify` command using Node.js 26.14.0 on all three standard GitHub-hosted platforms:

- Ubuntu 24.04 — passed
- Windows Server 2025 — passed
- macOS 26 (Apple Silicon) — passed

See [Brightdesk-Assets validation run 48054227879](https://github.com/conz20/Brightdesk-Assets/actions/runs/48054227879). Each platform checked out the same exact source commit, verified its base ancestry and completed the runtime, syntax and automated-test checks.

**Current `main` Quality workflow status (9 December 2026):** run [48293511585](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/48293511585), for main commit `da33f46a2f23c9555da8d03c114b1b9855de2bef`, ended in failure for Ubuntu 24.04, Windows Server 2025 and macOS 26. All three jobs report runner ID `0` and contain no steps, so none reached `npm run verify`. This is a runner-dispatch/startup failure, not a failed test result; the root cause is not confirmed. See [the CI runner blocker record](docs/CI_RUNNER_BLOCKER.md). Do not treat this run as a passing verification or as evidence that the test suite itself failed.

The successful Brightdesk-Assets validation above applies to its exact tested implementation commit. It does not qualify native filesystem and recovery behavior, power-loss or disk-full safety, production signing-key operations, a connected product inventory/lock adapter, official resource publication or product runtime integration.

## Ownership boundaries

- **Brightdesk-Resource-Delivery:** shared resource transport, manifest verification, integrity checks, local installation/update and ownership-checked resource cleanup.
- **Brightdesk-Suite and the ten product repositories:** application installers, application updaters, uninstallers, release experience, channels, version policy and platform packaging.
- **Brightdesk-Localization:** language catalogues, locale metadata, dictionaries, translations, provenance and licensing.
- **Brightdesk-Fonts:** font catalogue, font binaries, provenance and licensing.
- **Brightdesk-Voice:** speech capability, model selection and model-pack admission. Resource Delivery transports only approved model payloads.
- **Brightdesk-Release-Tools:** release-artifact and release-manifest auditing.
- **Brightdesk-Engine:** local/offline functionality; it does not gain a network client through this repository.
- **Brightdesk-Services:** optional infrastructure and never a required customer runtime dependency.

The customer product lineup remains exactly Pages, Sheets, Decks, Notes, Database, Forms, Lists, Planner, To Do and Workspace. This repository is supporting infrastructure only.

## Security and privacy requirements

Any implementation must:

- Accept resources only from approved Brightdesk-controlled HTTPS origins.
- Verify the signed manifest, resource identity, version, size, cryptographic digest and required signature before activation.
- Reject unsafe paths, unexpected sources, malformed metadata, symbolic-link escapes, oversized downloads and mismatched hashes.
- Install atomically and preserve the last known-good resource if download, verification or installation fails.
- Retain already installed resources for offline use.
- Never download dictionaries from third-party hosts at customer runtime.
- Never upload customer documents, typed text, selections, application content or personal data.
- Add no customer accounts, sign-in, cloud sync, telemetry, analytics, advertising, crash reporting or remote AI.
- Avoid introducing a mandatory runtime dependency unless the owning product explicitly adopts and verifies it.

## Remaining production gates

Do not describe the implementation as production-ready, publish resource payloads or integrate it into customer applications until the relevant evidence and approvals exist. Outstanding work includes:

1. Windows, macOS and Linux native filesystem/recovery qualification, including links/reparse points, replacement races, permissions, cancellation, disk-full conditions, process termination and power-loss recovery.
2. A durable, atomic and concurrency-safe inventory adapter and shared cross-process lock supplied by a consuming product.
3. Production signing-key creation, trusted-key distribution, rotation, revocation and emergency recovery.
4. Resource-owner approval of provenance, licences and redistribution terms.
5. A low-risk product integration with offline, rollback and restart testing.
6. Human security and release approval.

No production signing key, live resource endpoint, official speech-model catalogue or real production resource payload is included in the current foundation. Customer resource downloads and product runtime integrations remain disabled until these gates are completed and approved.

## Project #4 activity notifications

This repository's GitHub Actions workflow can send a minimal activity notification to the Brightdesk Project #4 monitor in `Brightdesk-Assets`. It covers approved repository activity events, including issues, pull requests, reviews, checks, releases and completed workflows. The sender runs on GitHub-hosted runners with read-only `GITHUB_TOKEN` permissions and uses the separate `BRIGHTDESK_PROJECT4_DISPATCH_TOKEN` secret only to notify `Brightdesk-Assets`. Payloads contain the approved repository name and activity category, not issue or pull-request text, commit messages, file paths, check output, artifacts or customer content.

This is maintainer-only automation, not a customer-facing feature or runtime dependency. Delivery remains inactive until the owner configures the dispatch secret and verifies an end-to-end event.
