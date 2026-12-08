import { generateKeyPairSync, sign } from 'node:crypto';
import { verifySignedManifest } from '../../src/signed-manifest.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keyId = 'brightdesk-test-resource-key';
const trustedKeys = new Map([[keyId, publicKey]]);
const allowedOrigins = ['https://resources.brightdesk.example'];

export function makeVerifiedManifest(resources, options = {}) {
  const verificationTime = options.now ?? Date.now();
  const issuedAt = options.issuedAt ?? new Date(verificationTime - 60 * 60 * 1000).toISOString();
  const expiresAt = options.expiresAt ?? new Date(verificationTime + 30 * 24 * 60 * 60 * 1000).toISOString();
  const sequence = options.sequence ?? 1;
  const manifest = {
    schemaVersion: 1,
    keyId,
    sequence,
    issuedAt,
    expiresAt,
    resources,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const signature = sign(null, manifestBytes, privateKey).toString('base64');
  return verifySignedManifest({
    manifestBytes,
    signature,
    keyId,
    trustedKeys,
    allowedOrigins,
    now: verificationTime,
  });
}
