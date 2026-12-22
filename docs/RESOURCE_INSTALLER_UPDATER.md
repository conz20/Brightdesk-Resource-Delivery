# Resource installer, updater and uninstaller

**Status: first implementation is on the draft pull request. It is not yet production-approved or qualified on Windows, macOS and Linux.**

## Scope

Brightdesk-Resource-Delivery owns the shared, low-level lifecycle for approved Brightdesk resources:

1. **Downloader** — retrieve bounded bytes from an exact caller-approved HTTPS origin; reject redirects; stream to a temporary file; verify exact size and SHA-256.
2. **Installer** — install a verified descriptor into an immutable, versioned directory; persist its ownership record only after the payload has been verified and staged.
3. **Resource updater** — compare installed state with a verified manifest; stage every changed resource; make the new resource set active through one durable inventory commit.
4. **Resource uninstaller** — release a product's ownership claim and delete only exact, unchanged files in the managed version store after all consumer claims have been released and the resource owner has approved removal.

These are resource operations, not customer application deployment.

## Explicit ownership boundary

This repository must **not** become the installer, updater or uninstaller for the Brightdesk desktop applications themselves.

- Brightdesk-Suite and each of the ten product repositories own application installation, application update UX, application uninstall UX, release channels, application version policy and platform packaging.
- Brightdesk-Release-Tools owns release artifact and release-manifest auditing. Resource Delivery must not publish releases or replace that audit.
- Brightdesk-Localization owns language catalogues, locale metadata, translations, dictionaries, provenance and licensing.
- Brightdesk-Fonts owns font catalogue, font binaries, provenance and licensing.
- Brightdesk-Voice owns speech capability and model-selection policy; Resource Delivery may transport approved model payloads only after the owning team approves their descriptors and licences.
- Brightdesk-Services remains optional and must never be required by a customer installation or runtime.

## Implemented API

### Plan

`planResourceUpdate(currentState, verifiedManifest, options)`

- Requires an explicit approved-origin list and bounded resource size.
- Validates stored and target descriptors, duplicate IDs and path conflicts.
- Rejects a lower manifest sequence and a different digest reusing the accepted sequence.
- Returns deterministic `install`, `update`, `unchanged` and `removalCandidates` lists.
- **Never deletes a resource.** Entries missing from the new manifest remain removal candidates for a separate, reviewed uninstall decision.

The `verifiedManifest` input must be the result of `verifySignedManifest`, not caller-created JSON. Verifier-issued trust markers prevent hand-built manifest objects from being accepted, and verified manifests are rejected after their expiry.

### Install one resource

`installResource(resource, options)`

- Requires the descriptor to exactly match an entry in the caller-verified manifest.
- Writes into `.brightdesk-resource-store/versions/<sha256(NFC-lowercase(resource.id))>/<sha256(resource.version)>/<logicalPath>`; it does not overwrite a previous version in place.
- Reuses an existing version only after checking regular-file type, stable file identity, exact size and SHA-256.
- Requires the shared `withResourceStoreLock(operation)` and `getCurrentInventory()` callbacks. The current inventory is re-read while the lock is held; a stale full-inventory fingerprint is rejected before any download.
- Publishes the staged payload with an atomic no-clobber hard link into the immutable version directory. An existing or concurrently created target is never replaced. A filesystem that cannot create the required hard link fails closed.
- Adds the consumer claim to the inventory only after the payload has been verified and staged and after the current inventory snapshot has been revalidated.
- Does not allow the consuming product to set `ownerApprovedRemoval`. New records default to `false`; an existing trusted owner-approval value is preserved. The field can only be established by the resource owner's trusted inventory process.
- Does not advance the inventory's accepted manifest sequence when installing only one item from a larger manifest.

### Update a resource set

`updateResources(plan, options)`

- Accepts a plan produced by `planResourceUpdate`.
- Validates the plan against the current inventory and checks that changed descriptors are in its verified resource list.
- Stages all changed payloads before changing the active inventory.
- Persists the complete new inventory once, with the expected prior manifest sequence, manifest digest and canonical full-inventory fingerprint supplied to the persistence adapter.
- Retains resources missing from the new manifest; their removal is not automatic.
- Replacing a payload still claimed by another product requires an `authorizeSharedUpdate(approvalRequest)` callback. The callback receives the exact proposed descriptor, the previous inventory record, the requesting consumer ID and the other affected consumer IDs. The update proceeds only when the callback returns exactly `true`; the legacy `allowSharedUpdate` boolean is rejected. This callback must represent the resource owner's approval process, not a consumer-controlled switch. All descriptors are validated and all required owner approvals are collected before the updater starts staging or downloading any batch item.
- A targeted update selected with `resourceIds` cannot advance the accepted manifest sequence unless it includes every install, update and unchanged entry in the plan. For an intentional partial batch, pass `advanceManifestState: false`; the current sequence and digest remain unchanged so the remaining resources can still be planned against that manifest.
- Resource versions are immutable: the same resource ID and version cannot be reused with different bytes or a different logical path.
- Does not accept a caller-supplied `ownerApprovedRemoval` value. It preserves an existing owner-controlled value only when the same resource version remains installed; a new version starts with removal approval set to `false`. A consumer cannot carry an old version's removal approval onto different payload bytes.

**Persistence requirement:** the caller's `persistInventory(nextInventory, expectedState)` adapter must provide one durable atomic write or compare-and-swap. Resource Delivery supplies the expected previous sequence, digest and `expectedInventorySha256`, computed by the exported `fingerprintResourceInventory()` helper. The adapter must compare all three before committing; it cannot make a non-atomic caller adapter safe. After the commit callback returns, the updater reads the inventory back under the same lock and compares its canonical fingerprint with the intended inventory before returning success. If the callback returns without persisting the requested state, the update fails closed. If staging fails, the old inventory remains active. A version folder staged before a later batch failure may remain as an unreferenced orphan; it is not activated and is not automatically deleted.


### Conservative staging recovery

`recoverResourceStore({ root, withResourceStoreLock, getCurrentInventory, maxAgeMs, orphanVersionMaxAgeMs, now, signal })`

- Acquires the same cross-product resource-store lock used by installation, updating and uninstall.
- Removes only old directories under `.brightdesk-resource-store/staging/` whose installer-created `.brightdesk-stage.json` marker is valid and older than the configured age (24 hours by default).
- When `getCurrentInventory()` is supplied, reads and validates the complete inventory while holding that lock before any cleanup. It removes only old, empty leaf version directories whose exact ID/version hash path is not referenced by any inventory record (24-hour orphan grace period by default).
- If `getCurrentInventory` is not supplied, immutable-version pruning is disabled. Referenced, recent, non-empty, malformed, symlinked and otherwise uncertain entries are retained. Pruning uses non-recursive `rmdir`; it never deletes a payload file or recursively removes a version directory.
- Reads at most 4 KiB of marker metadata. The marker is opened without following a symbolic link where the platform supports that flag, and the opened file's identity, size and modification metadata are checked before and after the bounded read.
- Retains recent, unknown, unmarked, malformed, oversized, changed-during-read, symlinked and otherwise unsafe entries.
- Does not infer ownership from folder contents or delete non-empty immutable version directories. A narrow empty-directory cleanup is allowed only against a validated inventory snapshot obtained under the shared lock.

The recovery helper performs conservative marker-backed staging cleanup and optional inventory-aware cleanup of old empty orphan version directories; it is not complete recovery of non-empty orphan payloads or proof of crash/power-loss safety. It still needs exact-runtime and Windows/macOS/Linux qualification.

### Plan and execute resource uninstall

`planResourceUninstall(consumerId, inventory)` is read-only and returns three groups:

- `delete`: last consumer, with explicit owner approval for physical removal.
- `releaseOnly`: another consumer still claims the resource.
- `retainByOwner`: last consumer is released, but the owner has not approved physical removal.

`uninstallResources(plan, options)` requires `getCurrentInventory`, `withResourceStoreLock` and `persistInventory` callbacks. When the dry-run includes physical deletions, it also requires an owner-provided `authorizeResourceRemoval(resource)` callback that returns exactly `true` for the exact resource at execution time. While the shared cross-process lock is held, the uninstaller revalidates the full inventory and obtains every required owner decision before the first filesystem deletion. A callback error or cancellation during this pre-approval phase aborts without deleting any file. A denial is reported as a conflict and that resource is retained; other individually approved resources may proceed. It rejects copied or reconstructed uninstall plan objects and requires the exact canonical inventory fingerprint created by the dry-run. It only considers paths under `.brightdesk-resource-store/versions/<sha256(NFC-lowercase(resource.id))>/<sha256(resource.version)>/<logicalPath>`. Both 64-character hash segments must match the NFC-normalised, lowercased resource ID and NFC-normalised version, and the physical path suffix must exactly match the recorded logical path. Before unlinking, it checks every directory component, rejects links and non-regular files, and verifies the exact file size and SHA-256. It deletes individual files only; it does not recursively delete directories.

The persistence adapter receives `expectedManifestSequence`, `expectedManifestSha256` and `expectedInventorySha256`. The fingerprint is deterministic JSON SHA-256 with recursively sorted object keys and preserved array order; use `fingerprintResourceInventory()` rather than inventing a second serialization. After `persistInventory()` returns, the uninstaller reads the inventory back while the shared lock is still held and confirms the complete intended fingerprint before reporting success. A missing or mismatched read-back is an error. If an approved file was deleted but the inventory commit failed or could not be confirmed, the retained old inventory can be safely reconciled on retry because the missing file is treated as already absent. Empty directories are retained.

## Inventory format

The installer, updater and uninstaller share a consumer-owned inventory:

```json
{
  "schemaVersion": 1,
  "manifestSequence": 0,
  "manifestSha256": null,
  "resources": [
    {
      "id": "language-en-AU",
      "version": "1.0.0",
      "path": ".brightdesk-resource-store/versions/<id-hash>/<version-hash>/packs/en-AU.bin",
      "logicalPath": "packs/en-AU.bin",
      "size": 1234,
      "sha256": "<64-character-sha256>",
      "consumers": ["brightdesk-pages"],
      "ownerApprovedRemoval": false
    }
  ]
}
```

The example is illustrative, not a real payload or production manifest. The product must store this inventory in a location writable only by the product and its installer, and commit updates atomically. The public `fingerprintResourceInventory(inventory)` helper computes the canonical fingerprint required by compare-and-swap adapters. The inventory is security-sensitive ownership state; do not reconstruct it by scanning folders.

## Required safety rules

- The consumer supplies a real, application-owned root that untrusted local processes cannot modify.
- No arbitrary URLs, downloaded-code execution, background polling, telemetry, account, cloud service or customer-document scanning.
- Keep the previous resource set active until every changed payload has passed size and digest verification.
- Never lower the accepted manifest sequence to make an older manifest appear current.
- Shared resources remain while another product still claims them.
- A modified, replaced, missing-ownership or unknown file is never deleted.
- User documents, preferences, application binaries, shortcuts and other product-owned files are outside this repository's uninstall scope.
- Physical deletion requires a final consumer release, `ownerApprovedRemoval: true` in the trusted inventory, and a fresh `authorizeResourceRemoval(resource)` approval from the resource owner during execution. The inventory flag alone is not sufficient. Uninstall execution must re-read the inventory inside a cross-process lock shared by all products using the same resource store.
- Product application uninstallers remain in their own product repositories.

## Known limitations and release gates

The first implementation is not yet production-ready:

- The caller's atomic inventory adapter and shared cross-process resource-store lock have not been integrated or qualified.
- A crash can leave an unreferenced immutable version folder or staging folder. Active inventory is unchanged unless its atomic persistence callback commits. `recoverResourceStore()` removes old, validly marked staging directories and, when given the locked current inventory, prunes only old empty unreferenced version directories. Non-empty orphan payload directories and unknown staging entries are retained.
- Filesystem race protection assumes the managed root is not writable by untrusted processes. Windows reparse-point behavior and POSIX symlink behavior need platform qualification.
- Installer publication now uses same-filesystem hard links rather than rename-overwrite semantics. Hard-link creation, file-handle checks, no-clobber behavior and failure cleanup still need Windows, macOS and Linux testing, including interruption and disk-full cases.
- The uninstaller deletes individual verified files and intentionally leaves empty directories. A later install of the same version reuses its leftover version directory only when that directory contains nothing but real directories; any file or link inside it stops the install without changing it. The same rule lets an install retry after an interruption that happened before the file was published. Directory cleanup and owner-retained cache cleanup are separate future work.
- Production signing-key ceremony, trusted-key distribution, rotation, revocation and emergency recovery are not implemented.
- No product repository integration or official resource publication is included.

Required before production: exact pinned-runtime suite; Windows/macOS/Linux filesystem tests; symlink/reparse-point and replacement race tests; crash/disk-full/permission tests; atomic inventory adapter integration; uninstall conflict and shared-consumer tests; resource provenance/licence approval; signed-key operational review; one consumer integration at a time.

**Production rule:** passing unit tests or a local smoke test is not production approval. Do not publish or integrate until all platform, security, recovery and exact-head CI gates pass.
