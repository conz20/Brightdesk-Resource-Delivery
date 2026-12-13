# Resource-delivery source review and boundaries

**Reviewed source:** `storytold/artcraft`, tag `artcraft-v0.41.1`, commit `07ebde1454d4bc99f0d9add90618fb4d871f6b1d`.

## Brightdesk Resource Delivery owns approved application resources

Brightdesk-Resource-Delivery is for approved Brightdesk-controlled resource payloads such as language resources, model packages or other explicitly approved shared runtime data. It is not a general downloader for user files, images, audio, video, documents or editor projects.

Customer products must continue to work offline with resources already installed. Any permitted network access must remain within the official Brightdesk update and language-resource channels.

## Upstream media-cache assessment

The ArtCraft native backend includes `artcraft-native/src/backend/media_cache.rs`. The reviewed implementation is tied to the egui renderer and remote media/CDN references. It is not a portable local resource installer and would add an external origin plus UI-specific texture behaviour. It is not copied.

The reviewed API clients also include hosted upload/download media endpoints, session credentials, provider job identifiers and remote asset references. These are excluded from Brightdesk Resource Delivery.

## Brightdesk delivery requirements

- Accept only explicitly approved resource descriptors and official Brightdesk-controlled origins.
- Verify exact manifest bytes, signature, key identity, sequence/rollback rules, expected size and digest before install.
- Stream downloads with strict size bounds, cancellation and redirect/origin enforcement.
- Install atomically without clobbering an existing verified version.
- Keep a recoverable previous resource version until the new inventory is read back and validated.
- Never interpret a user-supplied URL or project/media reference as an approved download instruction.
- Do not download customer documents or editor media, and do not send file content to a service.
- Keep product-local import, preview, printing and export flows in the owning product and local shared-media interfaces.

## Status

No ArtCraft remote media cache, CDN URL, session token, media upload/download client or provider resource manifest was imported. The current Brightdesk Resource Delivery implementation and its pre-production approval gates remain authoritative.