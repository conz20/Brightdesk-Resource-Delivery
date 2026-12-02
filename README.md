# Brightdesk Resource Delivery

Shared resource-download and installation infrastructure for the Brightdesk ecosystem.

> **Reviewed: 2 December 2026. Status: repository foundation only — not production-ready.** The current `main` branch contains this initial README. No downloader or installer implementation, published resource, production signing key, customer-product integration or completed verification has been established by this repository yet.

## Purpose

Brightdesk-Resource-Delivery is intended to provide shared, secure handling for approved Brightdesk resources, including:

- Official Brightdesk product updates.
- Approved Brightdesk language resources, such as verified spelling dictionaries and translation catalogues.

It is supporting engineering infrastructure, not a customer product and not an eleventh application. It must not become a customer-facing cloud service, customer file-storage system, account service or collaboration platform.

## Ownership boundaries

- **Brightdesk-Resource-Delivery:** shared resource retrieval, integrity checks, safe local installation and update-handling contracts.
- **Brightdesk-Localization:** language-resource catalogue, locale metadata, dictionary and translation assets, provenance and language-specific release evidence.
- **Brightdesk-Release-Tools:** read-only release-manifest and artifact-integrity auditing. This repository must not replace that audit authority or silently become a release publisher.
- **Brightdesk-Suite and the ten product repositories:** own their product update and installation behaviour. A shared library is not integrated merely because it exists in this repository.

The fixed customer product lineup is exactly Pages, Sheets, Decks, Notes, Database, Forms, Lists, Planner, To Do and Workspace. Brightdesk-AI, this repository and other supporting repositories remain engineering infrastructure, not customer products.

## Required safety and privacy rules

Any future implementation must:

- Retrieve customer-facing resources only from official Brightdesk-controlled update and language-resource locations.
- Verify the approved manifest, resource identity, version, size, cryptographic integrity and required signature before a resource can be activated.
- Reject unexpected sources, malformed metadata, unsafe paths, symbolic-link escapes, oversized downloads and mismatched hashes.
- Install updates safely and atomically, preserving the last known-good local resource if a download, verification or installation fails.
- Keep already installed resources available offline. Internet access must not be required to use an installed product or an already installed language resource.
- Never download dictionaries directly from third-party dictionary hosts at customer runtime.
- Never upload customer documents, typed text, selections, application content or personal data.
- Add no customer accounts, sign-in, cloud sync, telemetry, analytics, advertising, crash reporting or remote AI.
- Avoid introducing a runtime dependency unless the owning product explicitly adopts and verifies it.

These are requirements for future work, not a description of implemented or production-ready functionality.

## Speech-recognition model resources

The proposed local speech-model delivery contract is documented in [Speech-model resource delivery](docs/SPEECH-MODEL-RESOURCE-DELIVERY.md). It keeps the Brightdesk-Voice capability manifest separate from the Brightdesk-controlled download catalogue, and defines first-run locale matching, signed delivery, shared installation, cancellation, rollback and Windows/macOS/Linux acceptance. This is a specification only; no downloader, signing keys or published model resources exist yet.

## Current status and acceptance gates

The current repository is a README-only starting point. Before this project can be described as implemented, it needs:

1. A documented resource and manifest contract with clear ownership and versioning.
2. A downloader restricted to approved Brightdesk-controlled endpoints.
3. Signature, size and SHA-256 verification with safe failure handling.
4. Safe local installation, atomic activation, rollback and offline-use tests.
5. Focused automated tests and exact-head CI on the approved toolchains.
6. Explicit integration and acceptance evidence from each product or shared component that adopts it.
7. A release and security review before any production resource is distributed.

Do not claim that resources are downloadable, installed, signed, published or integrated until the relevant implementation and evidence exist.

## Development boundaries

Keep the implementation local-first, dependency-conscious and compatible with the existing Brightdesk toolchain. Do not add paid hosting, paid services, paid runners or third-party runtime resource providers. Preserve the separate responsibilities of Brightdesk-Localization and Brightdesk-Release-Tools.

