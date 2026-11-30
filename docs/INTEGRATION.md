# Consumer integration contract

Resource Delivery is a shared low-level transport module. It must not decide when a product downloads, what a user sees, or which resource is approved.

## Before integrating

The consuming repository must:

- Identify a resource class and an owner (for example, Brightdesk Fonts for fonts or Brightdesk Engine/resource catalogue for language packs).
- Record the publisher, official source, licence and redistribution permissions where applicable.
- Publish an immutable versioned manifest containing exact size and SHA-256 for each resource.
- Sign the exact manifest bytes with an Ed25519 private key held outside product repositories and customer applications.
- Provision a reviewed trusted public key through the product's controlled trust-root update process.
- Persist the last accepted manifest sequence and SHA-256 digest of its exact signed bytes. Supply these as `minimumSequence` and `minimumManifestSha256` on every verification.
- Store the returned `manifestSha256` with the sequence only after successful verification and acceptance. Equal sequences are allowed only when the digest matches; different bytes must never reuse a sequence.
- Establish key ownership, rotation, revocation and emergency recovery procedures before release.
- Document which product versions and platforms can use the resource.
- Ensure existing product behavior remains functional when the network is unavailable.

## Runtime responsibilities

The product must provide:
- An explicit user or product policy for initiating the download.
- An application-owned destination directory inaccessible to untrusted local processes.
- An explicit approved-origin list and conservative maximum resource size.
- Clear progress, cancellation and failure messages.
- A safe activation strategy that does not replace a working offline resource until the new payload is verified and ready.
- Offline access to every successfully installed resource.
- Tests for cancellation, interrupted writes, disk-full errors, replacement, rollback and application restart.

## Adoption sequence

1. Review and approve the descriptor and signature formats.
2. Qualify the transport on Windows, macOS and Linux.
3. Integrate one non-critical resource class into one consumer.
4. Test online install, offline reuse, update failure, rollback and restart.
5. Review evidence and then adopt in further consumers individually.

Do not bulk-edit the Suite or ten product repositories. This foundation PR intentionally changes no consumer.
