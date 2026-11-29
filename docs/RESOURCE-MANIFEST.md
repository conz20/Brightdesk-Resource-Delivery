# Resource Manifest Format

**Status:** Draft proposal. Do not publish production manifests against this format until signature canonicalization, key management, and compatibility rules are approved.

## Design rules

- A manifest describes one immutable resource version.
- sourceId is a locally configured identifier, never a URL or hostname.
- The application maps sourceId to an approved Brightdesk HTTPS origin.
- A manifest cannot add hosts, redirect policy, executable hooks, or install destinations.
- sha256 is the lowercase hexadecimal digest of the exact downloaded payload.
- sizeBytes is the exact expected payload length.
- resourceId and version are stable identifiers chosen by the owning resource catalogue.
- The detached manifest signature covers a canonical representation of the complete manifest payload. The signature envelope and canonicalization are intentionally not specified yet; they must be agreed before production.

## Example (unsigned illustrative payload)

```json
{
  "schemaVersion": 1,
  "resourceId": "language.en-AU",
  "version": "1.0.0",
  "sourceId": "brightdesk-language-resources",
  "publishedAt": "2026-01-01T00:00:00Z",
  "payload": {
    "path": "language/en-AU/1.0.0/en-AU.bundle",
    "mediaType": "application/octet-stream",
    "sizeBytes": 123456,
    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
}
```

The values are placeholders, not a real resource or approved endpoint. This example is not a signed manifest.

## Validation

Use [the JSON Schema](../schemas/resource-manifest.schema.json) as a structural starting point. Schema validation does not authenticate a manifest. Production acceptance requires signature verification, locally configured source resolution, resource-specific policy checks, and payload verification.
