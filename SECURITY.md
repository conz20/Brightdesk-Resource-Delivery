# Security Policy and Requirements

## Scope

This repository handles delivery of user-visible resources and must treat remote metadata and payload bytes as untrusted until authenticated and verified.

This is a design-stage policy. It does not mean a production downloader or signing system is implemented.

## Reporting a vulnerability

Please do not publish details of an unpatched security issue in a public issue. Use GitHub's private vulnerability reporting feature for this private repository, if enabled, or contact the repository owner through an established private channel. Include the affected commit or release, reproduction steps, impact, and a safe proof of concept. Do not include customer data or secrets.

## Required controls before production

### Metadata and authenticity
- Signed manifests with an application-pinned public-key trust root.
- Documented signature canonicalization, key rotation, revocation, and rollback policy.
- Strict schema validation; reject unsupported schema versions and unknown critical fields.
- Enforce freshness/expiry policy to reduce replay and downgrade risks.

### Network
- HTTPS only.
- Hard-coded/configured Brightdesk host allowlist; never trust a host supplied by a manifest.
- Validate every redirect or disable redirects.
- Bounded timeouts, response sizes, and transfer sizes.
- No credentials, cookies, or ambient user session forwarded to resource hosts.
- No insecure TLS fallback.

### Content and filesystem
- Verify exact byte length and SHA-256 before installation.
- Inspect archives before extraction; prevent traversal, link attacks, duplicate paths, and decompression bombs.
- Use unique temporary paths and restrictive permissions.
- Never execute downloaded payloads.
- Install atomically where supported; preserve the previous known-good resource until commit.
- Clean up safely after cancellation, failure, and restart.

### Privacy
- Never transmit documents, document text, filenames from user work, or other customer content.
- No telemetry, analytics, ads, crash reporting, or tracking.
- Error reporting stays local and excludes secrets and sensitive URL parameters.

## Fail-closed conditions

Reject and do not install when:
- A manifest signature is absent, invalid, or signed by an unknown key.
- The source ID is not configured locally.
- A URL resolves outside the approved Brightdesk origin.
- The schema, resource ID, version, size, digest, or file list is invalid.
- Downloaded bytes do not match signed size or digest.
- Archive contents exceed limits or contain unsafe paths/types.
- The install destination is not an approved managed-resource directory.

## Release gate

No production integration or release should proceed until these controls have automated tests, cross-platform verification, and documented review approval.
