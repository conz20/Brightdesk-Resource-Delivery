# Architecture

**Status:** Proposed design for review. This document does not claim implementation exists.

## 1. Responsibility

Brightdesk Resource Delivery owns shared mechanics for approved resource delivery: manifest validation and version comparison, approved-source resolution, bounded transfer, integrity verification, safe staging and installation, rollback, cleanup, and structured results.

It does not own resource content, licensing decisions, application update policy, or user documents.

## 2. Ownership boundaries

| Area | Owner |
|---|---|
| Download, verification, staging, install transaction | Brightdesk-Resource-Delivery |
| Font files, catalogue, provenance, redistribution and embedding review | Brightdesk-Fonts |
| Shared visual assets | Brightdesk-Assets |
| Local spelling engine and runtime dictionary use | Brightdesk-Engine |
| Product UI and user consent for resource actions | Consuming Brightdesk application |
| Product release/update distribution | Existing Brightdesk release infrastructure |

The Engine remains local/offline. It may consume an installed dictionary through its local interface, but it must not perform network requests.

## 3. Proposed flow

1. The application requests a known resource identifier and version policy.
2. The delivery layer resolves that identifier against a locally configured allowlist. The manifest cannot introduce a new host.
3. The client retrieves a manifest from the configured Brightdesk endpoint.
4. The client validates structure, signature, key identity, freshness policy, resource identifier, version, declared size, and file metadata.
5. The client downloads to a unique temporary location, enforcing byte limits while streaming.
6. The client verifies exact payload size and SHA-256 digest. Archives are inspected before extraction; traversal, links, and unexpected entries are rejected.
7. The client stages the complete resource beside the destination on the same filesystem where possible.
8. The client commits the install atomically, retaining the previous known-good version until commit succeeds.
9. The client reports success only after durable installation checks complete. Temporary data is cleaned safely.

Any failure before commit must preserve the previously installed version. Recovery must be deterministic after process termination or power loss.

## 4. Trust model

HTTPS alone is not sufficient. A future implementation must authenticate manifests using a documented signature scheme (proposed: Ed25519) and public keys embedded in the signed application release.

Requirements:
- Private signing keys never ship in applications or this repository.
- Key identifiers and rotation/revocation procedures must be documented before production.
- A signature covers a canonical representation of all security-relevant manifest fields.
- Payload SHA-256 and exact byte length are checked before installation.
- Unknown keys, invalid signatures, unsupported schema versions, stale metadata where expiry is used, and digest mismatches fail closed.
- No fallback to unsigned metadata or arbitrary URLs.

Canonicalization and signing format must be selected and tested before the schema becomes stable.

## 5. Source restrictions

Source IDs are identifiers resolved by application-controlled configuration. They are not URLs and cannot be supplied freely by remote manifests.

- Only Brightdesk-controlled HTTPS endpoints are eligible.
- Redirects must be disabled or validated at every hop against the same strict host allowlist.
- Reject userinfo, non-HTTPS schemes, unexpected ports, IP-literal hosts, and host lookalikes.
- Do not accept third-party mirrors, user-provided URLs, URL shorteners, or arbitrary CDN hosts.
- Resource manifests may identify a path within an approved source, but cannot change the source origin.

## 6. Resource and filesystem safety

- Enforce configured maximum manifest, download, unpacked-size, and file-count limits.
- Reject path traversal, absolute paths, drive prefixes, alternate data stream syntax, symlinks, hardlinks, and paths escaping the staging root.
- Reject duplicate or case-colliding paths where the target platform treats them as the same file.
- Do not execute downloaded content.
- Do not overwrite application binaries or user documents.
- Use application-owned resource directories and least-privilege filesystem access.
- Stage and destination should be on the same filesystem for atomic rename where supported.
- Keep a recoverable previous version until the new version is committed and validated.

## 7. Conceptual API

The consuming application requests a typed resource identifier, never a URL. The future API should provide:
- Check for an update for a resource identifier.
- Install a resource with progress and cancellation.
- Read the installed version.
- Remove only managed resources, with explicit caller intent.

Names and signatures are not committed. Results should be typed and errors should use stable error codes. Avoid logging sensitive URL parameters, local usernames, or user content.

## 8. Runtime and integration

Use existing Brightdesk Node.js/Electron conventions and pinned toolchain. Keep core transfer and filesystem logic isolated from UI code so it can be tested without a window or live network. Do not add a network dependency to Brightdesk-Engine.

Integrate with Suite and products only after implementation and tests are complete, Windows/macOS/Linux behaviour is verified, security review approves signing/allowlisting/path/archive/recovery controls, and each consuming repository has an explicit integration change and tests.

## 9. Out of scope

- General-purpose download manager.
- Arbitrary internet downloads or third-party package installation.
- User file/document upload.
- Cloud storage, sync, collaboration, or remote AI.
- Telemetry, analytics, ads, crash reporting, or background tracking.
- Automatic silent installation without explicit application policy and a user-facing action.
- A new customer-facing product or account service.
