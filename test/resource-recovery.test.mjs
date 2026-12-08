import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
