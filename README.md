# Brightdesk Resource Delivery

Shared, secure resource downloading, installation, updating and ownership-checked cleanup infrastructure for Brightdesk.

> **Status: implementation foundation on a draft pull request — not production-approved.** The implementation head `e869d4537b204cb3dc795d14320da80060e6f50b` passed exact-head Node.js 26.14.0 runtime, syntax and automated-test verification on Ubuntu 24.04, Windows Server 2025 and macOS 26 (Apple Silicon) through Brightdesk-Assets run [48053041434](https://github.com/conz20/Brightdesk-Assets/actions/runs/48053041434). That verified revision includes signed-manifest duplicate-key rejection, bounded staging-marker reads, cancellation checks immediately before staging deletion, and inventory commit read-back checks. This does not qualify native filesystem behaviour or power-loss recovery, nor approve production signing keys, customer resource publication, a connected product inventory adapter or product runtime integration. Revalidate later implementation changes at their exact head.

## Purpose and ownership

This is private engineering infrastructure, not an eleventh Brightdesk product. It manages approved, non-customer-content resources such as language packs, approved fonts and other owner-approved payloads.

- **Resource Delivery:** signed-manifest verification, approved-origin transport, bounded downloads, integrity checks, immutable resource storage, update planning/application and ownership-checked resource cleanup. Resource IDs use NFC-normalised lowercase identity for version-directory hashing, preventing case/Unicode path mismatches.
- **Brightdesk-Suite and the ten products:** own desktop application installers, application updaters, application uninstallers, release UX, channels, version policy and platform packaging.
- **Brightdesk-Localization:** owns language catalogues, locale metadata, translations, dictionaries, provenance and licensing.
- **Brightdesk-Fonts:** owns the font catalogue, binaries, provenance and licensing.
- **Brightdesk-Voice:** owns speech capability and model selection; Resource Delivery may transport only approved model payloads.
- **Brightdesk-Release-Tools:** owns release artifact and release-manifest auditing.
- **Brightdesk-Engine:** remains local/offline and is not given a network client.
- **Brightdesk-Services:** remains optional and is never a required customer runtime dependency.

No customer documents, telemetry, advertisements, analytics, accounts, cloud storage, collaboration, remote AI or arbitrary third-party URLs are permitted.

## Implemented modules

- **resource-manifest.mjs:** descriptor validation and safe portable relative paths.
- **signed-manifest.mjs:** Ed25519 verification, duplicate JSON-key rejection, expiry, key identity and sequence/digest rollback checks.
- **resource-downloader.mjs:** bounded HTTPS download requiring HTTP 200, identity content encoding, streaming, progress, cancellation, exact size and SHA-256. It refuses to replace an existing destination and atomically creates the final file name without clobbering a file created concurrently.
- **resource-update-plan.mjs:** deterministic install/update/unchanged/removal-candidate planning. Missing manifest entries are not automatically deleted.
- **Batch resource updater:** stages every changed payload before one inventory activation commit, requires owner approval for changes to resources claimed by other products, and prevents partial updates from advancing the manifest sequence.
- **resource-installer.mjs:** single-resource installation into immutable versioned storage. It requires the shared store lock and a fresh inventory read, rechecks the complete inventory fingerprint before downloading, verifies existing payloads before reuse, and publishes new payloads with an atomic no-clobber hard link. A consuming product cannot set the resource-owner removal approval flag during installation.
- **resource-uninstaller.mjs:** read-only dry-run, consumer-claim release, deletion of exact unchanged files only inside Resource Delivery's managed version store, and locked inventory read-back before reporting a successful removal.
- **resource-inventory-fingerprint.mjs:** canonical JSON SHA-256 fingerprints for atomic inventory compare-and-swap adapters.
- **resource-recovery.mjs:** conservative cleanup of old, validly marked staging directories; with the current inventory read under the shared lock, it can also remove old empty unreferenced version directories without recursively deleting payloads. Non-empty and uncertain directories are retained.

See the resource lifecycle contract in docs/RESOURCE_INSTALLER_UPDATER.md for API signatures, inventory format, ownership rules and current limitations.

## Inventory and persistence

The installer, updater and uninstaller use one consumer-owned JSON inventory containing manifest sequence/digest, resource ID/version, physical managed path, logical path, byte size, SHA-256, consumer claims and owner removal approval.

The product must provide a persistInventory(nextInventory, expectedState) callback that performs one durable atomic write or compare-and-swap, a getCurrentInventory() reader, and one cross-process withResourceStoreLock(operation) shared by every product using the same resource store. Resource Delivery supplies the expected prior manifest sequence, digest and canonical full-inventory fingerprint; fingerprintResourceInventory() is exported for the adapter. Updater and uninstaller read the complete inventory back under the same lock after persistence and refuse to report success unless its canonical fingerprint matches the intended state. This confirms visible state, not power-loss durability; the adapter must still implement a genuinely durable atomic compare-and-swap. A plain non-atomic write is not sufficient. The inventory must be stored in an application-owned location not writable by untrusted local processes; it must never be reconstructed by scanning files.

Multi-resource updates stage every changed payload first and then make the inventory change in one commit. A failure during staging leaves the old inventory active. A completed version directory can remain unreferenced after a later batch failure. `recoverResourceStore()` removes old staging directories with valid installer markers and, only when supplied a current inventory reader under the shared lock, old empty unreferenced version directories. It uses non-recursive directory removal: any version directory containing a file or subdirectory is retained, as are referenced, recent, malformed or uncertain entries. Without the inventory reader, version pruning is disabled.

Uninstall planning separates shared resources, owner-retained resources and files eligible for removal. Installer, updater, uninstaller and staging recovery must all use the same cross-process resource-store lock. Execution reloads the inventory under a cross-process lock shared by all products using the resource store, rejecting stale dry-run plans before deleting anything. The uninstaller only deletes exact digest-matching regular files whose inventory path is inside .brightdesk-resource-store/versions/. Modified files, symlinks, unsafe path components and customer files are left untouched. Empty directories are intentionally retained.

## Application installer boundary

This repository does not install, update or uninstall Pages, Sheets, Decks, Notes, Database, Forms, Lists, Planner, To Do or Workspace. Their application installers/updaters/uninstallers belong in their respective product repositories. Resource Delivery only manages shared resource payloads used by those applications.

## Development

Requirements: Node.js 26.14.0.

Run node --version and npm run verify from a checkout. There are no runtime or development package dependencies. The verify script enforces the exact runtime, checks syntax for all modules and runs the Node built-in test suite. The GitHub Actions Quality workflow defines the same verification command on sequential Ubuntu 24.04, Windows Server 2025 and macOS 26 Apple Silicon runners with exact Node.js 26.14.0. Draft pull requests skip that private workflow. The implementation head listed above passed the isolated Brightdesk-Assets validation on all three GitHub-hosted platforms; the private Quality workflow skip is not counted as a pass. Revalidate later implementation changes at their exact head. Automated suite results do not replace native filesystem/recovery qualification, security review or product integration.

## Production release gates

Do not integrate or release this package to customer applications until:

1. The full suite passes on the exact pinned Node.js runtime at the exact PR head.
2. Windows, macOS and Linux filesystem, link/reparse-point, replacement, cancellation, permission, disk-full and crash tests pass.
3. The product-provided inventory adapter is implemented, durable, atomic and concurrency-safe.
4. Marker-backed staging recovery, idempotent interrupted-uninstall handling and conservative orphan-version cleanup are implemented in the draft. With the complete current inventory reader under the shared lock, recovery may remove only old, empty unreferenced version directories; without that reader, version pruning is disabled. Non-empty payload directories are never recursively deleted. Exact-runtime, native filesystem, crash and power-loss qualification remain outstanding.
5. Production signing-key creation, trusted-key distribution, rotation, revocation and emergency recovery are approved.
6. Resource owners approve provenance, licences and redistribution terms.
7. One low-risk consumer integrates the package with offline, rollback and restart tests.
8. Human security and release approval is recorded.

No production key, live resource endpoint or real resource payload is included in this foundation.

## Speech-recognition model resources

The speech-model delivery contract is documented in [Speech-model resource delivery](docs/SPEECH-MODEL-RESOURCE-DELIVERY.md). Brightdesk-Voice retains ownership of recognition capability, model-pack manifests, measured quality and admission decisions. Resource Delivery provides the shared transport and local resource lifecycle only. The speech catalogue, signing-key operations, approved model packs and product integration are not yet implemented.

The shared speech resource store must use the same immutable version directories and consumer-owned inventory described above. All products share one store and cross-process inventory lock; removing one product releases only its own claim and must not delete a speech model still used by another product.
