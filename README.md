# Brightdesk Resource Delivery

> **Portfolio contract:** This repository follows the [Brightdesk Portfolio Charter](https://github.com/conz20/Brightdesk-suite/blob/main/docs/architecture/BRIGHTDESK_PORTFOLIO_CHARTER.md) alongside its repository-specific requirements.


Shared infrastructure for securely downloading, verifying, installing, updating and removing approved Brightdesk resource payloads, and for getting and checking the installers of the Suite and the ten applications.

> **Reviewed: 23 December 2026. Main branch status: implementation foundation present; not production-approved.** The shared resource lifecycle implementation is now part of `main`. This repository remains private Brightdesk engineering infrastructure, not a customer product or an eleventh application. Its current implementation is not approved for customer downloads, production release or product runtime integration.

## Purpose

Brightdesk-Resource-Delivery manages approved, non-customer-content resource payloads used by Brightdesk products and supporting components. It also lists, downloads and checks the desktop packages of the Suite and the ten applications. It never runs an installer: each package's own installer installs, updates and uninstalls the application.

The repository remains local-first and privacy-preserving. Products must continue to work offline with resources already installed. Network access is limited to official Brightdesk-controlled update and language-resource locations, and Brightdesk releases on GitHub.

## Relationship to local media workflows

Resource Delivery owns approved Brightdesk resource payloads, signed manifests, integrity checks, installation and removal. It is not a general downloader for user-selected documents, images, audio or video. Product imports and previews follow the Suite's [local media and background-work architecture](https://github.com/conz20/Brightdesk-suite/blob/main/docs/architecture/LOCAL_MEDIA_AND_BACKGROUND_WORK.md) and must not send customer files to a network service or bypass the approved resource channel. See the [repository hand-off map](https://github.com/conz20/Brightdesk-suite/blob/main/docs/architecture/REPOSITORY_HANDOFF_MAP.md).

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
- Same-version reinstall after an uninstall or interrupted install, reusing a leftover version directory only when it holds no files or links.
- [Application packages](docs/APP_PACKAGES.md): the 66 packages of the 11 targets, from a signed list that is fetched from a Brightdesk release on GitHub. One application can be fetched without the Suite. Saved packages are checked offline, also after the list has expired. Updates never go to an older version.
- [Release key tool](docs/RELEASE_KEY.md): makes a password-locked key, lists packages, seals the list and checks it. It is for the release owner's own computer, and products cannot load it. It has been tested with practice keys only.
- An automated regression suite run with Node.js's built-in test runner.

The implementation is a shared lifecycle foundation. `createResourceInventoryStore()` provides a ready-made inventory adapter and cross-process lock using Node.js's built-in SQLite. No product uses it yet; see [the integration guide](docs/INTEGRATION.md#built-in-inventory-store).

## Verification status

The Quality workflow runs `npm run verify` with Node.js 26.14.0 on Ubuntu 24.04, Windows Server 2025 and macOS 26 (Apple Silicon). See the [latest `main` results](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/workflows/quality.yml?query=branch%3Amain).

The last verified code change is [PR #11](https://github.com/conz20/Brightdesk-Resource-Delivery/pull/11), which passed on all three platforms on 22 December 2026 in [run 50945355201](https://github.com/conz20/Brightdesk-Resource-Delivery/actions/runs/50945355201). Earlier runs that failed without starting any steps are explained in [the CI runner record](docs/CI_RUNNER_BLOCKER.md).

These automated tests do not qualify native filesystem and recovery behavior, power-loss or disk-full safety, production signing-key operations, a connected product inventory/lock adapter, official resource publication or product runtime integration.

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
- Check the whole file again when a cut-off download goes on where it stopped (`resume`, off unless the caller asks for it). Bytes that fail a check are never kept.
- Retain already installed resources for offline use.
- Never download dictionaries from third-party hosts at customer runtime.
- Never upload customer documents, typed text, selections, application content or personal data.
- Add no customer accounts, sign-in, cloud sync, telemetry, analytics, advertising, crash reporting or remote AI.
- Avoid introducing a mandatory runtime dependency unless the owning product explicitly adopts and verifies it.

## Remaining production gates

Do not describe the implementation as production-ready, publish resource payloads or integrate it into customer applications until the relevant evidence and approvals exist. Outstanding work includes:

1. Windows, macOS and Linux native filesystem/recovery qualification, including links/reparse points, replacement races, permissions, cancellation, disk-full conditions, process termination and power-loss recovery.
2. Integration of the built-in inventory store in a consuming product, including power-loss, disk-full and packaged-app testing.
3. Production signing-key creation with the [release key tool](docs/RELEASE_KEY.md), trusted-key distribution, rotation, revocation and emergency recovery.
4. Resource-owner approval of provenance, licences and redistribution terms.
5. A low-risk product integration with offline, rollback and restart testing.
6. Human security and release approval.

No Brightdesk release has been published, so no real Brightdesk package has been downloaded or installed through this repository yet. No production signing key, live resource endpoint, official speech-model catalogue or real production resource payload is included in the current foundation. Customer resource downloads and product runtime integrations remain disabled until these gates are completed and approved.
