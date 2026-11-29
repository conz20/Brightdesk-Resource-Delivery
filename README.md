# Brightdesk Resource Delivery

Shared, secure resource downloading and installation infrastructure for Brightdesk.

> **Status:** Foundation and design stage. This is internal engineering infrastructure, not a customer product. No production downloader is implemented yet.

## Purpose

Provide one reviewed way for Brightdesk applications to discover, download, verify, stage, and install Brightdesk-approved resources.

Initial resource families may include:
- Language and spelling resources distributed by Brightdesk.
- Fonts distributed through the Brightdesk font catalogue.
- Other explicitly approved, versioned resources after documented review.

The delivery layer does not own resource content or licensing decisions. Brightdesk-Fonts owns font assets, catalogue, provenance, and licensing records. Brightdesk-Engine remains local/offline and must not become a network client.

## Portfolio boundaries

Exactly ten customer products remain in scope: Pages, Sheets, Decks, Notes, Database, Forms, Lists, Planner, To Do, and Workspace. Brightdesk-AI is internal tooling, Brightdesk-Wiki is a separate help website, and this repository is shared infrastructure—not an eleventh product.

Brightdesk-Assets owns shared visual assets. Brightdesk-Services remains optional experimental owner-operated infrastructure and is not a customer runtime dependency.

## Non-negotiable rules

- Free forever; no subscriptions, trials, tiers, billing, customer accounts, sign-in, licence servers, or activation servers.
- No telemetry, analytics, ads, crash reporting, cloud sync, collaboration, or remote AI.
- Never upload customer documents, text, or other user content.
- Never accept arbitrary URLs or third-party download hosts from resource metadata.
- Only explicitly approved Brightdesk-controlled sources may be used.
- Authenticate metadata and verify payload hashes before installation.
- Enforce size limits, safe paths, and safe archive extraction.
- Use temporary staging and atomic installation; never expose a partial resource.
- Cancellation, network failure, disk-full conditions, and interrupted installs must leave the last working resource usable.
- No paid services or runners. Keep the existing Brightdesk runtime/build stack.

Internet access is limited to official Brightdesk updates and Brightdesk-controlled language-resource discovery, download, and update flows. Additional resource families require explicit policy review.

## Design documents

- [Architecture](docs/ARCHITECTURE.md)
- [Security requirements](SECURITY.md)
- [Resource manifest format](docs/RESOURCE-MANIFEST.md)
- [JSON Schema](schemas/resource-manifest.schema.json)

## Implementation status

This repository currently contains design and governance material only. The manifest format is a proposal, not a released compatibility contract. No application should integrate a downloader until implementation, cryptographic trust, tests, and release processes have been reviewed and approved.

## Development principles

1. Write tests before implementing behaviour.
2. Keep network access behind a narrow, injectable boundary.
3. Keep approved sources, resource types, limits, and trust keys explicit.
4. Fail closed when metadata, signatures, hashes, paths, or limits cannot be verified.
5. Preserve installed resources until a replacement is fully verified and ready to commit.
6. Document platform-specific filesystem behaviour and test Windows, macOS, and Linux.
7. Make offline behaviour the default; network access is only for explicit resource-management actions.

## First implementation scope

- Validate a signed, versioned manifest.
- Resolve resource identifiers only through an application-configured Brightdesk source allowlist.
- Download to a bounded temporary file with progress and cancellation.
- Verify payload digest and declared size.
- Stage and atomically install into an application-owned resource location.
- Recover safely from interrupted operations.
- Return structured, non-sensitive errors.

Do not add automatic background downloading, arbitrary URL support, resource sharing, or a general-purpose package manager.
