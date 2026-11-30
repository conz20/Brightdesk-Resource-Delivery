# Resource descriptor contract

A descriptor identifies one immutable resource payload. It is input to the validation and download functions; it is not a signed or trusted manifest by itself.

## Fields

| Field | Type | Rules |
| --- | --- | --- |
| `id` | string | Non-empty stable identifier selected by the resource owner. |
| `version` | string | Non-empty owner-defined version. |
| `url` | string | HTTPS URL on an exact caller-approved origin. No credentials, query or fragment. |
| `path` | string | Portable relative install path using forward slashes. No traversal, drive paths, reserved device names or symlink components. |
| `size` | integer | Exact expected byte count; positive safe integer, no larger than caller limit. |
| `sha256` | string | Exactly 64 hexadecimal characters; case-normalised by validation. |

Unknown optional metadata such as locale, product compatibility, licence identifiers and source provenance belongs in the owning signed catalogue. The transport layer does not interpret these fields yet.

## Caller requirements

1. Load the descriptor from a reviewed resource catalogue.
2. Pass an exact list of approved HTTPS origins. Do not derive this list from customer content or the descriptor URL.
3. Set a resource-class-specific maximum size. Do not rely on the library's default limit.
4. Choose an application-owned destination directory that untrusted local processes cannot modify.
5. Handle cancellation, progress and errors in the product UI.
6. Keep previously installed resources usable offline until the replacement is fully verified and activated.
7. Verify resource licensing and compatibility in the owning repository before distribution.

## Failure behavior

The operation rejects on invalid descriptors, unapproved origins, redirects, non-success HTTP responses, declared or actual length mismatch, size overflow, digest mismatch, unsafe filesystem paths, cancellation, or filesystem errors. It must not report a resource as installed unless final rename succeeds.

A successful return contains the resolved installed path, verified byte count and SHA-256 digest.

## Trust limitation

SHA-256 only connects downloaded bytes to the descriptor supplied by the caller. It does not establish who authored the descriptor. Production delivery therefore requires signed manifests and a reviewed trust-root lifecycle before any customer release.
