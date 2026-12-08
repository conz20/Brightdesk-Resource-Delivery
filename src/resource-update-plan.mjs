import { validateResource } from './resource-manifest.mjs';
import { isVerifiedManifest } from './signed-manifest.mjs';

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const RESOURCE_ORIGIN = 'https://resource-delivery.invalid';
const DEFAULT_MAX_RESOURCE_BYTES = 50 * 1024 * 1024;
const RESOURCE_UPDATE_PLANS = new WeakSet();

function compareStableText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function validateStoredResource(resource, maxBytes, label) {
  assertObject(resource, label);
  // Previously installed resources may have come from an origin that is no longer approved.
  // Validate their stored identity/path/integrity fields without re-authorizing their old URL.
  const url = `${RESOURCE_ORIGIN}/stored-resource`;
  const validated = validateResource({
    id: resource.id,
    version: resource.version,
    url,
    path: resource.path,
    size: resource.size,
    sha256: resource.sha256,
  }, {
    allowedOrigins: [RESOURCE_ORIGIN],
    maxBytes,
  });
  return validated;
}

function validateState(state, maxBytes) {
  assertObject(state, 'Current resource state');
  if (!Number.isSafeInteger(state.sequence) || state.sequence < 0) {
    throw new RangeError('Current manifest sequence must be a non-negative safe integer');
  }
  if (state.sequence > 0 &&
      (typeof state.manifestSha256 !== 'string' || !SHA256_PATTERN.test(state.manifestSha256))) {
    throw new TypeError('Current manifest SHA-256 is required for an accepted sequence');
  }
  if (state.sequence === 0 && state.manifestSha256 != null &&
      (typeof state.manifestSha256 !== 'string' || !SHA256_PATTERN.test(state.manifestSha256))) {
    throw new TypeError('Current manifest SHA-256 must be a 64-character hexadecimal digest');
  }
  if (state.inventorySha256 !== undefined &&
      (typeof state.inventorySha256 !== 'string' || !SHA256_PATTERN.test(state.inventorySha256))) {
    throw new TypeError('Current inventory SHA-256 must be a 64-character hexadecimal digest');
  }
  if (!Array.isArray(state.resources)) throw new TypeError('Current resources must be an array');

  const ids = new Set();
  const paths = new Set();
  const resources = state.resources.map(resource => {
    const validated = validateStoredResource(resource, maxBytes, 'Stored resource');
    const id = validated.id.normalize('NFC').toLowerCase();
    const path = validated.path.normalize('NFC').toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate current resource identifier: ${validated.id}`);
    if (paths.has(path)) throw new Error(`Duplicate current resource path: ${validated.path}`);
    ids.add(id);
    paths.add(path);
    return validated;
  });
  return { sequence: state.sequence, manifestSha256: state.manifestSha256 ?? null, resources };
}

/**
 * Compare installed resource state with a verified signed manifest.
 * Missing manifest entries are returned as removal candidates only; this
 * planner never deletes resources or changes the supplied state.
 */
export function isResourceUpdatePlan(value) {
  return Boolean(value && typeof value === 'object' && RESOURCE_UPDATE_PLANS.has(value) &&
    typeof value.expiresAt === 'string' && Date.now() < Date.parse(value.expiresAt));
}

export function planResourceUpdate(currentState, verifiedManifest, options = {}) {
  const {
    allowedOrigins,
    maxResourceBytes = DEFAULT_MAX_RESOURCE_BYTES,
  } = options;

  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('An explicit approved-origin list is required');
  }
  if (!Number.isSafeInteger(maxResourceBytes) || maxResourceBytes < 1) {
    throw new RangeError('Maximum resource size must be a positive safe integer');
  }

  const current = validateState(currentState, maxResourceBytes);
  assertObject(verifiedManifest, 'Verified manifest');
  if (!isVerifiedManifest(verifiedManifest)) {
    throw new TypeError('Verified manifest must be returned by verifySignedManifest');
  }
  if (!Number.isSafeInteger(verifiedManifest.sequence) || verifiedManifest.sequence < 1) {
    throw new TypeError('Verified manifest sequence must be a positive safe integer');
  }
  if (typeof verifiedManifest.manifestSha256 !== 'string' ||
      !SHA256_PATTERN.test(verifiedManifest.manifestSha256)) {
    throw new TypeError('Verified manifest SHA-256 must be a 64-character hexadecimal digest');
  }
  if (verifiedManifest.sequence < current.sequence) {
    throw new Error('Verified manifest is older than the saved resource state; rollback is not permitted');
  }
  if (verifiedManifest.sequence === current.sequence && current.sequence > 0 &&
      verifiedManifest.manifestSha256.toLowerCase() !== current.manifestSha256.toLowerCase()) {
    throw new Error('A different manifest digest cannot reuse the saved sequence');
  }

  assertObject(verifiedManifest.manifest, 'Verified manifest document');
  if (!Array.isArray(verifiedManifest.manifest.resources)) {
    throw new TypeError('Verified manifest resources must be an array');
  }

  const ids = new Set();
  const paths = new Set();
  const desired = verifiedManifest.manifest.resources.map(resource => {
    const validated = validateResource(resource, {
      allowedOrigins,
      maxBytes: maxResourceBytes,
    });
    const id = validated.id.normalize('NFC').toLowerCase();
    const path = validated.path.normalize('NFC').toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate target resource identifier: ${validated.id}`);
    if (paths.has(path)) throw new Error(`Duplicate target resource path conflict: ${validated.path}`);
    ids.add(id);
    paths.add(path);
    return validated;
  });

  const currentById = new Map(current.resources.map(item => [item.id.normalize('NFC').toLowerCase(), item]));
  const desiredIds = new Set(desired.map(item => item.id.normalize('NFC').toLowerCase()));
  const install = [];
  const update = [];
  const unchanged = [];

  for (const next of desired) {
    const previous = currentById.get(next.id.normalize('NFC').toLowerCase());
    if (!previous) {
      install.push(next);
      continue;
    }
    const sameVersion = previous.version === next.version;
    const same = sameVersion &&
      previous.path.normalize('NFC').toLowerCase() === next.path.normalize('NFC').toLowerCase() &&
      previous.size === next.size &&
      previous.sha256.toLowerCase() === next.sha256.toLowerCase();
    if (sameVersion && !same) {
      throw new Error(`Resource ${next.id} version ${next.version} is immutable; changed content or path requires a new version`);
    }
    (same ? unchanged : update).push(next);
  }

  const removalCandidates = current.resources.filter(item =>
    !desiredIds.has(item.id.normalize('NFC').toLowerCase()),
  );

  const sortById = (a, b) => compareStableText(a.id, b.id);
  install.sort(sortById);
  update.sort(sortById);
  unchanged.sort(sortById);
  removalCandidates.sort(sortById);

  const plan = deepFreeze({
    schemaVersion: 1,
    currentSequence: current.sequence,
    currentManifestSha256: current.manifestSha256,
    currentInventorySha256: currentState.inventorySha256 ?? null,
    sequence: verifiedManifest.sequence,
    manifestSha256: verifiedManifest.manifestSha256.toLowerCase(),
    expiresAt: verifiedManifest.manifest.expiresAt,
    install,
    update,
    unchanged,
    verifiedResources: desired,
    removalCandidates,
    // Deletion is intentionally never automatic during update planning.
    remove: [],
  });
  RESOURCE_UPDATE_PLANS.add(plan);
  return plan;
}
