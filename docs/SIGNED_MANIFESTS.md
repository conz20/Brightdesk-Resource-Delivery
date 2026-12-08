# Signed resource manifests — version 1

## Why signing is required

A SHA-256 checksum proves that downloaded bytes match a descriptor. It does not prove that Brightdesk approved that descriptor. Resource Delivery therefore verifies a detached Ed25519 signature over the exact manifest bytes before parsing or acting on them.

The verifier receives the trusted public-key map from the consumer. It does not fetch keys, generate keys, persist trust, or rotate/revoke keys.

## Manifest shape

Version 1 is a UTF-8 JSON object with exactly these top-level fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | integer | Must be `1`. |
| `keyId` | string | Identifies the public key used to verify this signature. |
| `sequence` | positive integer | Monotonic manifest revision number, allocated once per distinct manifest. |
| `issuedAt` | UTC ISO timestamp | When the manifest was issued. |
| `expiresAt` | UTC ISO timestamp | When the manifest stops being valid. |
| `resources` | array | Resource descriptors validated by the shared manifest validator. |

Each resource descriptor requires `id`, `version`, `url`, `path`, `size` and `sha256`. Extra resource metadata may be included for the owning product or catalogue.

See [resource-manifest.v1.schema.json](../schemas/resource-manifest.v1.schema.json) for the structural schema. Runtime validation additionally enforces HTTPS origins, portable paths, checksums, size limits, uniqueness and cross-platform collision rules.

## Signature format

- Algorithm: Ed25519.
- Signature: detached, canonical Base64 encoding of exactly 64 bytes.
- Signed message: the exact UTF-8 bytes of the manifest file, including whitespace and key order.
- The signature is checked before UTF-8 decoding and JSON parsing.
- Duplicate JSON object property names are rejected before manifest parsing, including names that become identical after JSON escape decoding (for example, `sequence` and `\\u0073equence`). This prevents parser-differential interpretations of signed bytes.
- Do not parse and re-serialize the JSON between signing and verification. Even a harmless whitespace change changes the signed bytes.

A `keyId` in the API must match both the caller-selected trusted public key and the `keyId` field inside the signed manifest.

## Freshness and rollback

- `issuedAt` must not be more than five minutes in the future by default.
- `expiresAt` must be later than the verifier's current time.
- The validity period must not exceed 90 days by default.
- The consumer persists the pair `(sequence, SHA-256 of exact signed manifest bytes)` for the last accepted manifest.
- The caller passes the saved sequence as `minimumSequence` and the saved digest as `minimumManifestSha256` on every verification.
- A lower sequence is rejected. A higher sequence may be accepted after all signature, freshness and descriptor checks pass.
- An equal sequence is accepted only when the exact-byte digest also matches. A same-sequence manifest with different bytes is rejected, even if it has a valid signature.
- The verifier returns `manifestSha256`; the consumer stores it with the sequence only after successful verification and acceptance.
- On a fresh install, use `minimumSequence: 0` and omit `minimumManifestSha256`.
- Consumers should retain the last known good manifest and installed resource set when the current manifest is missing, expired or invalid.

The verifier has no storage of its own. Passing `minimumSequence: 0` on every call disables effective rollback protection. Passing a positive sequence without its saved digest prevents same-sequence re-verification rather than weakening the check.

## Example

```js
import { verifySignedManifest } from '@brightdesk/resource-delivery';

const trustedKeys = new Map([
  ['brightdesk-resource-key-2026', trustedPublicKey],
]);

const verified = verifySignedManifest({
  manifestBytes, // exact bytes read from the official Brightdesk source
  signature, // detached Base64 signature
  keyId: 'brightdesk-resource-key-2026',
  trustedKeys,
  allowedOrigins: ['https://resources.brightdesk.example'],
  minimumSequence: lastAcceptedSequence,
  minimumManifestSha256: lastAcceptedManifestSha256,
});

// Persist both values only after the caller accepts the verified manifest.
const nextAcceptedSequence = verified.sequence;
const nextAcceptedManifestSha256 = verified.manifestSha256;

const resource = verified.manifest.resources.find(
  item => item.id === 'en-AU-dictionary',
);
```

All values above are illustrative. No Brightdesk resource host, key identifier, key pair or production key is configured by this repository.

## Production trust controls still required

Before customer release, Brightdesk must approve:

1. Who controls the offline Ed25519 signing private key and how it is stored.
2. A key-generation ceremony and independent review of the public key fingerprint.
3. How trusted public keys reach fresh installs and how key changes are authenticated.
4. Key rotation, revocation, compromise response and emergency recovery.
5. Durable rollback storage for both the accepted sequence and exact-manifest digest, including recovery behavior after reinstall or backup restore.
6. The official hosting and publication process for the exact manifest bytes and detached signature.

Never put a signing private key in a product repository, desktop installer, source package, GitHub Actions log or customer device.
