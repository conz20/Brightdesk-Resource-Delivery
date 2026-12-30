# Consumer integration contract

This page covers **Brightdesk resource payloads**. For the installers of the Suite and the applications, see [APP_PACKAGES.md](APP_PACKAGES.md). Resource Delivery is shared low-level infrastructure. It must not decide when a product downloads, what a user sees, which content is approved or how the desktop product itself is installed, updated or uninstalled.

## Before integrating

The consuming repository must:

- Identify the resource class and its owner (for example, Brightdesk Fonts for fonts, Brightdesk Localization for language resources, or Brightdesk Voice for approved speech models).
- Record publisher, official source, licence and redistribution permissions.
- Publish immutable resource descriptors with stable ID, version, relative logical path, exact byte size and SHA-256.
- Sign the exact manifest bytes with an Ed25519 private key held outside product repositories and customer applications.
- Provision a reviewed trusted public key through the product's controlled trust-root update process.
- Persist the last accepted manifest sequence and SHA-256 digest of the exact signed bytes. Supply these as `minimumSequence` and `minimumManifestSha256` for each verification.
- Store the returned sequence and `manifestSha256` only after successful verification and acceptance.
- Establish key ownership, rotation, revocation and emergency recovery before release.
- Provide an application-owned resource root that is not writable by untrusted local processes.
- Provide a durable, atomic, concurrency-safe inventory adapter. The inventory is security-sensitive ownership state and must never be rebuilt by scanning files.
- Ensure every installed resource works offline after installation.

## Inventory adapter contract

The installer, updater and uninstaller share a consumer-owned inventory with:

- `schemaVersion`
- `manifestSequence` and `manifestSha256`
- per-resource `id`, `version`, physical managed `path`, logical descriptor `logicalPath`, `size`, `sha256`, `consumers` and `ownerApprovedRemoval`.

The inventory adapter must:

1. Read and validate the complete inventory.
2. Save a complete replacement inventory using one durable atomic write or compare-and-swap.
3. Compare the exact expected prior inventory fingerprint supplied by Resource Delivery, as well as the prior manifest sequence and digest.
4. Reject stale writes rather than silently overwriting another product's consumer claim.
5. Use a cross-process lock shared by all products that use the same resource store while uninstall reads ownership, deletes files and commits the inventory.

Resource Delivery passes `expectedManifestSequence`, `expectedManifestSha256` and `expectedInventorySha256` to `persistInventory(nextInventory, expectedState)`. Plans carry that inventory fingerprint; update execution re-reads the inventory under the shared lock and refuses a stale snapshot before downloading. The host adapter must check all three against its current stored state before committing. A normal file write without an atomic replacement/CAS and locking strategy is not sufficient. After the callback returns, update and uninstall read the inventory back through `getCurrentInventory()` while the same shared lock is still held and compare its canonical fingerprint with the intended complete inventory. A no-op or mismatched commit is reported as an error, not success. This read-back check confirms the visible stored state; it does not prove power-loss durability or replace the adapter's atomic compare-and-swap and cross-process locking obligations.


## Built-in inventory store

`createResourceInventoryStore({ directory, lockTimeoutMs })` returns `getCurrentInventory`, `persistInventory` and `withResourceStoreLock`. Together they meet the inventory adapter contract above, so a product can spread them into the install, update, uninstall and recovery options.

- Every product sharing a resource store must pass the same `directory`. It must already exist, be a real directory on a local disk, and be writable only by the application. Network drives are not supported, because their file locking is unreliable.
- It creates `resource-inventory.sqlite` and `resource-store-lock.sqlite` there. Do not delete either file while a Brightdesk application is running.
- The inventory is saved in one SQLite transaction, after comparing the expected sequence, manifest digest and inventory fingerprint. A stale write is rejected.
- A damaged inventory is reported as an error. It is never treated as empty. A missing file is a new, empty inventory.
- Every open runs SQLite `PRAGMA quick_check` before reading or writing. Constraint violations and database-integrity failures stop the operation; they are never treated as an empty inventory.
- The lock is held by the operating system, so it is released if its process crashes. A waiting operation fails after `lockTimeoutMs` (30 seconds by default). The lock is not reentrant: do not start one resource operation inside another.
- It uses Node.js's built-in `node:sqlite`, which Node.js 26 labels a release candidate, so no package dependency is added. It also supports the older API name in Node.js 24, which Electron 45 embeds.

Power-loss, disk-full and packaged-application behavior still need testing before production use.

## Downloader response and destination contract

`downloadResource(resource, options)` performs a GET to the exact descriptor URL with redirects disabled, `Accept: application/octet-stream` and `Accept-Encoding: identity`.

- Only HTTP `200` is accepted. Redirects, partial-content responses and all other status codes are rejected.
- `Content-Encoding` must be absent or `identity`. Encoded responses are rejected rather than relying on transparent transport decompression.
- If `Content-Length` is present, it must be decimal digits and exactly equal the signed descriptor size. Independently, the streamed byte count must exactly equal that size and the SHA-256 must match.
- The destination root must be a real directory, not a symlink. Symlinked path components and symlink/non-regular final targets are rejected.
- An existing regular file is not overwritten. After the temporary file is fully verified and synced, the final name is created by an atomic no-clobber hard link. A target created concurrently causes the download to fail without replacing that file. The temporary and final names are kept in the same directory so the link is on the same filesystem.
- A filesystem that does not support the no-clobber hard-link operation cannot complete the installation; this is a deliberate fail-closed behavior until that target platform is qualified.

The caller must use an application-owned destination that untrusted local processes cannot modify. The no-clobber link protects the final filename from replacement; it does not make a directory writable by an attacker safe against every parent-directory race.

## Plan and update

1. Call `verifySignedManifest` with exact manifest bytes, detached signature, the caller-pinned public key, approved origins, and previously accepted sequence/digest.
2. Build current planner state from the inventory:
   - `sequence = inventory.manifestSequence`
   - `manifestSha256 = inventory.manifestSha256`
   - `inventorySha256 = fingerprintResourceInventory(inventory)`.
  - `resources = inventory.resources` mapped to `id`, `version`, `path: logicalPath`, `size` and `sha256`.
3. Call `planResourceUpdate(currentState, verifiedManifest, { allowedOrigins, maxResourceBytes })`.
4. Review its deterministic `install`, `update`, `unchanged` and `removalCandidates` lists. A missing manifest entry is a removal candidate only; it is never deleted by update.
5. Call `updateResources(plan, options)` to acquire the shared store lock, re-read the inventory, confirm its complete fingerprint still matches the plan, stage all changed resources and atomically persist the new inventory. The supplied `persistInventory` adapter must be concurrency-safe.
6. For any update that changes a resource claimed by another product, provide `authorizeSharedUpdate(approvalRequest)`. The callback receives `resource`, `previousRecord`, `requestingConsumerId` and `affectedConsumers`; return exactly `true` only after the resource owner has approved the exact change and the affected products have been considered. A boolean `allowSharedUpdate` is rejected.

`updateResources` accepts only an update-plan object created by `planResourceUpdate`; a copied or caller-reconstructed object is rejected. Plans are also rejected once their signed manifest expires.

When using `resourceIds` to apply only part of the plan, `advanceManifestState` must be `false`. The updater rejects a partial selection that would otherwise advance the accepted manifest sequence/digest. The accepted sequence advances only when all install, update and unchanged entries in the plan are included.

## Install one resource

Call `installResource(resource, options)` only with a descriptor from the object returned by `verifySignedManifest`. The API confirms the full descriptor matches the verified manifest before download. It writes to an immutable versioned directory and then adds the consumer's ownership claim by committing the inventory.

A single-resource install does not advance the accepted manifest sequence for a larger manifest. The product should commit accepted sequence/digest only when the complete verified manifest/resource update policy has been accepted.

The installer also requires the same cross-process `withResourceStoreLock(operation)` and `getCurrentInventory()` adapters used by every consumer of the shared store. Supply the inventory snapshot used to create the install plan; while holding the lock, Resource Delivery reloads the inventory and rejects the request before downloading if its complete fingerprint has changed. The consumer must supply `persistInventory(nextInventory, expectedState)` as a durable atomic compare-and-swap operation.

The install call cannot grant `ownerApprovedRemoval`. New resources are recorded with that flag set to `false`; an existing trusted inventory value is preserved only while the same version remains installed. A new version starts with removal approval reset to `false`. Only the resource owner's separate approval process may set that flag. Publishing a new immutable version uses a no-clobber hard link from the staging directory; an existing target is never overwritten.

## Resource uninstall

Application removal and resource removal are separate:

- Product repositories own the desktop application's installer, updater and uninstaller (binaries, shortcuts, registrations, application settings and application-specific files).
- Resource Delivery owns only shared resource payloads under `.brightdesk-resource-store/versions/`.

The safe uninstall flow is:

1. Load the current trusted inventory.
2. Call `planResourceUninstall(consumerId, inventory)` and show the exact dry-run result before execution.
3. Acquire the shared cross-process resource-inventory lock.
4. Call `uninstallResources(plan, { root, getCurrentInventory, withResourceStoreLock, authorizeResourceRemoval, persistInventory })`. The owner-provided `authorizeResourceRemoval(resource)` callback must independently confirm the exact resource is approved for physical removal; return exactly `true` only when approved. While holding the shared lock, Resource Delivery obtains every required owner decision before deleting any file. A callback error or cancellation during this preflight aborts without filesystem deletion; an explicit denial is reported and that resource remains in the inventory.
5. Under that lock, the API reloads the current inventory and rejects the plan if any consumer claim or ownership record changed after the dry-run.
6. It releases the requesting consumer's claim. It deletes an individual file only when it is the final consumer, the owner approved removal, the exact managed version-store path is valid, the file is regular, and the current size and SHA-256 still match the inventory.
7. Keep modified files, missing/unknown ownership, symlinks, Windows reparse points, owner-denied deletions and filesystem conflicts untouched and report them. Empty directories are retained.
8. After `persistInventory()` returns, the API reads the inventory back under the same lock and confirms the complete intended fingerprint before reporting success. A mismatch is reported as an error; if a file was already removed, retry remains safe because the missing approved file is treated as already absent.

The `withResourceStoreLock(operation)` adapter must hold one process-safe lock shared by every product using that resource store for the complete callback duration. If a physical file was removed but the inventory compare-and-swap fails, retry with the same inventory state: the uninstaller treats the missing approved file as already absent and completes the inventory update. Install, update, uninstall and recovery must all use this exact shared lock. For inventory-aware empty-version recovery, pass the same `getCurrentInventory()` reader used by the other lifecycle operations; recovery validates that complete snapshot before cleanup. Its `getCurrentInventory()` and `persistInventory(nextInventory, expectedState)` operations must use the same locked storage. An in-memory mutex in one process is not enough. Without the reader, recovery leaves all immutable-version directories untouched.

## Runtime responsibilities

The product must provide:

- An explicit product policy and clear user-facing progress, cancellation and error messages.
- Approved HTTPS origins and conservative size limits.
- A secure application-owned root.
- A durable cross-process inventory lock and atomic compare-and-swap persistence adapter.
- Offline access to already-installed resources.
- Startup behavior that ignores unreferenced staging/version directories and uses only inventory-referenced versions.
- Tests for cancellation, interrupted writes, stale concurrent updates, disk-full errors, permission failures, crash recovery, offline restart and rollback.

## Adoption sequence

1. Review and approve manifest, resource descriptor and inventory formats.
2. Integrate the inventory adapter and cross-process lock in one low-risk consumer.
3. Qualify downloader, installer and uninstaller on Windows, macOS and Linux.
4. Test online install, offline reuse, update failure, stale concurrent writes, shared resources, uninstall preview, modified-file protection and restart.
5. Review evidence and then adopt in further consumers individually.

Do not bulk-edit the Suite or ten product repositories. Resource Delivery implementation does not by itself approve any product integration or resource payload.
