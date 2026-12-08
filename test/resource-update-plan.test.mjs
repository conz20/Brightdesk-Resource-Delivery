import test from 'node:test';
import assert from 'node:assert/strict';
import { planResourceUpdate } from '../src/resource-update-plan.mjs';
import { makeVerifiedManifest } from './helpers/verified-manifest.mjs';

const origin = 'https://resources.brightdesk.example';
const descriptor = (id, overrides = {}) => ({
  id,
  version: '1.0.0',
  url: `${origin}/${id}.bin`,
  path: `resources/${id}.bin`,
  size: 4,
  sha256: 'a'.repeat(64),
  ...overrides,
});
const currentState = {
  sequence: 10,
  manifestSha256: '1'.repeat(64),
  resources: [
    descriptor('same'),
    descriptor('change', { version: '1.0.0', sha256: 'b'.repeat(64) }),
    descriptor('retired'),
  ],
};
const verifiedManifest = makeVerifiedManifest([
  descriptor('same'),
  descriptor('change', { version: '1.1.0', sha256: 'c'.repeat(64) }),
  descriptor('new'),
], { sequence: 11 });
const options = { allowedOrigins: [origin], maxResourceBytes: 1024 };

test('creates a deterministic plan for additions, changes, unchanged resources and removal candidates', () => {
  const plan = planResourceUpdate(currentState, verifiedManifest, options);
  assert.deepEqual(plan.install.map(item => item.id), ['new']);
  assert.deepEqual(plan.update.map(item => item.id), ['change']);
  assert.deepEqual(plan.unchanged.map(item => item.id), ['same']);
  assert.deepEqual(plan.removalCandidates.map(item => item.id), ['retired']);
  assert.equal(plan.sequence, 11);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.install), true);
});

test('does not automatically remove resources missing from the new manifest', () => {
  const plan = planResourceUpdate(currentState, verifiedManifest, options);
  assert.deepEqual(plan.removalCandidates.map(item => item.id), ['retired']);
  assert.equal(plan.remove.length, 0);
});

test('rejects a manifest sequence older than the saved state', () => {
  const older = makeVerifiedManifest(verifiedManifest.manifest.resources, { sequence: 9 });
  assert.throws(() => planResourceUpdate(currentState, older, options), /rollback|older/i);
});

test('rejects a different digest reusing the saved manifest sequence', () => {
  const reused = makeVerifiedManifest([
    descriptor('same'),
    descriptor('change', { version: '1.1.0', sha256: 'c'.repeat(64) }),
    descriptor('new'),
  ], { sequence: 10 });
  assert.throws(() => planResourceUpdate(currentState, reused, options), /same sequence|digest/i);
});

test('allows idempotent planning at the same sequence only for the same digest', () => {
  const sameSequence = makeVerifiedManifest(currentState.resources, { sequence: 10 });
  const matchingState = { ...currentState, manifestSha256: sameSequence.manifestSha256 };
  const plan = planResourceUpdate(matchingState, sameSequence, options);
  assert.equal(plan.sequence, 10);
});

test('rejects duplicate current identifiers and duplicate target paths', () => {
  assert.throws(() => planResourceUpdate({
    ...currentState,
    resources: [descriptor('duplicate'), descriptor('DUPLICATE')],
  }, verifiedManifest, options), /duplicate/i);
  const conflicting = makeVerifiedManifest([
    descriptor('one'), descriptor('two', { path: 'resources/one.bin' }),
  ], { sequence: 11 });
  assert.throws(() => planResourceUpdate(currentState, conflicting, options), /duplicate|conflict/i);
});

test('rejects descriptors whose origin is not approved', () => {
  const unapproved = makeVerifiedManifest([
    descriptor('new', { url: 'https://unapproved.example/new.bin' }),
  ], { sequence: 11 });
  assert.throws(() => planResourceUpdate(currentState, unapproved, options), /approved origin/i);
});

test('rejects a plain object that was not produced by the signed-manifest verifier', () => {
  assert.throws(() => planResourceUpdate(currentState, {
    sequence: 11,
    manifestSha256: '2'.repeat(64),
    manifest: { resources: verifiedManifest.manifest.resources },
  }, options), /verifySignedManifest/i);
});

test('rejects a previously verified manifest after its expiry time', () => {
  const expired = makeVerifiedManifest([descriptor('later')], {
    sequence: 11,
    issuedAt: '2026-12-07T00:00:00.000Z',
    expiresAt: '2026-12-08T00:00:00.000Z',
    now: Date.parse('2026-12-07T12:00:00.000Z'),
  });
  assert.throws(() => planResourceUpdate(currentState, expired, options), /expired|verifySignedManifest/i);
});

test('rejects changed content or install paths under an unchanged resource version', () => {
  const unchangedVersion = makeVerifiedManifest([
    descriptor('same'),
    descriptor('change', { version: '1.0.0', sha256: 'c'.repeat(64) }),
  ], { sequence: 11 });
  assert.throws(() => planResourceUpdate(currentState, unchangedVersion, options), /immutable|new version/i);
});

test('sorts update entries using locale-independent code-point ordering', () => {
  const resources = [descriptor('zebra'), descriptor('éclair'), descriptor('apple')];
  const verified = makeVerifiedManifest(resources, { sequence: 1 });
  const plan = planResourceUpdate(
    { sequence: 0, manifestSha256: null, resources: [] },
    verified,
    options,
  );
  assert.deepEqual(plan.install.map(item => item.id), ['apple', 'zebra', 'éclair']);
});
