# Reference review: RuntimeFilesDownloader

**Reference reviewed:** [storytold/RuntimeFilesDownloader](https://github.com/storytold/RuntimeFilesDownloader)

## Decision

Use the project as a source of high-level workflow ideas only. Do not copy it into Brightdesk and do not add it as a dependency.

The repository is an Unreal Engine plugin. Its engine-specific packaging and runtime model do not fit Brightdesk's Node.js/Electron desktop architecture. It is also not an actively maintained general-purpose downloader foundation for Brightdesk.

## Useful workflow ideas retained

The review identified a small set of generic capabilities worth implementing in Brightdesk's own architecture:

- Retrieve a remote resource over HTTPS.
- Report download progress.
- Support cancellation and useful failure reporting.
- Place verified files into a controlled local destination.

Brightdesk's implementation adds the security and lifecycle rules required by this project: exact origin allowlists, signed resource manifests, SHA-256 and exact-size verification, portable path validation, streamed temporary writes, and installation only after verification.

## Deliberately not adopted

- Unreal Engine modules, plugin metadata or engine runtime dependencies.
- Any third-party service, endpoint or hosted resource catalogue.
- Any arbitrary URL or user-supplied download target.
- Any code that sends customer documents or text away from the device.
- Any requirement for Brightdesk-Services or another always-on service.

## Brightdesk ownership

Resource Delivery owns the shared transport and verification primitive. Resource owners retain approval of the payloads:

- Brightdesk Fonts owns font files, licensing and provenance.
- Brightdesk Engine owns local language processing and must remain offline; it does not become a network client.
- Suite and product repositories own the product experience and decide when approved resources are requested.
- Brightdesk-Services remains optional experimental infrastructure, not a customer runtime dependency.

This review records the architectural decision. It is not a statement that the reference project has been security-audited.
