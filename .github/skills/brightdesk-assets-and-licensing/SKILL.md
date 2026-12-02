---
name: brightdesk-assets-and-licensing
description: Use when adding, changing, packaging, or reviewing fonts, icons, logos, illustrations, images, sample files, third-party code, or software dependencies for Brightdesk.
---

# Brightdesk asset and licence review

A file being public, downloadable, included in GitHub, or labelled free does not prove that Brightdesk may modify, redistribute, embed, or ship it.

## Before adding a third-party item

1. Identify the original creator and source. Prefer the creator's official repository or release over mirrors and reposts.
2. Verify the exact licence and version from the original source. Check permission for modification, redistribution, commercial use, embedding, and installer bundling.
3. Record required copyright notices, attribution, licence text, reserved names, and other conditions.
4. Record the exact source version, Brightdesk destination path, and SHA-256 digest. Keep the source and evidence available for review.
5. Obtain the owner approval required by the target repository's asset or dependency policy before customer packaging.

If provenance or licence terms are incomplete, leave the item out of customer packages and mark it unapproved. Do not infer rights from a successful download, a Git blob SHA, or a passing test.

## Brightdesk identity

Use original Brightdesk names, logos, product icons, illustrations, interface artwork, and design assets. Microsoft may be used as a workflow or quality reference only; do not copy its code, logo, proprietary artwork, or distinctive trade dress. Do not install, bundle, depend on, integrate with, or require Adobe software or services.

Do not redraw, recolour, replace, normalize, or silently consolidate approved Brightdesk artwork. Check exact file contents and history before describing two assets as duplicates. Preserve source copies, history, notices, and provenance.

## Fonts and code dependencies

For fonts, check the original font release, licence, embedding and redistribution terms, Reserved Font Names, and whether modifications or subsetting require a new name. Keep each font's licence evidence and notices with the approved asset record.

For a software dependency, check the exact package, source, version, licence, transitive dependencies, platform support, maintenance, and runtime network behaviour. Do not add a dependency whose licence is not approved by the repository's current dependency policy. Do not silently replace or bundle a dependency.

Do not read or copy proprietary implementation code, UI text, icon artwork, presets, templates, or other protected assets. When a licence or source cannot be verified, stop and report the gap rather than guessing.
