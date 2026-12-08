# Brightdesk Resource Delivery

Shared, secure resource downloading and installation infrastructure for Brightdesk.

> **Status: initial foundation — not production-approved.** The Node.js implementation verifies caller-pinned Ed25519-signed manifests, checks expiry and sequence/digest rollback state, validates resource descriptors and allowlisted HTTPS origins, checks exact size and SHA-256, supports cancellation and progress callbacks, and streams bytes into an exclusive temporary file before installation. Product integration, production key distribution/rotation, filesystem race hardening, cross-platform qualification, recovery and release approval remain outstanding.

## Purpose

Provide one reviewed implementation for retrieving Brightdesk-approved, non-customer-content resources. Intended resource classes include official language packs, approved fonts and approved Brightdesk resource payloads. Each consumer remains responsible for its product UI and resource-specific policy.

This is private engineering infrastructure, not an eleventh Brightdesk product.

## Ownership boundaries

- **Resource Delivery:** approved-resource transport, origin allowlisting, descriptor and signature verification, bounded downloads, safe staging, resource installation, resource update planning, activation, recovery and ownership-checked resource cleanup. It does not install, update or uninstall the Brightdesk desktop applications.
- **Brightdesk Fonts:** font catalogue, font binaries, source provenance and licence/redistribution decisions.
- **Brightdesk Engine:** local language-processing engine and runtime APIs; it must not become a network client.
- **Brightdesk Suite and products:** application installation/update/uninstall UX, application binaries, user settings, product-specific resource selection, status messages and integration.
- **Brightdesk-Services:** optional experimental owner-operated infrastructure; never a required customer runtime dependency.

The downloader does not approve a resource merely because its metadata is valid. The owning repository must supply a reviewed descriptor and an exact list of approved origins. The planned installer, updater and uninstaller responsibilities, safety rules, API direction and acceptance tests are defined in [Resource installer, updater and uninstaller contract](docs/RESOURCE_INSTALLER_UPDATER.md). These installer/updater/uninstaller APIs are design targets and are not yet implemented.

## Uninstall safety

Resource cleanup must use an explicit ownership inventory, not broad folder deletion. A product may release only its own claim on a shared resource; the shared payload remains while another product still uses it. Modified files, unknown files, user documents, paths outside the managed root, symlinks and Windows reparse points must be left untouched. A dry-run removal plan is required before cleanup. Product application uninstallers remain in the individual product repositories.

## Security model

- Ed25519 signatures are checked against a caller-supplied trusted public-key map before a manifest is parsed.
- Manifest expiry, key identifier, schema version and caller-supplied sequence/digest rollback state are checked.
- A sequence number is bound to the SHA-256 digest of the exact signed manifest bytes. Reusing a sequence for different bytes is rejected.
- HTTPS only; exact origin allowlisting is mandatory.
- Redirects, credentials, URL query strings and fragments are rejected.
- Resource size is bounded by both the descriptor and a caller-configured maximum.
- Any supplied HTTP Content-Length must be decimal digits and match the descriptor exactly.
- SHA-256 and exact byte length must match before installation.
- Resource paths must be portable safe relative paths; traversal, absolute paths, Windows device names and symlinks are rejected.
- Downloads are streamed into an exclusive temporary file in the destination directory. The file is synced and closed before rename.
- Abort signals and progress callbacks are supported.
- Failed or unverified downloads are not installed.
- No arbitrary third-party URL input, telemetry, advertising, accounts, cloud storage, customer document upload or remote AI.
- Installed resources must remain usable offline.

The verifier does not distribute or rotate trusted public keys. Consumers must persist the latest accepted sequence and the SHA-256 digest returned as `manifestSha256`, then provide both as `minimumSequence` and `minimumManifestSha256` on each verification. Passing `minimumSequence: 0` on every call disables effective rollback protection. The current implementation is an initial security foundation, not a complete production installer, resource updater or uninstaller. See the [Node.js runtime pin](docs/RUNTIME_PIN.md), [security policy](SECURITY.md), [signed manifest format](docs/SIGNED_MANIFESTS.md), [resource descriptor contract](docs/RESOURCE_DESCRIPTOR.md), [security and threat model](docs/SECURITY.md), [architecture](docs/ARCHITECTURE.md), [consumer integration contract](docs/INTEGRATION.md), the [CI runner blocker and zero-paid fallback](docs/CI_RUNNER_BLOCKER.md), and the [RuntimeFilesDownloader reference review](docs/REFERENCE_REVIEW.md).

## Development

Requirements: Node.js **24.22.3**.

```sh
node --version
npm run verify
```

There are no runtime or development package dependencies. `npm run verify` enforces the exact Node.js 24.22.3 pin before checking syntax and running the full suite. If you are using another Node version for a compatibility smoke test only, run `npm run check && npm test`; that does not count as the required pinned-runtime verification. The tests use Node's built-in test runner and local response objects; they do not contact external services. The test suite covers Ed25519 signatures, manifest freshness and sequence/digest rollback checks, same-sequence equivocation, manifest/resource validation, redirect and status rejection, size/hash verification, cancellation, progress, portable paths and symlink rejection.

## Current API

```js
import { verifySignedManifest, downloadResource } from '@brightdesk/resource-delivery';

const verified = verifySignedManifest({
  manifestBytes, // exact UTF-8 bytes from the official Brightdesk location
  signature, // detached Ed25519 signature in Base64
  keyId: 'brightdesk-resource-key-2026',
  trustedKeys: new Map([
    ['brightdesk-resource-key-2026', trustedPublicKey],
  ]),
  allowedOrigins: ['https://resources.brightdesk.example'],
  minimumSequence: lastAcceptedSequence,
  minimumManifestSha256: lastAcceptedManifestSha256,
});

// Store both values only after accepting this verified manifest.
const nextAcceptedSequence = verified.sequence;
const nextAcceptedManifestSha256 = verified.manifestSha256;

const resource = verified.manifest.resources.find(
  item => item.id === 'en-AU-dictionary',
);

const result = await downloadResource(resource, {
  destination: '/path/to/brightdesk-resources',
  allowedOrigins: ['https://resources.brightdesk.example'],
  maxBytes: 10 * 1024 * 1024,
  onProgress: ({ received, total }) => {
    // Report progress in the calling product.
  },
  signal: abortController.signal,
});
```

For a fresh install, use `minimumSequence: 0` and omit `minimumManifestSha256`. The example hostname, key identifier, public key and resource metadata are placeholders. This is an API shape only, not a live Brightdesk service or production trust configuration.

## Release gates

Do not integrate this package into customer applications or describe resource delivery as production-ready until:

1. The production signing-key ceremony, trusted-key distribution, rotation, revocation and recovery processes are approved.
2. Platform-specific filesystem behavior, symlink/reparse-point handling, replacement semantics and crash recovery are tested on Windows, macOS and Linux.
3. Redirect, origin, malformed response, truncation, oversized body, cancellation and disk-failure cases are covered.
4. Resource owners approve each payload's provenance, licence and redistribution terms.
5. Resource uninstall ownership, shared-consumer protection, dry-run review and interrupted-cleanup recovery pass on all supported platforms.
6. Consumers integrate one at a time with offline-use and rollback tests.
7. Exact-head CI passes on supported platforms and a human approves the release.

No product repository is changed by this foundation PR.
