# Architecture

## Resource lifecycle

1. A product retrieves exact manifest bytes and a detached signature from an official Brightdesk resource location.
2. The product supplies those bytes, the signing key ID, detached signature and a locally trusted public-key map to the verifier.
3. Resource Delivery verifies Ed25519 over the exact bytes before parsing JSON, then checks schema, key identity, expiry, sequence/digest rollback state and descriptor uniqueness.
4. The product builds a deterministic update plan from the accepted local inventory and verified manifest.
5. The downloader retrieves only approved HTTPS descriptors with redirects disabled, requires a complete HTTP 200 response and identity content encoding, and requests identity encoding from the server. It streams into an exclusive temporary file, verifies exact size and SHA-256, then creates the final name with an atomic no-clobber hard link so an existing or concurrently created target is never replaced.
6. The single-resource installer publishes verified payloads into immutable versioned directories under the managed Resource Delivery store using an atomic no-clobber hard link; an existing destination is never replaced.
7. The updater validates the full batch and obtains the resource owner's approval for every changed resource claimed by other products before downloading anything. It stages all changed resources before asking the consumer's inventory adapter to atomically commit the complete new inventory and accepted manifest sequence/digest.
8. The product resolves active resources from its inventory and keeps its existing offline resource set until the inventory commit succeeds.
9. The uninstaller creates a dry-run plan from the ownership inventory. It releases the requesting product's claim and only unlinks a file after checking the managed path, filesystem type, exact size and SHA-256.

## Module responsibilities

- `resource-manifest.mjs`: descriptor validation and safe path containment.
- `signed-manifest.mjs`: exact-byte Ed25519 verification, freshness and anti-rollback checks.
- `resource-downloader.mjs`: HTTPS transport, strict response checks, bounded streaming, progress, cancellation, hashing and atomic no-clobber installation.
- `resource-update-plan.mjs`: deterministic install/update/unchanged/removal-candidate planning.
- Batch updater execution: cross-product lock, fresh full-inventory check, resource-owner approval preflight for shared changes, staged payload verification and one atomic inventory activation. Partial selections cannot advance the accepted manifest sequence.
- `resource-installer.mjs`: single-resource immutable version installation, existing-payload integrity checks and owner-claim persistence. Batch update application remains a separate API.
- `resource-uninstaller.mjs`: inventory snapshot validation, claim release, integrity-checked file removal.
- `resource-inventory-store.mjs`: optional SQLite-backed inventory adapter and cross-process store lock.
- `app-packages.mjs`: names, signed list, download and offline check of the desktop packages. See [APP_PACKAGES.md](APP_PACKAGES.md).
- `index.mjs`: stable public exports.

## Inventory is the activation point

The consumer owns a durable inventory with the accepted manifest sequence/digest and resource ownership records. Resource Delivery passes the expected previous manifest state to the consumer's persistence callback. That callback must perform one atomic durable write or compare-and-swap.

Resource Delivery does not use symlinks as active pointers and does not overwrite an active version in place. A batch update stages every changed payload first, then persists the complete inventory once. If staging fails, the previous inventory stays active. If a process stops before inventory persistence, any completed version folders are unreferenced and therefore inactive.

## Deliberate omissions and remaining work

- No built-in manifest discovery, production hostname, key discovery or trust-root distribution.
- No background update scheduling, product UI, settings, notifications or telemetry.
- No running of application installers, updaters or uninstallers. Desktop packages are only listed, downloaded and checked.
- No automatic deletion of resources absent from a manifest.
- The built-in inventory store is not integrated in any product. A product may supply its own adapter, which must be atomic and concurrency-safe.
- Recovery removes old staging folders only when their installer marker is valid. With the complete current inventory reader under the shared lock, it may also remove old, empty, unreferenced immutable-version leaf directories using non-recursive `rmdir`. It retains non-empty payload directories and disables version pruning without the reader; native filesystem and crash-recovery qualification remains outstanding.
- Crash recovery, power-loss behavior, disk-full behavior, symlink/reparse-point race handling and hard-link creation semantics need cross-platform qualification.
- No direct integration with Fonts, Localization, Voice, Suite or any product.

These are release gates, not assumptions. A passing local test run does not replace exact-head CI and platform/security review.
