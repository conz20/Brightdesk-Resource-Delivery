# Architecture

## Request flow

1. A product retrieves the exact manifest bytes and detached signature from the official Brightdesk resource location.
2. The product supplies the manifest bytes, key identifier, detached signature and its local trusted public-key map to the verifier.
3. Resource Delivery verifies Ed25519 over the exact bytes before parsing JSON, then checks schema, key identifier, expiry, sequence/digest rollback state and descriptor uniqueness.
4. The product persists the accepted sequence and SHA-256 digest of the exact signed bytes, then supplies both on the next verification to prevent rollback and same-sequence substitution.
5. The product selects a verified descriptor and passes it with an explicit approved-origin list to Resource Delivery.
6. Resource Delivery validates HTTPS origin, relative destination path, SHA-256 format and size limit.
7. The downloader requests the exact URL with redirects disabled.
8. The response body is streamed to an exclusive temporary file while byte count and SHA-256 are calculated.
9. Only an exact size and hash match is synced and renamed into the destination path.
10. The caller receives the installed path and verified byte count.

## Module responsibilities

- `resource-manifest.mjs`: metadata validation and destination path containment.
- `resource-downloader.mjs`: HTTP transport, response checks, bounded reads, progress, cancellation, hashing and temporary installation.
- `index.mjs`: stable public exports.

## Deliberate omissions in the first foundation

- No built-in network manifest discovery, key discovery or trust-root distribution. The Ed25519 verifier is implemented, but the caller must retrieve the exact manifest bytes and signature and supply the trusted public-key map.
- No built-in Brightdesk hostnames or hard-coded production endpoints.
- No automatic background updates or scheduling.
- No product UI, settings, notifications or telemetry.
- No deletion of old versions or automatic rollback.
- No direct integration with Fonts, Engine, Suite or any product.

These omissions are intentional. Resource owners must approve payloads and origin policy; signing, platform qualification and lifecycle behavior are release gates, not assumptions.
