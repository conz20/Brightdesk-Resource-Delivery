# Speech-recognition model resource delivery

**Status:** Voice-specific design contract only. The shared Resource Delivery downloader, signed-manifest verifier, versioned resource installer, update planner and ownership-aware uninstaller are being implemented on draft PR #1. No Voice-specific approved catalogue, signing-key operations, published speech model or product integration exists yet.  
**Reviewed:** 2 December 2026.

## Purpose and ownership

This contract covers secure delivery of local speech-recognition model packs to Brightdesk-Voice. It extends Resource Delivery's general secure-download requirements without replacing the voice engine's model-pack manifest, language coverage catalogue or recognition-quality decisions.

- **Brightdesk-Voice** owns the recognition contract, model-pack manifest, model capability claims, measured quality, model runtime integration, language/locale registry, and admission decision.
- **Brightdesk-Localization** owns language metadata, display names, locale conventions and spelling/translation resources. A dictionary or UI translation pack is not a speech model.
- **Brightdesk-Resource-Delivery** owns approved catalogue retrieval, Brightdesk-origin download transport, package integrity checks, safe local installation, activation, updates, rollback and ownership-checked removal. Its generic lifecycle APIs are on draft PR #1 and are not yet production-approved.
- **Brightdesk-Suite and the ten products** own the first-run prompt, the user's preferred dictation language, progress display, cancellation and dictation controls.
- **Brightdesk-Release-Tools** retains release-manifest and artifact-integrity audit authority.

Resource Delivery must not assign a language a recognition status or make an unverified upstream model claim eligible for installation.

## First-install language flow

1. On first launch after installation, the product reads the operating system's ordered preferred-language list through the protected native bridge.
2. Brightdesk checks the shared local preference store. A previously saved user choice always takes priority.
3. The client retrieves the signed Brightdesk speech-resource catalogue only from the official Brightdesk-controlled language-resource endpoint.
4. It matches the saved or detected BCP 47 tag against **approved**, locally deliverable model packs. Matching must preserve language identity, script and meaningful regional variants.
5. An exact compatible model may be selected automatically. A regional, script-unspecified or broader-language fallback must be clearly identified and confirmed by the user. A known script conflict, macrolanguage substitution or language change must never happen silently.
6. Before installation, show the language name, exact locale tag, model/recognition mode, package size and required free disk space. Do not hide a large download inside an ordinary application update.
7. The preferred approved pack is installed automatically as the first-run default unless the user cancels or skips it. A user must not need to search for the pack manually. The products remain usable if the person skips the speech resource; dictation is marked unavailable until a pack is installed.
8. If the device is offline, there is no exact approved pack, storage is insufficient, or verification fails, do not install an alternative without permission. Explain that the pack can be installed later or supplied by a verified offline resource bundle.
9. Other preferred languages may be offered as optional additional packs after the initial selection. Do not install every model in the global language catalogue during first run.
10. The selected model and saved preference are shared by Pages, Sheets, Decks, Notes, Database, Forms, Lists, Planner, To Do and Workspace on that computer.

A computer's interface language is a starting suggestion, not proof of the language the person speaks. The user can change the preference at any time.

## Separate capability manifest and delivery catalogue

Keep the voice model-pack manifest and delivery record separate.

### Voice model-pack manifest

The manifest owned by Brightdesk-Voice describes the actual recognition resource:

- pack identity and semantic version;
- runtime name/version and supported recognition mode (offline utterance or online streaming in the runtime's terminology);
- exact BCP 47 language claims and script/locale limitations;
- artifact paths, roles, sizes and SHA-256 digests;
- model, tokenizer, tokens, configuration, vocabulary and required auxiliary assets;
- independent licence and redistribution-review status for each artifact or relevant package;
- upstream project, exact checkpoint/conversion revision, provenance URLs and attribution;
- detached signature and trusted signing-key identity;
- local installation policy.

A runtime licence is not proof of model-weight, tokenizer, corpus, conversion or redistribution rights. No pack can be approved until every distributed component and required notice is reviewed.

### Brightdesk delivery catalogue entry

Resource Delivery's signed catalogue record identifies the approved Voice manifest and its transport package. It should contain:

- stable resource ID and immutable version;
- manifest identity and digest;
- official Brightdesk-controlled download location (never a third-party origin);
- exact compressed-package size and SHA-256 digest;
- inner manifest and artifact digest references;
- operating system and CPU architecture compatibility;
- minimum free storage requirement and declared peak extraction space;
- supported BCP 47 tags as copied from the approved Voice manifest, not inferred from a language-name string;
- model size class and estimated memory requirements;
- first-run default eligibility and maximum automatic-download size policy;
- release state, catalogue revision and expiry/revocation status.

Every catalogue and package needs cryptographic authenticity. Transport security alone is not sufficient. Catalogue signing and model-pack signing should use Brightdesk-controlled keys with an offline-protected release process, key IDs, rotation and revocation. Production keys do not exist yet and must not be fabricated or embedded in a development build.

## Approved origins and network boundary

- Customer software may contact only explicit Brightdesk-controlled HTTPS origins for official product updates and language-resource discovery/download/update.
- A catalogue entry must not redirect to arbitrary third-party model hosts, object stores, public model hubs or community mirrors.
- Validate the final origin after every redirect. Reject credentials in URLs, unexpected ports, unapproved hosts and non-HTTPS transport.
- No URL from an upstream model card or source repository may be used as a runtime download location.
- No external package manager, runtime installer script, executable or model code is invoked during resource installation.
- The downloader receives no document text, transcript, audio, microphone samples, user account details or machine fingerprint. Requests contain only the resource ID/version and transport-integrity data required to retrieve the approved file.
- No analytics, telemetry, crash reports or language-preference uploads are permitted.

## Download, verification and safe installation

- Check catalogue signature, trusted key status, resource ID, release state, allowed endpoint, version, byte size, platform and architecture before transfer.
- Enforce declared compressed size, maximum download size, extraction size, file count, path depth and per-file size. Abort on quota exceedance.
- Use resumable downloads only when the server's immutable package identity and byte ranges are validated. Otherwise restart safely.
- Write to a private staging directory under the shared Brightdesk Voice resource root. Do not write directly into an active model directory.
- Reject absolute paths, parent traversal, duplicate/case-colliding paths, alternate data streams, device nodes, symlinks, hard-link escapes and path-normalisation ambiguity.
- Verify the package digest before extraction; verify the signed Voice model-pack manifest; verify every artifact digest and declared size after extraction.
- Ensure the manifest language claims exactly match the approved catalogue entry. An unsupported extra language claim must not be activated.
- Install files with restricted permissions. Do not execute model or tokenizer files.
- Activate with an atomic version pointer/rename only after every verification passes.
- Preserve the last-known-good pack during installation and updates. Failed download, signature, hash, extraction or activation must roll back without deleting the existing pack.
- Support explicit uninstall and stale-version cleanup without removing a pack still in use by another Brightdesk product.
- Provide visible progress, cancellation and a clear failure reason. Cancellation removes staging files but leaves the active pack untouched.

## Shared local resource store

All ten products use one per-computer store beneath the operating system's shared Brightdesk app-data directory:

\`\`\`text
<OS appData>/Brightdesk/Voice/Models/<resource-id>/<version>/
\`\`\`

Keep the selected language preference separate from installed resources. The preference is one BCP 47 tag and may exist even when no matching model is installed. A model pack can serve multiple languages and should not be duplicated for each tag.

The per-product installer must not create ten copies of the same model. Uninstalling one product must not delete a shared pack that another product uses. Removing the final Brightdesk product may offer to remove the shared model store, with clear confirmation.

## Model size and device-aware choice

- Use the pack's verified compressed size, expanded size and measured peak memory requirement.
- Prefer a compact, quality-tested model appropriate to the local CPU and available RAM. Do not choose solely by number of upstream language labels.
- The initial language pack should be the smallest approved model that meets the target locale's published quality and dictation-mode thresholds. Large specialist packs remain opt-in.
- The 300M Omnilingual CTC int8 model is currently a Voice research candidate, not an approved or published resource. Its upstream language/script list and 7B LLM quality table do not approve the smaller CTC checkpoint.
- Keep offline phrase/utterance and live streaming capabilities distinct. Do not advertise streaming when only offline recognition is available.

## Cross-platform acceptance tests

Test on supported Windows, macOS and Linux versions:

- exact system-language match and user override;
- regional and script fallback requiring confirmation;
- unsupported locale, invalid locale, C/POSIX and no-network cases;
- first-run automatic installation of only the selected approved pack;
- no duplicate downloads when a second product launches;
- shared pack access across all ten products and independent uninstall behavior;
- low disk space, interrupted transfer, corrupt package, invalid/revoked signature and wrong platform;
- malicious archive paths, symlink/hard-link escapes, duplicate paths and size-bomb cases;
- rollback preserving the previous active model;
- offline recognition after installation and no runtime third-party calls;
- no audio, transcript, document content, personal information or language preference transmitted;
- screen-reader, keyboard, progress, cancellation and readable language-name behavior.

No resource may be described as downloadable, installed, supported or production-ready until these tests, exact-head CI, signing-key review and release approval are complete.

## Current implementation status

The generic Resource Delivery foundation and the first draft implementations of download, signed-manifest verification, immutable resource installation, update planning and ownership-aware uninstallation are present on PR #1. This speech document remains a design contract only. No production Voice signing key, approved ASR model pack, official speech catalogue endpoint or customer application integration has been created. Cross-platform qualification, atomic consumer inventory adapters, staging/orphan recovery, production key operations and exact-head CI are still outstanding.
