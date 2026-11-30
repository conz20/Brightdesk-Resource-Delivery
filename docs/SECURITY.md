# Security and threat model

## Protected assets

- Integrity of installed language packs, fonts and update payloads.
- Files outside the caller-designated resource directory.
- Customer documents and local product data, which must never enter this service.
- Availability and disk space on customer devices.

## Trust boundaries

The caller is responsible for selecting a reviewed resource descriptor and passing an explicit allowlist of exact HTTPS origins. Resource metadata is untrusted until validated. Network responses are untrusted until their exact byte count and SHA-256 match the descriptor.

A valid checksum proves that bytes match the supplied descriptor; it does not prove that the descriptor itself is authentic. A signed manifest, trusted key distribution, rotation and revocation design are required before production use.

## Implemented controls

- Exact manifest bytes are verified with Ed25519 against a public key supplied by the caller's trusted key map, before JSON parsing.
- Key identifier matching, manifest schema version, canonical UTC issue/expiry timestamps and maximum validity period are checked.
- Rollback state is a pair: the accepted sequence and SHA-256 digest of the exact accepted manifest bytes. Lower sequences are rejected; equal sequences are allowed only for an exact digest match; different bytes reusing a sequence are rejected.
- The verifier returns the exact-byte manifest digest so consumers can persist it with the accepted sequence.
- Duplicate resource identifiers and case/Unicode-normalised install paths are rejected.
- Exact HTTPS origin allowlist; credentials, query strings and URL fragments are rejected.
- Redirects rejected.
- A supplied HTTP Content-Length must contain decimal digits only and exactly match the signed descriptor size.
- Required descriptor fields and SHA-256 syntax validated.
- Positive, bounded resource size, checked against both the descriptor and actual bytes received.
- Portable relative paths reject traversal, absolute paths, Windows drive paths, reserved device names and invalid filename characters.
- Existing symlinked path components and symlink targets are rejected.
- Response data is written incrementally to a same-directory temporary file; it is not accumulated as a complete in-memory buffer.
- The temporary file is created exclusively with restrictive permissions.
- The file is synced and closed before rename into the destination.
- Abort signal and progress callback are supported.
- Failed downloads and failed verification remove the temporary file.

## Known limitations — do not treat as production-ready

- The verifier is implemented, but there is no production key ceremony, trusted-key distribution, key rotation, revocation or emergency recovery process. No production public key is bundled.
- The caller must persist both the highest accepted sequence and exact-manifest SHA-256 digest, and pass both on later verification; the library has no persistent rollback state of its own.
- Signature verification authenticates the exact bytes under a caller-trusted key; it does not prove that the key was securely issued or has not been compromised.
- DNS compromise or a compromised approved origin is not solved by URL-origin checks alone.
- Filesystem path checks cannot eliminate a race with a hostile local process that can modify the application-owned destination directory. Consumers must use a directory not writable by untrusted processes.
- Existing-file replacement and rename semantics need explicit Windows, macOS and Linux qualification.
- Disk-full, permission failure, process termination and power-loss recovery need integration tests.
- A checksum mismatch or failed download must never be bypassed by a caller.
- A caller-provided `fetchImpl` is a testing seam; production callers must use the standard fetch implementation and must not replace its transport policy.
- No retry policy or background scheduling is implemented.

## Security rules

Never accept arbitrary URLs from customer content. Never download user documents. Never follow redirects. Never weaken hash or size verification to make a resource install. Never add telemetry, ads, analytics, accounts, cloud storage or remote AI. Never use a third-party resource host unless Brightdesk explicitly approves and records it.
