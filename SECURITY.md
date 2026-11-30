# Brightdesk Resource Delivery Security Policy

**Repository:** Brightdesk-Resource-Delivery  
**Status:** Private engineering infrastructure; not production-approved.

## Reporting a vulnerability

Do not publish vulnerability details, exploit steps, credentials, private data or unreleased security information in public issues, pull requests, discussions or commits.

This repository is private. Report a suspected vulnerability only through an owner-approved private channel. If no private route is available, request one without including technical details, reproduction steps, exploit code, secrets or sensitive material.

Do not include customer documents, personal information, credentials, access tokens, signing keys or recovery codes in a report. Use synthetic data and share only the minimum evidence needed to investigate.

## Scope

This policy covers resource descriptors, signed manifests, trusted keys, URL/origin validation, download transport, filesystem writes, installed resources, dependencies, CI workflows and release artefacts.

Resource Delivery must only retrieve Brightdesk-approved resources. It must not download customer documents or accept arbitrary third-party URLs. It must not introduce telemetry, advertising, analytics, accounts, cloud storage or remote AI.

## Security status

The detailed controls, threat boundaries and known limitations are documented in [docs/SECURITY.md](docs/SECURITY.md).

The current implementation is an initial foundation, not production-approved. In particular, production key distribution, rotation, revocation, emergency recovery, filesystem race hardening, cross-platform qualification and consumer integration remain release gates. Passing automated tests does not remove these gates.

## Handling and release

- Keep reports confidential and share details only with people approved by the project owner.
- Revoke or rotate exposed credentials; removing a secret from a later commit is not sufficient.
- Record the affected component, fix commit and verification without retaining unnecessary sensitive material.
- Do not publish or integrate a production resource-delivery release until the security and platform acceptance gates have passed and the owner has approved it.
