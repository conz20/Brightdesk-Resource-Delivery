# Brightdesk Resource Delivery

Shared infrastructure for securely downloading, verifying, installing, updating and removing approved Brightdesk resource payloads.

> **Reviewed: 8 December 2026. Main branch status: documentation and specifications.** The resource-delivery runtime implementation is being developed in [draft PR #1](https://github.com/conz20/Brightdesk-Resource-Delivery/pull/1). It has not been merged into `main`, is not production-approved and must not be treated as a released or integrated library.

## Purpose

Brightdesk-Resource-Delivery is private shared engineering infrastructure, not a customer product or an eleventh application. It is intended to manage approved, non-customer-content resource payloads used by Brightdesk products and supporting components.

The repository must remain local-first and privacy-preserving. Customer products must continue to work offline with resources already installed. Network access is limited to official Brightdesk-controlled update and language-resource locations.

## Repository status

### Present on `main`

- The repository purpose, ownership boundaries and privacy requirements.
- The shared Brightdesk engineering procedures under `.github/skills/`.
- The speech-model resource-delivery specification: [Speech-model resource delivery](docs/SPEECH-MODEL-RESOURCE-DELIVERY.md).

The speech-model document is a contract only. It does not mean a downloader, production signing keys, model catalogue, published model packs or product integration are available.

### Implementation in draft PR #1

The open [secure resource-delivery foundation PR](https://github.com/conz20/Brightdesk-Resource-Delivery/pull/1) currently contains the proposed zero-dependency Node.js implementation and its tests. Its scope includes:

- Signed-manifest verification using Ed25519, with key identity, expiry, rollback and duplicate JSON-key checks.
- Approved HTTPS-origin enforcement and bounded downloads with cancellation, exact byte-size and SHA-256 verification.
- Safe resource descriptors and portable paths.
- Deterministic install, update, unchanged and removal-candidate planning.
- Single-resource installation and batch updates using immutable versioned storage, a shared cross-product lock and a consumer-owned inventory persistence contract.
- Ownership-aware uninstall planning and deletion, plus canonical inventory fingerprints and read-back verification after inventory persistence.
- Conservative recovery of old staging directories with valid installer markers.
- Inventory-aware orphan recovery: when the complete current inventory is read under the shared lock, recovery may remove only old, empty immutable-version directories that are not referenced by that inventory. Removal uses non-recursive `rmdir`; non-empty payload directories are never recursively deleted. Without the inventory reader, immutable-version pruning is disabled.
- **128 automated test declarations across 14 Node.js test files.**

These are capabilities present in the proposed PR branch, not in `main`. The consuming product still has to provide a durable, atomic, concurrency-safe inventory adapter and shared cross-process lock.

## Verification status

The previous fully verified implementation head `e869d4537b204cb3dc795d14320da80060e6f50b` passed `npm run verify` with Node.js 26.14.0 on all three GitHub-hosted platforms: Ubuntu 24.04, Windows Server 2025 and macOS 26 (Apple Silicon). See [Brightdesk-Assets validation run 48053041434](https://github.com/conz20/Brightdesk-Assets/actions/runs/48053041434). That result applies to that exact commit only.

The latest implementation PR head `03e68b2a700efa02a4095b11409727082b6fffc3` passed exact-head validation in [Brightdesk-Assets run 48054227879](https://github.com/conz20/Brightdesk-Assets/actions/runs/48054227879). **Ubuntu 24.04 — passed; Windows Server 2025 — passed; macOS 26 (Apple Silicon) — passed.** Each platform checked out the same pinned commit and completed the Node.js 26.14.0 runtime, syntax and automated-test verification on standard GitHub-hosted runners.

These automated results do not qualify native filesystem and recovery behavior, power-loss or disk-full safety, production signing-key operations, a connected product inventory/lock adapter, official resource publication or product runtime integration.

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

No production signing key, live resource endpoint, official speech-model catalogue or real production resource payload is included in the current foundation.
