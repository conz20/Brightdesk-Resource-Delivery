import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverResourceStore } from '../src/resource-recovery.mjs';

const makeStage = async (root, name, createdAt, marker = true) => {
  const directory = join(root, '.brightdesk-resource-store', 'staging', name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'payload.download'), Buffer.from('partial data'));
  if (marker) {
    await writeFile(join(directory, '.brightdesk-stage.json'), JSON.stringify({
      schemaVersion: 1,
      resourceId: 'dictionary-en-AU',
      version: '1.0.0',
      createdAt,
    }), { mode: 0o600 });
  }
  return directory;
};
const withLock = async operation => operation();

test('removes only marked staging folders older than the configured grace period', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  try {
    const now = Date.now();
    const old = await makeStage(root, 'resource-old', new Date(now - 60_000).toISOString());
    const recent = await makeStage(root, 'resource-recent', new Date(now - 1_000).toISOString());
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      maxAgeMs: 10_000,
      now,
    });
    assert.deepEqual(result.removed, ['resource-old']);
    assert.deepEqual(result.retained, [{ name: 'resource-recent', reason: 'not-old-enough' }]);
    await assert.rejects(readFile(join(old, 'payload.download')), { code: 'ENOENT' });
    await readFile(join(recent, 'payload.download'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not remove staging folders without a valid ownership marker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  try {
    const now = Date.now();
    const unmarked = await makeStage(root, 'resource-unmarked', new Date(now - 60_000).toISOString(), false);
    const invalid = await makeStage(root, 'resource-invalid', new Date(now - 60_000).toISOString());
    await writeFile(join(invalid, '.brightdesk-stage.json'), '{not json');
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      maxAgeMs: 10_000,
      now,
    });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.retained, [
      { name: 'resource-invalid', reason: 'invalid-marker' },
      { name: 'resource-unmarked', reason: 'missing-marker' },
    ]);
    await readFile(join(unmarked, 'payload.download'));
    await readFile(join(invalid, 'payload.download'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('retains oversized staging markers instead of reading unbounded metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  try {
    const now = Date.now();
    const stage = await makeStage(root, 'resource-oversized-marker', new Date(now - 60_000).toISOString());
    const marker = {
      schemaVersion: 1,
      resourceId: 'dictionary-en-AU',
      version: '1.0.0',
      createdAt: new Date(now - 60_000).toISOString(),
    };
    const oversized = JSON.stringify(marker) + ' '.repeat(8_192);
    await writeFile(join(stage, '.brightdesk-stage.json'), oversized, { mode: 0o600 });

    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      maxAgeMs: 0,
      now,
    });

    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.retained, [
      { name: 'resource-oversized-marker', reason: 'invalid-marker' },
    ]);
    await readFile(join(stage, 'payload.download'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('honours cancellation after marker validation and before staging removal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  try {
    const now = Date.now();
    const stage = await makeStage(root, 'resource-cancel-before-removal', new Date(now - 60_000).toISOString());
    const controller = new AbortController();
    let abortedReads = 0;
    const signal = new Proxy(controller.signal, {
      get(target, property) {
        if (property === 'aborted') {
          abortedReads += 1;
          if (abortedReads === 3) {
            controller.abort(new Error('Recovery cancelled before staging cleanup'));
          }
          return target.aborted;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    await assert.rejects(recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      maxAgeMs: 0,
      now,
      signal,
    }), /Recovery cancelled before staging cleanup/);

    await readFile(join(stage, 'payload.download'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not follow or remove symlinked staging entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-outside-'));
  try {
    await writeFile(join(outside, 'keep.txt'), 'keep');
    const staging = join(root, '.brightdesk-resource-store', 'staging');
    await mkdir(staging, { recursive: true });
    await symlink(outside, join(staging, 'resource-link'), 'dir');
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      maxAgeMs: 0,
      now: Date.now(),
    });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.retained, [{ name: 'resource-link', reason: 'unsafe-entry' }]);
    assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('requires the cross-product store lock before inspecting staging data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  try {
    await assert.rejects(recoverResourceStore({ root }), /withResourceStoreLock/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects an invalid store root instead of following it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-outside-'));
  try {
    const linkedRoot = join(root, 'linked-root');
    await symlink(outside, linkedRoot, 'dir');
    await assert.rejects(recoverResourceStore({
      root: linkedRoot,
      withResourceStoreLock: withLock,
    }), /real directory|symbolic link/i);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

const hashSegment = value => createHash('sha256').update(value, 'utf8').digest('hex');
const managedVersionDirectory = (root, id, version) => join(
  root,
  '.brightdesk-resource-store',
  'versions',
  hashSegment(id.normalize('NFC').toLowerCase()),
  hashSegment(version.normalize('NFC')),
);
const emptyInventory = () => ({
  schemaVersion: 1,
  manifestSequence: 0,
  manifestSha256: null,
  resources: [],
});

test('removes only old empty immutable-version directories absent from the locked inventory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-orphans-'));
  try {
    const now = Date.now();
    const orphan = managedVersionDirectory(root, 'orphan-font', '1.0.0');
    const idHash = hashSegment('orphan-font');
    const versionHash = hashSegment('1.0.0');
    const idDirectory = join(root, '.brightdesk-resource-store', 'versions', idHash);
    await mkdir(orphan, { recursive: true });
    const oldTime = new Date(now - 2 * 24 * 60 * 60 * 1000);
    await utimes(orphan, oldTime, oldTime);

    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      getCurrentInventory: async () => emptyInventory(),
      orphanVersionMaxAgeMs: 24 * 60 * 60 * 1000,
      now,
    });

    assert.deepEqual(result.removedVersionDirectories, [
      '.brightdesk-resource-store/versions/' + idHash + '/' + versionHash,
    ]);
    assert.deepEqual(result.retainedVersionDirectories, []);
    await assert.rejects(readFile(orphan), { code: 'ENOENT' });
    assert.deepEqual(await readdir(idDirectory), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('retains inventory-referenced and non-empty immutable-version directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-references-'));
  try {
    const now = Date.now();
    const referenced = managedVersionDirectory(root, 'active-font', '1.0.0');
    const orphanWithPayload = managedVersionDirectory(root, 'orphan-with-payload', '2.0.0');
    await mkdir(referenced, { recursive: true });
    await mkdir(orphanWithPayload, { recursive: true });
    await writeFile(join(orphanWithPayload, 'font.bin'), 'do not delete');
    const oldTime = new Date(now - 2 * 24 * 60 * 60 * 1000);
    await Promise.all([
      utimes(referenced, oldTime, oldTime),
      utimes(orphanWithPayload, oldTime, oldTime),
    ]);
    const logicalPath = 'fonts/ui.bin';
    const idHash = hashSegment('active-font');
    const versionHash = hashSegment('1.0.0');
    const orphanIdHash = hashSegment('orphan-with-payload');
    const orphanVersionHash = hashSegment('2.0.0');
    const inventory = {
      schemaVersion: 1,
      manifestSequence: 0,
      manifestSha256: null,
      resources: [{
        id: 'active-font',
        version: '1.0.0',
        path: '.brightdesk-resource-store/versions/' + idHash + '/' + versionHash + '/' + logicalPath,
        logicalPath,
        size: 10,
        sha256: 'a'.repeat(64),
        consumers: ['brightdesk-pages'],
        ownerApprovedRemoval: false,
      }],
    };

    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      getCurrentInventory: async () => inventory,
      orphanVersionMaxAgeMs: 24 * 60 * 60 * 1000,
      now,
    });

    assert.deepEqual(result.removedVersionDirectories, []);
    assert.deepEqual(result.retainedVersionDirectories, [
      {
        path: '.brightdesk-resource-store/versions/' + idHash + '/' + versionHash,
        reason: 'referenced-by-inventory',
      },
      {
        path: '.brightdesk-resource-store/versions/' + orphanIdHash + '/' + orphanVersionHash,
        reason: 'not-empty',
      },
    ]);
    assert.equal(await readFile(join(orphanWithPayload, 'font.bin'), 'utf8'), 'do not delete');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects an invalid inventory before deleting any staging or version data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-invalid-inventory-'));
  try {
    const now = Date.now();
    const staging = await makeStage(root, 'resource-old', new Date(now - 60_000).toISOString());
    const orphan = managedVersionDirectory(root, 'orphan-font', '1.0.0');
    await mkdir(orphan, { recursive: true });
    await assert.rejects(recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      getCurrentInventory: async () => ({ schemaVersion: 1, resources: 'not-an-array' }),
      maxAgeMs: 0,
      orphanVersionMaxAgeMs: 0,
      now,
    }), /inventory/i);
    await readFile(join(staging, 'payload.download'));
    assert.deepEqual(await readdir(orphan), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not remove a recently created empty immutable-version directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-recent-version-'));
  try {
    const now = Date.now();
    const recent = managedVersionDirectory(root, 'recent-orphan', '1.0.0');
    const idHash = hashSegment('recent-orphan');
    const versionHash = hashSegment('1.0.0');
    await mkdir(recent, { recursive: true });
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      getCurrentInventory: async () => emptyInventory(),
      orphanVersionMaxAgeMs: 60_000,
      now,
    });
    assert.deepEqual(result.removedVersionDirectories, []);
    assert.deepEqual(result.retainedVersionDirectories, [{
      path: '.brightdesk-resource-store/versions/' + idHash + '/' + versionHash,
      reason: 'not-old-enough',
    }]);
    assert.deepEqual(await readdir(recent), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not prune empty version directories without a current inventory reader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-no-inventory-'));
  try {
    const now = Date.now();
    const orphan = managedVersionDirectory(root, 'unknown-owner', '1.0.0');
    await mkdir(orphan, { recursive: true });
    const oldTime = new Date(now - 2 * 24 * 60 * 60 * 1000);
    await utimes(orphan, oldTime, oldTime);
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      orphanVersionMaxAgeMs: 0,
      now,
    });
    assert.deepEqual(result.removedVersionDirectories, []);
    assert.deepEqual(result.retainedVersionDirectories, []);
    assert.deepEqual(await readdir(orphan), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('retains symlinked immutable-version directories without following them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-version-link-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-version-outside-'));
  try {
    const idHash = hashSegment('linked-orphan');
    const versionHash = hashSegment('1.0.0');
    const versions = join(root, '.brightdesk-resource-store', 'versions');
    const idDirectory = join(versions, idHash);
    const linkPath = join(idDirectory, versionHash);
    await mkdir(idDirectory, { recursive: true });
    await writeFile(join(outside, 'keep.txt'), 'keep');
    await symlink(outside, linkPath, 'dir');

    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: withLock,
      getCurrentInventory: async () => emptyInventory(),
      orphanVersionMaxAgeMs: 0,
    });

    assert.deepEqual(result.removedVersionDirectories, []);
    assert.deepEqual(result.retainedVersionDirectories, [{
      path: '.brightdesk-resource-store/versions/' + idHash + '/' + versionHash,
      reason: 'unsafe-entry',
    }]);
    assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('reads current inventory only after acquiring the shared store lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-recovery-inventory-lock-'));
  try {
    const orphan = managedVersionDirectory(root, 'locked-orphan', '1.0.0');
    await mkdir(orphan, { recursive: true });
    const now = Date.now();
    const oldTime = new Date(now - 2 * 24 * 60 * 60 * 1000);
    await utimes(orphan, oldTime, oldTime);
    let lockHeld = false;
    const result = await recoverResourceStore({
      root,
      withResourceStoreLock: async operation => {
        lockHeld = true;
        try {
          return await operation();
        } finally {
          lockHeld = false;
        }
      },
      getCurrentInventory: async () => {
        assert.equal(lockHeld, true);
        return emptyInventory();
      },
      orphanVersionMaxAgeMs: 24 * 60 * 60 * 1000,
      now,
    });
    assert.deepEqual(result.removedVersionDirectories, [
      '.brightdesk-resource-store/versions/' + hashSegment('locked-orphan') + '/' + hashSegment('1.0.0'),
    ]);
    assert.equal(lockHeld, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
