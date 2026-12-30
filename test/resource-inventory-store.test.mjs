import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sqlite from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createResourceInventoryStore } from '../src/resource-inventory-store.mjs';
import { fingerprintResourceInventory } from '../src/resource-inventory-fingerprint.mjs';
import { installResource } from '../src/resource-installer.mjs';
import { planResourceUninstall, uninstallResources } from '../src/resource-uninstaller.mjs';
import { recoverResourceStore } from '../src/resource-recovery.mjs';
import { makeVerifiedManifest } from './helpers/verified-manifest.mjs';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const worker = fileURLToPath(new URL('./helpers/inventory-store-worker.mjs', import.meta.url));
const empty = { schemaVersion: 1, manifestSequence: 0, manifestSha256: null, resources: [] };
const accepted = { ...empty, manifestSequence: 1, manifestSha256: 'b'.repeat(64) };
const expecting = inventory => ({
  expectedManifestSequence: inventory.manifestSequence,
  expectedManifestSha256: inventory.manifestSha256,
  expectedInventorySha256: fingerprintResourceInventory(inventory),
});

async function withDirectory(operation) {
  const directory = await mkdtemp(join(tmpdir(), 'brightdesk-inventory-'));
  try {
    await operation(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('starts empty and keeps a saved inventory for a newly opened store', () => withDirectory(async directory => {
  const store = createResourceInventoryStore({ directory });
  assert.deepEqual(await store.getCurrentInventory(), empty);
  await store.persistInventory(accepted, expecting(empty));
  assert.deepEqual(await createResourceInventoryStore({ directory }).getCurrentInventory(), accepted);
}));

test('refuses to overwrite an inventory that changed since it was read', () => withDirectory(async directory => {
  const store = createResourceInventoryStore({ directory });
  await store.persistInventory(accepted, expecting(empty));
  await assert.rejects(store.persistInventory({ ...accepted, manifestSequence: 2 }, expecting(empty)), /changed since/i);
  for (const change of [
    { expectedManifestSequence: 9 },
    { expectedManifestSha256: 'c'.repeat(64) },
    { expectedInventorySha256: 'c'.repeat(64) },
  ]) {
    await assert.rejects(store.persistInventory({ ...accepted, manifestSequence: 2 }, { ...expecting(accepted), ...change }), /changed since/i);
  }
  await assert.rejects(store.persistInventory(accepted), /expected prior/i);
  assert.deepEqual(await store.getCurrentInventory(), accepted);
}));

test('refuses altered or unreadable stored inventory instead of treating it as empty', () => withDirectory(async directory => {
  const store = createResourceInventoryStore({ directory });
  await store.persistInventory(accepted, expecting(empty));
  const path = join(directory, 'resource-inventory.sqlite');
  const database = new Database(path);
  database.prepare('UPDATE resource_inventory SET inventory = ?').run(JSON.stringify(empty));
  database.close();
  await assert.rejects(store.getCurrentInventory(), /fingerprint/i);
  await writeFile(path, 'this is not a database, only damaged bytes'.repeat(40));
  await assert.rejects(store.getCurrentInventory(), /not a database/i);
}));

test('runs locked operations one at a time and releases the lock after an error', () => withDirectory(async directory => {
  const first = createResourceInventoryStore({ directory });
  const second = createResourceInventoryStore({ directory, lockTimeoutMs: 0 });
  await assert.rejects(first.withResourceStoreLock(async () => {
    await assert.rejects(second.withResourceStoreLock(async () => assert.fail('lock was not exclusive')), /using the resource store/i);
    throw new Error('operation failed');
  }), /operation failed/);
  assert.equal(await second.withResourceStoreLock(async () => 'released'), 'released');
}));

test('loses no updates when several processes share the store', { timeout: 60_000 }, () => withDirectory(async directory => {
  const exits = Array.from({ length: 4 }, () => once(
    spawn(process.execPath, [worker, 'increment', directory, '8'], { stdio: ['ignore', 'ignore', 'inherit'] }), 'exit'));
  for (const [code] of await Promise.all(exits)) assert.equal(code, 0);
  assert.equal((await createResourceInventoryStore({ directory }).getCurrentInventory()).manifestSequence, 32);
}));

test('releases the lock when the process holding it is killed', { timeout: 60_000 }, () => withDirectory(async directory => {
  const holder = spawn(process.execPath, [worker, 'hold', directory], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(holder, 'exit');
  try {
    await once(holder.stdout, 'data');
    await assert.rejects(createResourceInventoryStore({ directory, lockTimeoutMs: 50 })
      .withResourceStoreLock(async () => assert.fail('lock was not held')), /using the resource store/i);
  } finally {
    holder.kill('SIGKILL');
    await exited;
  }
  assert.equal(await createResourceInventoryStore({ directory }).withResourceStoreLock(async () => 'free'), 'free');
}));

test('rejects invalid options and linked storage', () => withDirectory(async directory => {
  assert.throws(() => createResourceInventoryStore(), /directory is required/i);
  assert.throws(() => createResourceInventoryStore({ directory, lockTimeoutMs: -1 }), /non-negative/i);
  await assert.rejects(createResourceInventoryStore({ directory: join(directory, 'missing') }).getCurrentInventory(), { code: 'ENOENT' });
  await mkdir(join(directory, 'real'));
  await symlink(join(directory, 'real'), join(directory, 'linked'), 'junction');
  await assert.rejects(createResourceInventoryStore({ directory: join(directory, 'linked') }).getCurrentInventory(), /not a link/i);
}));

test('supports install, sharing, uninstall, recovery and reinstall across two products', () => withDirectory(async root => {
  const directory = join(root, 'inventory');
  await mkdir(directory);
  const origin = 'https://resources.brightdesk.example';
  const bytes = Buffer.from('font pack');
  const resource = {
    id: 'font-pack', version: '1.0.0', url: `${origin}/font-pack.bin`, path: 'fonts/font-pack.bin',
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  // Each call opens its own store, as separate applications would.
  const adapters = () => ({ root, ...createResourceInventoryStore({ directory }) });
  const current = () => createResourceInventoryStore({ directory }).getCurrentInventory();
  const install = async consumerId => installResource(resource, {
    ...adapters(), consumerId, inventory: await current(), allowedOrigins: [origin], maxResourceBytes: 1024,
    verifiedManifest: makeVerifiedManifest([resource]), fetchImpl: async () => new Response(bytes),
  });
  const uninstall = async consumerId => uninstallResources(planResourceUninstall(consumerId, await current()), {
    ...adapters(), authorizeResourceRemoval: async () => true,
  });

  const { path } = await install('brightdesk-pages');
  await install('brightdesk-sheets');
  assert.deepEqual((await current()).resources[0].consumers, ['brightdesk-pages', 'brightdesk-sheets']);

  assert.deepEqual((await uninstall('brightdesk-pages')).removed, []);
  assert.deepEqual(await readFile(join(root, path)), bytes);

  const shared = await current();
  await createResourceInventoryStore({ directory }).persistInventory(
    { ...shared, resources: shared.resources.map(item => ({ ...item, ownerApprovedRemoval: true })) }, expecting(shared));
  assert.deepEqual((await uninstall('brightdesk-sheets')).removed, ['font-pack']);
  assert.deepEqual((await current()).resources, []);

  await recoverResourceStore(adapters());
  assert.equal((await install('brightdesk-pages')).path, path);
  assert.deepEqual(await readFile(join(root, path)), bytes);
}));


test('refuses a SQLite inventory database that fails its CHECK constraints', () => withDirectory(async directory => {
  const store = createResourceInventoryStore({ directory });
  await store.persistInventory(accepted, expecting(empty));

  const database = new Database(join(directory, 'resource-inventory.sqlite'));
  database.exec('PRAGMA ignore_check_constraints = ON');
  database.prepare('INSERT INTO resource_inventory (id, fingerprint, inventory) VALUES (2, ?, ?)')
    .run('f'.repeat(64), JSON.stringify(accepted));
  database.close();

  await assert.rejects(store.getCurrentInventory(), /SQLite integrity check failed/i);
}));


test('checks lock-database integrity only after obtaining the exclusive store lock', () => withDirectory(async directory => {
  const store = createResourceInventoryStore({ directory });
  const path = join(directory, 'resource-store-lock.sqlite');
  const database = new Database(path);
  database.exec('PRAGMA ignore_check_constraints = ON');
  database.exec('CREATE TABLE lock_integrity_probe (id INTEGER CHECK (id = 1))');
  database.prepare('INSERT INTO lock_integrity_probe (id) VALUES (?)').run(2);
  database.close();

  await assert.rejects(
    store.withResourceStoreLock(async () => 'must not run'),
    /SQLite integrity check failed/i
  );
}));
