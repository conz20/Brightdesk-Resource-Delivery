import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { validateResource } from './resource-manifest.mjs';

const MAX_KEY_ID_LENGTH = 128;
const MANIFEST_FIELDS = ['schemaVersion', 'keyId', 'sequence', 'issuedAt', 'expiresAt', 'resources'];
const VERIFIED_MANIFESTS = new WeakMap();

function positiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
}

function parseCanonicalTimestamp(value, field) {
  if (typeof value !== 'string') throw new TypeError(`Manifest ${field} must be an ISO timestamp`);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new TypeError(`Manifest ${field} must be a canonical UTC ISO timestamp`);
  }
  return parsed;
}


function rejectDuplicateJsonObjectKeys(text) {
  const containers = [];
  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (character === '{') {
      containers.push({ type: 'object', keys: new Set() });
      index += 1;
      continue;
    }
    if (character === '[') {
      containers.push({ type: 'array' });
      index += 1;
      continue;
    }
    if (character === '}' || character === ']') {
      containers.pop();
      index += 1;
      continue;
    }
    if (character !== '"') {
      index += 1;
      continue;
    }

    const start = index;
    index += 1;
    while (index < text.length) {
      if (text[index] === '\\') {
        index += 2;
        continue;
      }
      if (text[index] === '"') {
        index += 1;
        break;
      }
      index += 1;
    }

    let next = index;
    while (next < text.length && /\\s/.test(text[next])) next += 1;
    const container = containers.at(-1);
    if (text[next] === ':' && container?.type === 'object') {
      // JSON.parse decodes escapes so "sequence" and "\\u0073equence"
      // are compared as the same property name.
      const key = JSON.parse(text.slice(start, index));
      if (container.keys.has(key)) {
        throw new TypeError(\`Signed manifest contains a duplicate JSON object key: \${key}\`);
      }
      container.keys.add(key);
    }
  }
}

function toManifestBytes(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value);
  throw new TypeError('Manifest bytes must be a UTF-8 string, Buffer or Uint8Array');
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

/**
 * Verify exact serialized manifest bytes with a caller-pinned Ed25519 public
 * key, then validate freshness, rollback sequence and each resource descriptor.
 * The caller persists the accepted sequence and exact-byte SHA-256 digest.
 * Key distribution and rotation remain the caller's trust responsibility.
 */
export function isVerifiedManifest(value) {
  const expiresAt = value && typeof value === 'object' ? VERIFIED_MANIFESTS.get(value) : undefined;
  return Number.isSafeInteger(expiresAt) && Date.now() < expiresAt;
}

export function verifySignedManifest(input = {}) {
  const {
    manifestBytes,
    signature,
    keyId,
    trustedKeys,
    allowedOrigins = [],
    maxManifestBytes = 1024 * 1024,
    maxResourceBytes = 50 * 1024 * 1024,
    maxManifestLifetimeMs = 90 * 24 * 60 * 60 * 1000,
    clockSkewMs = 5 * 60 * 1000,
    minimumSequence = 0,
    minimumManifestSha256 = null,
    now = Date.now(),
    maxResources = 10000,
  } = input;

  if (typeof keyId !== 'string' || keyId.length === 0 || keyId.length > MAX_KEY_ID_LENGTH ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(keyId)) {
    throw new TypeError('A valid manifest signing key identifier is required');
  }
  if (!(trustedKeys instanceof Map)) throw new TypeError('Trusted signing keys must be supplied as a Map');
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => typeof origin !== 'string')) {
    throw new TypeError('Approved origins must be an array of origin strings');
  }
  const configuredKey = trustedKeys.get(keyId);
  if (!configuredKey) throw new Error(`No trusted key is configured for key identifier: ${keyId}`);

  positiveSafeInteger(maxManifestBytes, 'Manifest size limit');
  positiveSafeInteger(maxResourceBytes, 'Resource size limit');
  positiveSafeInteger(maxManifestLifetimeMs, 'Manifest lifetime limit');
  if (!Number.isSafeInteger(clockSkewMs) || clockSkewMs < 0) throw new RangeError('Clock skew must be a non-negative safe integer');
  if (!Number.isSafeInteger(minimumSequence) || minimumSequence < 0) throw new RangeError('Minimum manifest sequence must be a non-negative safe integer');
  if (minimumManifestSha256 !== null &&
      (typeof minimumManifestSha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(minimumManifestSha256))) {
    throw new TypeError('Minimum manifest SHA-256 must be a 64-character hexadecimal digest');
  }
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('Current time must be a non-negative safe integer');
  if (!Number.isSafeInteger(maxResources) || maxResources < 1) throw new RangeError('Maximum resource count must be a positive safe integer');

  const bytes = toManifestBytes(manifestBytes);
  if (bytes.length === 0 || bytes.length > maxManifestBytes) throw new RangeError('Manifest is empty or exceeds the configured size limit');
  const manifestSha256 = createHash('sha256').update(bytes).digest('hex');
  if (typeof signature !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signature)) {
    throw new TypeError('Manifest signature must be canonical base64');
  }
  const signatureBytes = Buffer.from(signature, 'base64');
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature) {
    throw new TypeError('Manifest signature must be a 64-byte Ed25519 signature in canonical base64');
  }

  let publicKey;
  try {
    if (configuredKey?.type === 'public') {
      publicKey = configuredKey;
    } else {
      const keyText = typeof configuredKey === 'string'
        ? configuredKey
        : Buffer.isBuffer(configuredKey) || configuredKey instanceof Uint8Array
          ? Buffer.from(configuredKey).toString('utf8')
          : '';
      if (configuredKey?.type === 'private' ||
          (keyText.includes('PRIVATE KEY')) ||
          (configuredKey && typeof configuredKey === 'object' && 'd' in configuredKey)) {
        throw new TypeError('Private signing keys must never be stored by the verifier');
      }
      publicKey = createPublicKey(configuredKey);
    }
  } catch {
    throw new TypeError('Configured manifest key is not a valid public key');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new TypeError('Manifest signing key must be Ed25519');
  if (!verifySignature(null, bytes, publicKey, signatureBytes)) throw new Error('Manifest signature verification failed');

  let manifestText;
  try {
    manifestText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError('Signed manifest must contain valid UTF-8');
  }
  rejectDuplicateJsonObjectKeys(manifestText);
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw new TypeError('Signed manifest is not valid JSON');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new TypeError('Signed manifest must be a JSON object');
  }
  const fields = Object.keys(manifest).sort();
  const expectedFields = [...MANIFEST_FIELDS].sort();
  if (fields.length !== expectedFields.length || fields.some((field, index) => field !== expectedFields[index])) {
    throw new TypeError('Signed manifest contains unsupported or missing schema fields');
  }
  if (manifest.schemaVersion !== 1) throw new Error('Unsupported signed manifest schema version');
  if (manifest.keyId !== keyId) throw new Error('Manifest key identifier does not match the verifying key');
  if (!Number.isSafeInteger(manifest.sequence) || manifest.sequence < 1) {
    throw new TypeError('Manifest sequence must be a positive safe integer');
  }
  if (manifest.sequence < minimumSequence) throw new Error('Manifest sequence is older than the minimum accepted sequence');
  if (manifest.sequence === minimumSequence && minimumSequence > 0) {
    if (minimumManifestSha256 === null) {
      throw new Error('A saved manifest SHA-256 digest is required to re-verify the same sequence');
    }
    if (manifestSha256 !== minimumManifestSha256.toLowerCase()) {
      throw new Error('Manifest digest differs from the previously accepted manifest at the same sequence');
    }
  }

  const issuedAt = parseCanonicalTimestamp(manifest.issuedAt, 'issuedAt');
  const expiresAt = parseCanonicalTimestamp(manifest.expiresAt, 'expiresAt');
  if (issuedAt > now + clockSkewMs) throw new Error('Manifest issue time is too far in the future');
  if (expiresAt <= now) throw new Error('Signed manifest has expired');
  if (expiresAt <= issuedAt || expiresAt - issuedAt > maxManifestLifetimeMs) {
    throw new Error('Manifest validity period is invalid or exceeds the configured lifetime');
  }
  if (!Array.isArray(manifest.resources) || manifest.resources.length > maxResources) {
    throw new TypeError('Manifest resources must be an array within the configured entry limit');
  }

  const identifiers = new Set();
  const paths = new Set();
  manifest.resources = manifest.resources.map(resource => {
    const validated = validateResource(resource, { allowedOrigins, maxBytes: maxResourceBytes });
    const identifier = validated.id.normalize('NFC').toLowerCase();
    const installPath = validated.path.normalize('NFC').toLowerCase();
    if (identifiers.has(identifier)) throw new Error(`Duplicate resource identifier: ${validated.id}`);
    if (paths.has(installPath)) throw new Error(`Duplicate resource install path: ${validated.path}`);
    identifiers.add(identifier);
    paths.add(installPath);
    return validated;
  });

  const verified = Object.freeze({
    keyId,
    sequence: manifest.sequence,
    manifestSha256,
    manifest: deepFreeze(manifest),
  });
  VERIFIED_MANIFESTS.set(verified, expiresAt);
  return verified;
}
