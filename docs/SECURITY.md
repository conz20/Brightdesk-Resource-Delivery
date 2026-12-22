# Security and threat model

## Protected assets

- Integrity of approved language packs, fonts and other signed Brightdesk resource payloads.
- Files outside the application-owned Resource Delivery root.
- Customer documents, preferences and local product data.
- The resource ownership inventory and shared consumer claims.
- Availability and disk space on customer devices.

## Trust boundaries

The caller supplies a verified manifest, an explicit allowlist of exact HTTPS origins, an application-owned filesystem root and a trusted inventory adapter. Network data remains untrusted until its byte count and SHA-256 match the descriptor.

A checksum proves only that bytes match a descriptor. It does not prove the descriptor is authentic. The production signing-key process, trusted-key distribution, rotation, revocation and emergency recovery are separate mandatory release gates.

The filesystem code assumes the designated resource root and inventory are not writable by untrusted local processes. Node path checks cannot eliminate every race against a hostile process that can replace directory entries. Products must enforce operating-system permissions and use a process-safe shared inventory lock for uninstall.

## Implemented controls

### Manifest and plan trust

- Exact manifest bytes are verified with Ed25519 against a caller-supplied trusted public-key map before JSON parsing.
- Duplicate JSON object keys, including escaped spellings that decode to the same property name, are rejected before parsing to prevent ambiguous signed-manifest interpretation.
- Key ID, schema version, canonical UTC issue/expiry timestamps and maximum validity period are checked.
- Rollback state is the accepted sequence plus SHA-256 digest of the exact accepted manifest bytes. Lower sequences are rejected; equal sequences require an identical digest.
- Verified result objects are tracked privately by the verifier. A plain caller-created object cannot be passed to the update planner as a verified manifest.
- Update plans are tracked privately by the planner, tied to the signed manifest expiry and rejected if copied/reconstructed or expired.
- Duplicate IDs and case/Unicode-normalised install paths are rejected.

### Download and install

- Exact HTTPS origin allowlist; credentials, query strings, fragments and redirects are rejected. Only HTTP 200 is accepted; partial-content and other 2xx responses are rejected.
- The request asks for identity content encoding and rejects compressed/encoded responses so transport decoding cannot silently change the bytes being checked.
- A supplied HTTP Content-Length must contain decimal digits only and exactly match the descriptor size.
- Resource size is positive and bounded by both the descriptor and the caller's configured maximum.
- Portable relative paths reject traversal, absolute paths, Windows drive paths, reserved device names and invalid filename characters.
- Downloads stream to an exclusive temporary file with restrictive permissions. Exact byte count and SHA-256 are checked before the file is synced and closed.
- A pre-existing destination file is rejected. Final installation uses an atomic no-clobber hard link, so a target created by another process during download is not overwritten. Filesystems that cannot create the required hard link fail closed.
- Abort signal and progress callback are supported; failed downloads remove their temporary file.
- Installed payloads are published to immutable version directories under `.brightdesk-resource-store/versions/<id-hash>/<version-hash>/...` with an atomic no-clobber hard link. A pre-existing or concurrently created final path is never replaced; unsupported hard-link operations fail closed.
- Existing version files are rechecked for regular-file type, stable device/inode, exact size and SHA-256 before reuse.
- A single-resource install requires the shared resource-store lock and reloads the full inventory under that lock before any download. The current inventory fingerprint must still match the plan.
- A consuming product cannot set `ownerApprovedRemoval` during installation. New resource entries default to owner approval `false`; an existing value is preserved from trusted inventory.
- A batch update stages all changed resources before calling the inventory adapter once to activate the new resource set.
- Updating a resource claimed by other products requires a resource-owner `authorizeSharedUpdate(approvalRequest)` callback that returns exactly `true` for each changed shared resource. A consumer-supplied boolean cannot bypass this authorization. The updater validates the batch and obtains every required approval before starting any download, so a later denial cannot leave earlier batch items staged.
- A partial `resourceIds` update cannot advance the accepted manifest sequence/digest. The updater requires `advanceManifestState: false` until every planned install, update and unchanged entry is included.
- A new resource version does not inherit the previous version's `ownerApprovedRemoval` value; the new record resets it to `false`.
- The inventory adapter receives expected prior manifest sequence, manifest digest and full inventory digest for atomic compare-and-swap.
- After persistence callbacks return, updater and uninstaller re-read the complete inventory under the same shared lock and compare its canonical fingerprint with the intended state. A no-op or mismatched write is not reported as success. Read-back confirms visible state but cannot prove power-loss durability.

### Uninstall and ownership

- Resource uninstall and store recovery operate only under the shared resource-store lock and from explicit managed state; resource uninstall operates only from an explicit inventory; it does not scan folders to guess ownership. Uninstall plan objects are privately branded by the dry-run planner so copied or reconstructed objects are rejected.
- Inventory paths are restricted to `.brightdesk-resource-store/versions/<sha256(NFC-lowercase(resource.id))>/<sha256(NFC(resource.version))>/<logicalPath>`. The ID hash uses NFC-normalised lowercase text; the version hash uses NFC-normalised text. Both hash segments must match the inventory ID/version, and the physical suffix must exactly equal the separately validated logical path.
- A product releases only its own consumer claim. Shared resources are not physically deleted while another consumer remains.
- Physical removal requires the final consumer claim, `ownerApprovedRemoval: true` in the trusted inventory, and a fresh owner-provided `authorizeResourceRemoval(resource)` callback returning exactly `true` during the locked execution. The inventory flag alone does not authorize deletion. The uninstaller preflights every required owner decision under the shared lock before the first filesystem deletion; callback failure or cancellation during preflight cannot cause a partial deletion.
- A dry-run plan is generated before removal.
- Before unlinking, every path component is checked with filesystem metadata; links and non-directory components are rejected.
- The target must be a regular file with the exact inventory size and SHA-256. The opened file's device/inode is compared with the path metadata, and the path is checked again before unlink.
- Only individually verified files are unlinked. The uninstaller never recursively deletes a directory.
- The uninstaller re-reads the complete inventory under a required cross-process lock and rejects a stale plan if ownership claims have changed since dry-run.
- Inventory persistence receives the expected complete inventory fingerprint and prior manifest sequence/digest.
- If a verified file has been unlinked but atomic inventory persistence fails, the retained inventory can be safely reconciled on retry because a missing approved file is treated as already absent.
- A missing file is treated idempotently. Modified files, owner-denied deletions and filesystem conflicts remain in the inventory and are reported.

## Known limitations — not production-ready

- Production signing-key generation, public-key distribution, rotation, revocation and emergency recovery are not implemented.
- `createResourceInventoryStore()` implements the inventory and cross-process lock contracts, but no product repository has integrated or qualified it yet. Its fingerprint check detects damage, not deliberate tampering: anyone who can write to its directory can change the inventory.
- The code cannot make an arbitrary caller adapter durable or atomic. The adapter must implement compare-and-swap of the full inventory digest.
- Batch staging can leave an unreferenced version directory after interruption. Active inventory remains unchanged unless the commit callback succeeds. `recoverResourceStore` removes only old, validly marked staging directories and, when supplied a complete inventory reader under the shared store lock, old empty version directories that are not referenced by inventory. It uses non-recursive `rmdir`; non-empty version directories, referenced directories, recent entries, unmarked/invalid staging entries and uncertain paths are retained. Without the inventory reader, immutable-version pruning is disabled.
- The uninstaller removes individual files only and intentionally leaves empty directories. Owner-retained cache cleanup and directory pruning are separate work.
- POSIX symlink and Windows reparse-point behavior, file replacement races, open-file semantics, permissions, disk-full handling, process termination and power-loss recovery need Windows/macOS/Linux qualification.
- A hostile local process that can modify the application-owned resource root can race path checks. Products must restrict write access; code checks alone are not a substitute for OS ownership/permissions.
- The installer and uninstaller do not implement platform-native application installation or application removal.
- No official resource publication or product consumer integration exists in this foundation.

## Security rules

Never accept arbitrary URLs from customer content. Never download customer documents. Never follow redirects. Never execute downloaded data as code. Never weaken signature, hash, size, ownership or rollback checks to make a resource install succeed. Never delete unknown or modified files. Never add telemetry, ads, analytics, accounts, cloud storage or remote AI. Never use a third-party resource host unless Brightdesk explicitly approves and records it.
