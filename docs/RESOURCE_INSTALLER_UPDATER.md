# Resource installer and updater contract

**Status: design and acceptance contract. This document does not claim that the installer or updater APIs are implemented.**

## Scope

Brightdesk-Resource-Delivery owns the shared, low-level lifecycle for approved Brightdesk resources:

1. **Downloader** — retrieve bounded bytes from an exact caller-approved HTTPS origin; reject redirects; stream to a temporary file; verify exact size and SHA-256.
2. **Installer** — stage an already verified resource, validate its target and ownership, activate it without exposing partial content, preserve the last known-good version, and recover safely from interruption.
3. **Resource updater** — compare a locally accepted resource manifest with a newly verified manifest, identify additions/updates/removals, download and stage changes, and activate only after all required checks pass.

These are resource operations, not customer application deployment.

## Explicit ownership boundary

This repository must **not** become the installer or updater for the Brightdesk desktop applications themselves.

- Brightdesk-Suite and each of the ten product repositories own application installation, application update UX, release channels, application version policy, and platform packaging.
- Brightdesk-Release-Tools owns release artifact and release-manifest auditing. Resource Delivery must not publish releases or replace that audit.
- Brightdesk-Localization owns language catalogues, locale metadata, translations, dictionaries, provenance and licensing.
- Brightdesk-Fonts owns font catalogue, font binaries, provenance and licensing.
- Brightdesk-Voice owns speech capability and model-selection policy; Resource Delivery may transport approved model payloads only after the owning team approves their descriptors and licences.
- Brightdesk-Services remains optional and must never be required by a customer installation or runtime.

## Required lifecycle

### 1. Check and plan

- Verify the exact signed manifest bytes with a caller-pinned Ed25519 public key.
- Enforce manifest expiry, schema, key identifier, monotonic sequence and exact-byte digest rollback protection.
- Require the consumer to persist the accepted sequence and manifest digest durably.
- Compare resource identity, version, target platform/architecture where applicable, size and digest.
- Reject duplicate IDs, conflicting paths, unapproved origins, unsupported platforms and ambiguous downgrade requests.
- Produce a deterministic plan without changing installed files.

### 2. Download and stage

- Use the existing bounded streaming downloader.
- Download only resources selected by the verified plan.
- Stage into an application-owned directory that is not writable by untrusted processes.
- Keep staged files separate from the active resource set.
- Verify the final byte count and SHA-256 before a staged item can be considered installable.
- Support cancellation and progress reporting without leaving partial active files.
- Never accept arbitrary URLs or resource metadata from customer documents or other untrusted application content.

### 3. Install and activate

- Validate every destination component, including Windows reparse points as well as POSIX symbolic links.
- Do not follow links outside the designated resource root.
- Never overwrite an active resource in place while it may be in use.
- Prefer immutable versioned resource directories and a small activation record/pointer that can be replaced using a platform-qualified operation.
- Where a platform cannot provide the required atomicity, use an explicit recoverable transaction protocol; do not claim atomic installation based only on a successful rename.
- Keep the previous known-good version until the new version has been activated and verified.
- Ensure activation records are written with restrictive permissions, flushed as required, and validated when read.
- Do not execute downloaded resources as code as part of installation.

### 4. Update and rollback

- Treat update as a transaction across the selected resource set.
- Do not expose a partially updated set when several resources must remain version-compatible.
- Record transaction state so startup recovery can distinguish staged, activating, active and rollback-required states.
- On download, verification, disk-space, permission, activation or restart failure, retain or restore the previous known-good resource set.
- Never lower the accepted manifest sequence to make an older manifest appear current.
- Resource rollback to a previously installed payload is allowed only under an explicit consumer policy and must not weaken manifest anti-rollback state.
- Removal must be separately planned, ownership-checked and recoverable; never delete files outside the managed resource root.
- Provide offline operation using the last successfully activated resource set.

## API shape (proposed, not implemented)

The public API should remain small and explicit. Proposed exports:

- `planResourceUpdate(currentState, verifiedManifest, options)`
- `installResource(resource, options)`
- `updateResources(plan, options)`
- `recoverResourceTransaction(options)`

The exact signatures, return types and persistence format must be finalized alongside implementation and tests. Callers must supply an application-owned root, platform policy, approved origins, size limits, durable state adapter and cancellation signal. No hidden global state, background network polling, telemetry, account, cloud service or automatic customer-content scanning is permitted.

The existing `downloadResource` remains the transport primitive. Installer and updater code must call it rather than reimplementing network handling or weakening its validation.

## Required test and qualification gates

- Plan generation is deterministic and does not mutate installed state.
- Valid first install; same-version no-op; valid update; multiple-resource update.
- Reject invalid signature, expired manifest, sequence rollback, same-sequence digest mismatch, duplicate IDs/paths and unapproved origins.
- Reject traversal, symlinks and Windows reparse points at every path component and activation record.
- Interrupted download, cancellation, checksum mismatch, truncated/oversized body and redirect leave active resources unchanged.
- Disk full, permission denied, process termination and simulated power loss at every transaction phase recover to either the complete old set or complete new set, never a mixed/partial set.
- Existing resource in use is not destructively replaced.
- Explicit downgrade and removal policy tests.
- Offline restart and reuse of the last known-good resources.
- Exact pinned-runtime tests plus Windows, macOS and Linux filesystem qualification.
- No paid runner, paid service or personal-computer dependency is introduced.

## Delivery sequence

1. Complete and review the downloader and signed-manifest foundation.
2. Implement the resource installer and transaction/recovery state machine.
3. Implement the manifest comparison and resource updater.
4. Qualify filesystem and crash-recovery behavior on all supported desktop platforms.
5. Integrate one low-risk resource class with its owning repository.
6. Integrate other resource owners individually after evidence and review.

**Production rule:** a design document, passing unit tests, or a local smoke test is not production approval. Do not publish or integrate until security, platform, recovery and exact-head CI gates pass.
