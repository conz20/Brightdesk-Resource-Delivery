import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planResourceUninstall, uninstallResources } from '../src/resource-uninstaller.mjs';

const bytes = Buffer.from('Brightdesk managed resource');
const hashSegment = value => createHash('sha256').update(value, 'utf8').digest('hex');
const managedPath = `.brightdesk-resource-store/versions/${hashSegment('dictionary-en-au')}/${hashSegment('1.0.0')}/resources/dictionary.bin`;
const sha256 = createHash('sha256').update(bytes).digest('hex');
const record = (overrides = {}) => ({
  id: 'dictionary-en-AU',
  version: '1.0.0',
  path: managedPath,
  logicalPath: 'resources/dictionary.bin',
  size: bytes.length,
  sha256,
  consumers: ['brightdesk-pages'],
  ownerApprovedRemoval: true,
  ...overrides,
});
const inventory = (...resources) => ({ schemaVersion: 1, resources });
const persist = async (next, expected) => { persisted = next; persistedExpected = expected; };
const runUninstall = (plan, initialInventory, options) => {
  let currentInventory = initialInventory;
  const persistInventory = typeof options.persistInventory === 'function'
    ? async (nextInventory, expectedState) => {
        await options.persistInventory(nextInventory, expectedState);
        currentInventory = nextInventory;
      }
    : undefined;
  return uninstallResources(plan, {
    ...options,
    getCurrentInventory: async () => currentInventory,
    withResourceStoreLock: async operation => operation(),
    authorizeResourceRemoval: options.authorizeResourceRemoval ?? (async () => true),
    persistInventory,
  });
};
let persisted;
let persistedExpected;

test('creates an exact dry-run plan without changing files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    assert.deepEqual(plan.delete.map(item => item.id), ['dictionary-en-AU']);
    assert.deepEqual(plan.releaseOnly, []);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('preserves a shared resource and releases only the requesting consumer claim', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record({ consumers: ['brightdesk-pages', 'brightdesk-sheets'] }));
    const plan = planResourceUninstall('brightdesk-pages', starting);
    assert.deepEqual(plan.delete, []);
    assert.deepEqual(plan.releaseOnly.map(item => item.id), ['dictionary-en-AU']);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.preserved, ['dictionary-en-AU']);
    assert.deepEqual(persisted.resources[0].consumers, ['brightdesk-sheets']);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deletes only an unchanged, owned file and persists the resulting inventory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.equal(persistedExpected.expectedInventorySha256.length, 64);
    assert.deepEqual(result.removed, ['dictionary-en-AU']);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(persisted.resources, []);
    await assert.rejects(readFile(join(root, record().path)), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('keeps modified files and reports an integrity conflict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), Buffer.from('user changed this'));
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.deepEqual(result.removed, []);
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.conflicts[0].reason, 'content-mismatch');
    assert.deepEqual(await readFile(join(root, record().path)), Buffer.from('user changed this'));
    assert.equal(persisted.resources.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects arbitrary customer-document paths even when they are relative', () => {
  assert.throws(() => planResourceUninstall('brightdesk-pages', inventory(
    record({ path: 'documents/customer-notes.txt', logicalPath: 'documents/customer-notes.txt' }),
  )), /version store/i);
});

test('rejects path traversal in trusted inventory records', () => {
  assert.throws(() => planResourceUninstall('brightdesk-pages', inventory(
    record({ path: '../customer-document.txt' }),
  )), /path/i);
});

test('refuses to follow a symlinked directory during removal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-outside-'));
  persisted = undefined;
  try {
    await mkdir(join(outside, ...record().path.split('/').slice(1, -1)), { recursive: true });
    await writeFile(join(outside, ...record().path.split('/').slice(1)), bytes);
    await symlink(outside, join(root, '.brightdesk-resource-store'), 'dir');
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.deepEqual(result.removed, []);
    assert.equal(result.conflicts[0].reason, 'unsafe-path');
    assert.deepEqual(await readFile(join(outside, ...record().path.split('/').slice(1))), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('requires a durable inventory persistence callback before uninstalling', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    await assert.rejects(runUninstall(plan, starting, { root }), /persistInventory/i);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('keeps an owner-controlled resource when physical removal is not approved', async () => {
  const plan = planResourceUninstall('brightdesk-pages', inventory(
    record({ ownerApprovedRemoval: false }),
  ));
  assert.deepEqual(plan.delete, []);
  assert.deepEqual(plan.releaseOnly, []);
  assert.deepEqual(plan.retainByOwner.map(item => item.id), ['dictionary-en-AU']);
});

test('refuses a stale dry-run when another consumer has since claimed the resource', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const reviewed = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', reviewed);
    const current = inventory(record({ consumers: ['brightdesk-pages', 'brightdesk-sheets'] }));
    await assert.rejects(runUninstall(plan, current, { root, persistInventory: persist }), /stale/i);
    assert.equal(persisted, undefined);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a copied or reconstructed uninstall plan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const copied = { ...plan };
    await assert.rejects(runUninstall(copied, starting, {
      root,
      persistInventory: persist,
    }), /planResourceUninstall/i);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects managed paths whose hashed identity does not match the resource ID and version', () => {
  assert.throws(() => planResourceUninstall('brightdesk-pages', inventory(
    record({ path: `.brightdesk-resource-store/versions/${'a'.repeat(64)}/${'b'.repeat(64)}/resources/dictionary.bin` }),
  )), /hash|identity/i);
});

test('rejects a physical managed path whose suffix differs from its recorded logical path', () => {
  assert.throws(() => planResourceUninstall('brightdesk-pages', inventory(
    record({ path: managedPath.replace('dictionary.bin', 'different.bin') }),
  )), /logicalPath|match/i);
});

test('accepts case-normalized resource IDs only with the canonical hashed directory', () => {
  const upper = record({
    id: 'Dictionary-en-AU',
    path: `.brightdesk-resource-store/versions/${hashSegment('dictionary-en-au')}/${hashSegment('1.0.0')}/resources/dictionary.bin`,
  });
  const plan = planResourceUninstall('brightdesk-pages', inventory(upper));
  assert.deepEqual(plan.delete.map(item => item.id), ['Dictionary-en-AU']);
});

test('rejects an inventory record with a missing managed path cleanly', () => {
  assert.throws(() => planResourceUninstall('brightdesk-pages', inventory(
    record({ path: null }),
  )), /managed path.*string|version store/i);
});

test('requires fresh resource-owner approval before physically removing a managed file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, {
      root,
      persistInventory: persist,
      authorizeResourceRemoval: async () => false,
    });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.conflicts, [{
      id: 'dictionary-en-AU',
      reason: 'owner-approval-not-confirmed',
    }]);
    assert.equal(persisted.resources.length, 1);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('collects every owner approval before deleting any resource file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  const otherId = 'other-resource';
  const otherPath = `.brightdesk-resource-store/versions/${hashSegment(otherId)}/${hashSegment('1.0.0')}/resources/other.bin`;
  const otherRecord = record({
    id: otherId,
    path: otherPath,
    logicalPath: 'resources/other.bin',
  });
  const first = record();
  const second = otherRecord;
  const starting = inventory(first, second);
  persisted = undefined;
  try {
    await mkdir(join(root, first.path, '..'), { recursive: true });
    await mkdir(join(root, second.path, '..'), { recursive: true });
    await writeFile(join(root, first.path), bytes);
    await writeFile(join(root, second.path), bytes);
    const plan = planResourceUninstall('brightdesk-pages', starting);
    await assert.rejects(uninstallResources(plan, {
      root,
      getCurrentInventory: async () => starting,
      withResourceStoreLock: async operation => operation(),
      persistInventory: persist,
      authorizeResourceRemoval: async resource => {
        if (resource.id === otherId) throw new Error('owner approval service unavailable');
        return true;
      },
    }), /owner approval service unavailable/i);
    assert.deepEqual(await readFile(join(root, first.path)), bytes);
    assert.deepEqual(await readFile(join(root, second.path)), bytes);
    assert.equal(persisted, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('honours cancellation raised during owner approval before removing any files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  const controller = new AbortController();
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    await assert.rejects(uninstallResources(plan, {
      root,
      getCurrentInventory: async () => starting,
      withResourceStoreLock: async operation => operation(),
      persistInventory: persist,
      signal: controller.signal,
      authorizeResourceRemoval: async () => {
        controller.abort(new Error('cancelled during approval'));
        return true;
      },
    }), /cancelled during approval/i);
    assert.deepEqual(await readFile(join(root, record().path)), bytes);
    assert.equal(persisted, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('treats an already-absent approved resource as an idempotent completed removal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  persisted = undefined;
  try {
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.alreadyAbsent, ['dictionary-en-AU']);
    assert.deepEqual(persisted.resources, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not follow a symbolic link at the final managed file path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-outside-'));
  persisted = undefined;
  try {
    const outsideFile = join(outside, 'customer-file.bin');
    await writeFile(outsideFile, bytes);
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await symlink(outsideFile, join(root, record().path), 'file');
    const starting = inventory(record());
    const plan = planResourceUninstall('brightdesk-pages', starting);
    const result = await runUninstall(plan, starting, { root, persistInventory: persist });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.conflicts, [{
      id: 'dictionary-en-AU',
      reason: 'unsafe-path',
    }]);
    assert.deepEqual(await readFile(outsideFile), bytes);
    assert.equal(persisted.resources.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});


test('recovers safely when inventory persistence fails after an approved file deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-'));
  let current = inventory(record());
  const starting = current;
  const plan = planResourceUninstall('brightdesk-pages', starting);
  persisted = undefined;
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    await assert.rejects(uninstallResources(plan, {
      root,
      getCurrentInventory: async () => starting,
      withResourceStoreLock: async operation => operation(),
      authorizeResourceRemoval: async () => true,
      persistInventory: async () => { throw new Error('inventory storage unavailable'); },
    }), /inventory storage unavailable/i);
    await assert.rejects(readFile(join(root, record().path)), { code: 'ENOENT' });

    const retry = await uninstallResources(plan, {
      root,
      getCurrentInventory: async () => current,
      withResourceStoreLock: async operation => operation(),
      authorizeResourceRemoval: async () => true,
      persistInventory: async (next, expected) => {
        await persist(next, expected);
        current = next;
      },
    });
    assert.deepEqual(retry.removed, []);
    assert.deepEqual(retry.alreadyAbsent, ['dictionary-en-AU']);
    assert.deepEqual(persisted.resources, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('does not report uninstall success until the inventory commit is visible, and supports retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-uninstall-no-commit-'));
  let current = inventory(record());
  try {
    await mkdir(join(root, record().path, '..'), { recursive: true });
    await writeFile(join(root, record().path), bytes);
    const plan = planResourceUninstall('brightdesk-pages', current);
    const noCommit = {
      root,
      getCurrentInventory: async () => current,
      withResourceStoreLock: async operation => operation(),
      authorizeResourceRemoval: async () => true,
      persistInventory: async () => {},
    };

    await assert.rejects(uninstallResources(plan, noCommit), /inventory.*persist|persist.*inventory|read-back/i);
    await assert.rejects(readFile(join(root, record().path)), { code: 'ENOENT' });
    assert.equal(current.resources.length, 1);

    const retry = await uninstallResources(plan, {
      ...noCommit,
      persistInventory: async next => { current = next; },
    });
    assert.deepEqual(retry.removed, []);
    assert.deepEqual(retry.alreadyAbsent, ['dictionary-en-AU']);
    assert.deepEqual(current.resources, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
