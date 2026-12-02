---
name: brightdesk-release-readiness
description: Use when preparing or reviewing Brightdesk desktop builds, installers, updates, release files, distribution plans, or release claims.
---

# Brightdesk release readiness

Follow the target repository's current approved release plan, toolchain pins, packaging scripts, and evidence requirements. Do not silently change Node.js, Rust, Electron, electron-builder, signing, or other pinned versions. If repository documents disagree, report the conflict and stop before changing pins.

## 0.1.0 desktop distribution target

The approved Suite plus ten-product target is 66 installer artifacts: for each of the 11 desktop deliverables, Windows NSIS EXE, macOS DMG, PKG, and ZIP, plus Linux AppImage and DEB. The release gate also requires proof of uninstall behaviour. Do not apply this desktop matrix to Brightdesk-Wiki or another supporting repository.

Builds must not depend on the operator's personal MacBook or another personal workstation. Use approved GitHub-hosted build workflows and GitHub release assets. Use Cloudflare Pages only for the approved Help website; do not assume its Help-site hostname is an installer or update-file endpoint. Any other Cloudflare delivery location must be explicitly approved for that purpose. Do not introduce paid runners, paid services, paid add-ons, or metered build requirements.

## Evidence required

Do not describe an installer or release as ready based only on a successful compile or packaging command. Verify the exact commit and platform for each claim. Check the required platform build, installer file, checksum, legal notices, installation, first launch, upgrade, and uninstall evidence applicable to the release gate.

Distinguish build artifacts, draft release candidates, published releases, and live downloads. A workflow upload is not a public release. A successful Linux build does not prove macOS or Windows acceptance.

## Publishing and changes

Do not publish a GitHub Release, change an update feed, alter signing or release settings, or distribute customer-facing files without explicit owner approval for that action. Keep changes in a focused pull request and report completed, blocked, and unverified platform gates separately.

The ten-product catalogue, free-forever promise, offline-first customer data boundary, and prohibition on customer accounts, telemetry, advertising, and external customer-content processing remain in force throughout release work.
