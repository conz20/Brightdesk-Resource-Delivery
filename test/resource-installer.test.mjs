import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installResource, updateResources } from '../src/resource-installer.mjs';
import { planResourceUninstall, uninstallResources } from '../src/resource-uninstaller.mjs';
import { planResourceUpdate } from '../src/resource-update-plan.mjs';
import { fingerprintResourceInventory } from '../src/resource-inventory-fingerprint.mjs';
import { makeVerifiedManifest } from './helpers/verified-manifest.mjs';

const origin = 'https://resources.brightdesk.example';
const hashSegment = value => createHash('sha256').update(value, 'utf8').digest('hex');
const bytesFor = (text) => Buffer.from(text);
const descriptor = (id, content, overrides = {}) => {
  const bytes = bytesFor(content);
  return {
    id,
    version: '1.0.0',
    url: `${origin}/${id}.bin`,
    path: `packs/${id}.bin`,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...overrides,
  };
};
const manifest = (resources, sequence = 1, options = {}) => makeVerifiedManifest(resources, { sequence, ...options });
const emptyInventory = () => ({ schemaVersion: 1, manifestSequence: 0, manifestSha256: null, resources: [] });
const stateFromInventory = inventory => ({
  sequence: inventory.manifestSequence,
  manifestSha256: inventory.manifestSha256,
  inventorySha256: fingerprintResourceInventory(inventory),
  resources: inventory.resources.map(item => ({
    id: item.id,
    version: item.version,
    path: item.logicalPath,
    size: item.size,
    sha256: item.sha256,
  })),
});
const options = (root, inventory, persistInventory, fetchImpl) => {
  let currentInventory = inventory;
  return {
    root,
    consumerId: 'brightdesk-pages',
    inventory,
    getCurrentInventory: async () => currentInventory,
    withResourceStoreLock: async operation => operation(),
    persistInventory: async (nextInventory, expectedState) => {
      await persistInventory(nextInventory, expectedState);
      currentInventory = nextInventory;
    },
    allowedOrigins: [origin],
    maxResourceBytes: 1024,
    fetchImpl,
  };
};
const responseFor = (content) => new Response(Buffer.from(content), { status: 200 });

test('installs a verified resource immutably and ignores consumer-supplied removal approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('dictionary-en-AU', 'approved dictionary');
  let persisted;
  try {
    const result = await installResource(resource, {
      ...options(root, emptyInventory(), async value => { persisted = value; }, async () => responseFor('approved dictionary')),
      verifiedManifest: manifest([resource]),
      ownerApprovedRemoval: true,
    });
    assert.equal(result.id, resource.id);
    assert.ok(result.path.startsWith('.brightdesk-resource-store/versions/'));
    assert.deepEqual(await readFile(join(root, result.path)), Buffer.from('approved dictionary'));
    assert.equal(persisted.resources.length, 1);
    assert.equal(persisted.manifestSequence, 0);
    assert.deepEqual(persisted.resources[0].consumers, ['brightdesk-pages']);
    assert.equal(persisted.resources[0].ownerApprovedRemoval, false);
    assert.equal(persisted.resources[0].logicalPath, resource.path);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a descriptor that is not present in the caller-verified manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('not-signed', 'content');
  let persisted = false;
  try {
    await assert.rejects(installResource(resource, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => responseFor('content')),
      verifiedManifest: manifest([]),
    }), /verified manifest/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not activate a resource when the downloaded bytes fail verification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('dictionary-en-AU', 'expected content');
  let persisted = false;
  try {
    await assert.rejects(installResource(resource, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => responseFor('wrong content')),
      verifiedManifest: manifest([resource]),
    }), /size|SHA-256/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('applies a multi-resource update with one inventory activation after every resource is staged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const inventory = emptyInventory();
  const resources = [descriptor('language-en-AU', 'language bytes'), descriptor('font-ui', 'font bytes')];
  let persisted;
  let expectedState;
  try {
    const verified = manifest(resources, 1);
    const plan = planResourceUpdate(
      stateFromInventory(inventory),
      verified,
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    const result = await updateResources(plan, {
      ...options(root, inventory, async (value, expected) => { persisted = value; expectedState = expected; }, async url => {
        const id = new URL(url).pathname.split('/').pop().replace('.bin', '');
        return responseFor(id === 'language-en-AU' ? 'language bytes' : 'font bytes');
      }),
    });
    assert.equal(persisted.manifestSequence, 1);
    assert.equal(expectedState.expectedInventorySha256, fingerprintResourceInventory(inventory));
    assert.equal(persisted.manifestSha256, verified.manifestSha256);
    assert.deepEqual(persisted.resources.map(item => item.id), ['font-ui', 'language-en-AU']);
    assert.equal(result.installed.length, 2);
    for (const item of persisted.resources) await readFile(join(root, item.path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not update the active inventory when any resource in a batch fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resources = [descriptor('first', 'first bytes'), descriptor('second', 'second bytes')];
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(emptyInventory()),
      manifest(resources, 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async url => {
        if (new URL(url).pathname.includes('second')) return responseFor('tampered');
        return responseFor('first bytes');
      }),
    }), /size|SHA-256/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires explicit approval before replacing a resource still claimed by another product', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const old = descriptor('shared-resource', 'old bytes');
  const currentInventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: 'd'.repeat(64),
    resources: [{
      id: old.id,
      version: old.version,
      path: `.brightdesk-resource-store/versions/${hashSegment('shared-resource')}/${hashSegment('1.0.0')}/packs/shared-resource.bin`,
      logicalPath: old.path,
      size: old.size,
      sha256: old.sha256,
      consumers: ['brightdesk-pages', 'brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const next = descriptor('shared-resource', 'new bytes', { version: '2.0.0' });
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(currentInventory),
      manifest([next], 2),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, currentInventory, async () => { persisted = true; }, async () => responseFor('new bytes')),
    }), /authorizeSharedUpdate/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects an update plan object that was copied or reconstructed by the caller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resources = [descriptor('first', 'first bytes')];
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(emptyInventory()),
      manifest(resources, 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources({ ...plan }, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => responseFor('first bytes')),
    }), /planResourceUpdate/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('installs only the explicitly selected resource from a larger verified manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const selected = descriptor('selected', 'selected bytes');
  const other = descriptor('other', 'other bytes');
  let persisted;
  try {
    const verified = manifest([selected, other], 1);
    const result = await installResource(selected, {
      ...options(root, emptyInventory(), async value => { persisted = value; }, async url =>
        responseFor(new URL(url).pathname.includes('/selected.bin') ? 'selected bytes' : 'other bytes')),
      verifiedManifest: verified,
    });
    assert.equal(result.id, 'selected');
    assert.deepEqual(persisted.resources.map(item => item.id), ['selected']);
    await readFile(join(root, result.path));
    const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
    await assert.rejects(readFile(join(root, '.brightdesk-resource-store', 'versions', hash('other'), hash('1.0.0'), 'packs', 'other.bin')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rechecks signed-manifest expiry after downloads and before inventory activation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('expires-during-transfer', 'payload');
  let clock = Date.now();
  let persisted = false;
  const issuedAt = new Date(clock - 1000).toISOString();
  const expiresAt = new Date(clock + 5000).toISOString();
  t.mock.method(Date, 'now', () => clock);
  try {
    const verified = manifest([resource], 1, {
      issuedAt,
      expiresAt,
      now: clock,
    });
    const plan = planResourceUpdate(
      stateFromInventory(emptyInventory()),
      verified,
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => {
        clock = Date.parse(expiresAt) + 1;
        return responseFor('payload');
      }),
    }), /expired|planResourceUpdate/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects duplicate resource IDs in a selected install batch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('selected', 'selected bytes');
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(emptyInventory()),
      manifest([resource], 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => responseFor('selected bytes')),
      resourceIds: ['selected', 'SELECTED'],
    }), /duplicates/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires the immutable version path hashes and logical path to match inventory identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('hash-check', 'hash check bytes');
  let persisted = false;
  try {
    const invalidInventory = {
      schemaVersion: 1,
      manifestSequence: 1,
      manifestSha256: 'f'.repeat(64),
      resources: [{
        id: resource.id,
        version: resource.version,
        path: `.brightdesk-resource-store/versions/${'a'.repeat(64)}/${'b'.repeat(64)}/packs/hash-check.bin`,
        logicalPath: resource.path,
        size: resource.size,
        sha256: resource.sha256,
        consumers: ['brightdesk-pages'],
        ownerApprovedRemoval: false,
      }],
    };
    const verified = manifest([resource], 2);
    await assert.rejects(installResource(resource, {
      ...options(root, invalidInventory, async () => { persisted = true; }, async () => responseFor('hash check bytes')),
      verifiedManifest: verified,
    }), /hash|identity/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not claim an unchanged resource whose installed payload is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('missing-active-resource', 'expected bytes');
  const verified = manifest([resource], 1);
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: verified.manifestSha256,
    resources: [{
      id: resource.id,
      version: resource.version,
      path: `.brightdesk-resource-store/versions/${hashSegment(resource.id)}/${hashSegment(resource.version)}/${resource.path}`,
      logicalPath: resource.path,
      size: resource.size,
      sha256: resource.sha256,
      consumers: ['brightdesk-pages'],
      ownerApprovedRemoval: false,
    }],
  };
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(inventory),
      verified,
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    assert.deepEqual(plan.unchanged.map(item => item.id), [resource.id]);
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => responseFor('expected bytes')),
    }), /does not exist|not found|missing/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not claim an unchanged resource whose stored bytes fail integrity verification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('corrupt-active-resource', 'expected bytes');
  const verified = manifest([resource], 1);
  const managedPath = `.brightdesk-resource-store/versions/${hashSegment(resource.id)}/${hashSegment(resource.version)}/${resource.path}`;
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: verified.manifestSha256,
    resources: [{
      id: resource.id,
      version: resource.version,
      path: managedPath,
      logicalPath: resource.path,
      size: resource.size,
      sha256: resource.sha256,
      consumers: ['brightdesk-pages'],
      ownerApprovedRemoval: false,
    }],
  };
  let persisted = false;
  try {
    await mkdir(join(root, managedPath, '..'), { recursive: true });
    await writeFile(join(root, managedPath), Buffer.from('tampered bytes'));
    const plan = planResourceUpdate(
      stateFromInventory(inventory),
      verified,
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => responseFor('expected bytes')),
    }), /SHA-256|does not match/i);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('uses normalized resource IDs for immutable version directory identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const lower = descriptor('dictionary-en-au', 'shared bytes');
  const upper = descriptor('Dictionary-en-AU', 'shared bytes');
  let persisted;
  try {
    const verified = manifest([upper], 1);
    const result = await installResource(upper, {
      ...options(root, emptyInventory(), async value => { persisted = value; }, async () => responseFor('shared bytes')),
      verifiedManifest: verified,
    });
    assert.equal(result.id, upper.id);
    assert.equal(persisted.resources[0].path.split('/')[2], hashSegment(lower.id));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('matches composed and decomposed Unicode resource IDs consistently with the planner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const composed = descriptor('caf\u00e9-pack', 'unicode resource bytes');
  const decomposedId = 'cafe\u0301-pack';
  const verified = manifest([composed], 1);
  const storedPath = `.brightdesk-resource-store/versions/${hashSegment(composed.id.normalize('NFC').toLowerCase())}/${hashSegment(composed.version.normalize('NFC'))}/${composed.path}`;
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: verified.manifestSha256,
    resources: [{
      id: decomposedId,
      version: composed.version,
      path: storedPath,
      logicalPath: composed.path,
      size: composed.size,
      sha256: composed.sha256,
      consumers: ['brightdesk-pages'],
      ownerApprovedRemoval: false,
    }],
  };
  let persisted;
  try {
    await mkdir(join(root, storedPath, '..'), { recursive: true });
    await writeFile(join(root, storedPath), Buffer.from('unicode resource bytes'));
    const plan = planResourceUpdate(
      stateFromInventory(inventory),
      verified,
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    assert.deepEqual(plan.unchanged.map(item => item.id), [composed.id]);
    const result = await updateResources(plan, {
      ...options(root, inventory, async value => { persisted = value; }, async () => responseFor('unused')),
    });
    assert.deepEqual(result.unchanged, [composed.id]);
    assert.equal(persisted.resources.length, 1);
    assert.equal(persisted.resources[0].id, decomposedId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a stale full-inventory snapshot before starting any downloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const plannedInventory = emptyInventory();
  const currentInventory = {
    ...emptyInventory(),
    resources: [{
      id: 'other-product-resource',
      version: '1.0.0',
      path: `.brightdesk-resource-store/versions/${hashSegment('other-product-resource')}/${hashSegment('1.0.0')}/packs/other.bin`,
      logicalPath: 'packs/other.bin',
      size: 4,
      sha256: 'a'.repeat(64),
      consumers: ['brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const resource = descriptor('new-resource', 'new bytes');
  let fetched = false;
  let persisted = false;
  try {
    const plan = planResourceUpdate(
      stateFromInventory(plannedInventory),
      manifest([resource], 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, plannedInventory, async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('new bytes');
      }),
      getCurrentInventory: async () => currentInventory,
    }), /stale|full inventory/i);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires a cross-product lock and a fresh inventory reader for updates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const inventory = emptyInventory();
  const resource = descriptor('lock-check', 'bytes');
  try {
    const plan = planResourceUpdate(
      stateFromInventory(inventory),
      manifest([resource], 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => {}, async () => responseFor('bytes')),
      withResourceStoreLock: undefined,
    }), /withResourceStoreLock/i);
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => {}, async () => responseFor('bytes')),
      getCurrentInventory: undefined,
    }), /getCurrentInventory/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('rejects a stale installer inventory before downloading the resource', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const plannedInventory = emptyInventory();
  const latestInventory = {
    ...emptyInventory(),
    resources: [{
      id: 'another-consumer-resource',
      version: '1.0.0',
      path: `.brightdesk-resource-store/versions/${hashSegment('another-consumer-resource')}/${hashSegment('1.0.0')}/packs/other.bin`,
      logicalPath: 'packs/other.bin',
      size: 4,
      sha256: 'a'.repeat(64),
      consumers: ['brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const resource = descriptor('installer-stale-check', 'new bytes');
  let fetched = false;
  let persisted = false;
  try {
    await assert.rejects(installResource(resource, {
      ...options(root, plannedInventory, async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('new bytes');
      }),
      getCurrentInventory: async () => latestInventory,
      verifiedManifest: manifest([resource]),
    }), /stale|inventory/i);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires the shared store lock and fresh inventory reader for single-resource installs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('installer-lock-check', 'payload');
  let fetched = false;
  try {
    await assert.rejects(installResource(resource, {
      ...options(root, emptyInventory(), async () => {}, async () => {
        fetched = true;
        return responseFor('payload');
      }),
      withResourceStoreLock: undefined,
      verifiedManifest: manifest([resource]),
    }), /withResourceStoreLock/i);
    await assert.rejects(installResource(resource, {
      ...options(root, emptyInventory(), async () => {}, async () => {
        fetched = true;
        return responseFor('payload');
      }),
      getCurrentInventory: undefined,
      verifiedManifest: manifest([resource]),
    }), /getCurrentInventory/i);
    assert.equal(fetched, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('reuses an existing verified installation without downloading it again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('installer-idempotent', 'existing approved bytes');
  const verified = manifest([resource]);
  let inventory;
  let fetchCount = 0;
  try {
    const first = await installResource(resource, {
      ...options(root, emptyInventory(), async value => { inventory = value; }, async () => {
        fetchCount += 1;
        return responseFor('existing approved bytes');
      }),
      verifiedManifest: verified,
    });
    assert.equal(first.status, 'installed');
    assert.equal(fetchCount, 1);

    const second = await installResource(resource, {
      ...options(root, inventory, async value => { inventory = value; }, async () => {
        fetchCount += 1;
        return responseFor('existing approved bytes');
      }),
      verifiedManifest: verified,
    });
    assert.equal(second.status, 'already-installed');
    assert.equal(second.path, first.path);
    assert.equal(fetchCount, 1);
    assert.deepEqual(inventory.resources[0].consumers, ['brightdesk-pages']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a caller-reconstructed signed manifest before touching the resource store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const resource = descriptor('forged-installer-manifest', 'payload');
  let fetched = false;
  let persisted = false;
  try {
    await assert.rejects(installResource(resource, {
      ...options(root, emptyInventory(), async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('payload');
      }),
      verifiedManifest: {
        manifest: {
          schemaVersion: 1,
          sequence: 1,
          resources: [resource],
        },
      },
    }), /verified|signature|manifest/i);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('rejects the legacy shared-update boolean instead of treating it as owner approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const old = descriptor('shared-boolean-check', 'old bytes');
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: 'd'.repeat(64),
    resources: [{
      id: old.id,
      version: old.version,
      path: `.brightdesk-resource-store/versions/${hashSegment(old.id)}/${hashSegment(old.version)}/${old.path}`,
      logicalPath: old.path,
      size: old.size,
      sha256: old.sha256,
      consumers: ['brightdesk-pages', 'brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const next = descriptor(old.id, 'new bytes', { version: '2.0.0' });
  let fetched = false;
  let persisted = false;
  try {
    const plan = planResourceUpdate(stateFromInventory(inventory), manifest([next], 2), {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('new bytes');
      }),
      allowSharedUpdate: true,
    }), /allowSharedUpdate.*not supported|authorizeSharedUpdate/i);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('checks all shared-update approvals before downloading any resource in the batch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const oldShared = descriptor('z-shared-preflight', 'old bytes');
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: 'd'.repeat(64),
    resources: [{
      id: oldShared.id,
      version: oldShared.version,
      path: `.brightdesk-resource-store/versions/${hashSegment(oldShared.id)}/${hashSegment(oldShared.version)}/${oldShared.path}`,
      logicalPath: oldShared.path,
      size: oldShared.size,
      sha256: oldShared.sha256,
      consumers: ['brightdesk-pages', 'brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const newResource = descriptor('a-new-preflight', 'new bytes');
  const updatedShared = descriptor(oldShared.id, 'updated bytes', { version: '2.0.0' });
  let fetchCount = 0;
  let persisted = false;
  try {
    const plan = planResourceUpdate(stateFromInventory(inventory), manifest([newResource, updatedShared], 2), {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => {
        fetchCount += 1;
        return responseFor('new bytes');
      }),
      authorizeSharedUpdate: async () => false,
    }), /owner.*approve|not approved/i);
    assert.equal(fetchCount, 0);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires the resource owner to approve the exact shared update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const old = descriptor('shared-owner-denied', 'old bytes');
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: 'd'.repeat(64),
    resources: [{
      id: old.id,
      version: old.version,
      path: `.brightdesk-resource-store/versions/${hashSegment(old.id)}/${hashSegment(old.version)}/${old.path}`,
      logicalPath: old.path,
      size: old.size,
      sha256: old.sha256,
      consumers: ['brightdesk-pages', 'brightdesk-sheets'],
      ownerApprovedRemoval: false,
    }],
  };
  const next = descriptor(old.id, 'new bytes', { version: '2.0.0' });
  let request;
  let fetched = false;
  let persisted = false;
  try {
    const plan = planResourceUpdate(stateFromInventory(inventory), manifest([next], 2), {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('new bytes');
      }),
      authorizeSharedUpdate: async approval => {
        request = approval;
        return false;
      },
    }), /owner.*approve|not approved|authorization denied/i);
    assert.equal(request.resource.id, old.id);
    assert.deepEqual(request.affectedConsumers, ['brightdesk-sheets']);
    assert.equal(request.requestingConsumerId, 'brightdesk-pages');
    assert.deepEqual(request.previousRecord.consumers, ['brightdesk-pages', 'brightdesk-sheets']);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('updates a shared resource only after resource-owner approval and resets old-version removal approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const old = descriptor('shared-owner-approved', 'old bytes');
  const inventory = {
    schemaVersion: 1,
    manifestSequence: 1,
    manifestSha256: 'd'.repeat(64),
    resources: [{
      id: old.id,
      version: old.version,
      path: `.brightdesk-resource-store/versions/${hashSegment(old.id)}/${hashSegment(old.version)}/${old.path}`,
      logicalPath: old.path,
      size: old.size,
      sha256: old.sha256,
      consumers: ['brightdesk-pages', 'brightdesk-sheets'],
      ownerApprovedRemoval: true,
    }],
  };
  const next = descriptor(old.id, 'new bytes', { version: '2.0.0' });
  let persisted;
  let approvalCount = 0;
  try {
    const plan = planResourceUpdate(stateFromInventory(inventory), manifest([next], 2), {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    const result = await updateResources(plan, {
      ...options(root, inventory, async value => { persisted = value; }, async () => responseFor('new bytes')),
      authorizeSharedUpdate: async approval => {
        approvalCount += 1;
        assert.equal(approval.resource.version, '2.0.0');
        assert.equal(approval.previousRecord.version, '1.0.0');
        return true;
      },
    });
    assert.equal(approvalCount, 1);
    assert.equal(result.installed.length, 1);
    assert.deepEqual(persisted.resources[0].consumers, ['brightdesk-pages', 'brightdesk-sheets']);
    assert.equal(persisted.resources[0].version, '2.0.0');
    assert.equal(persisted.resources[0].ownerApprovedRemoval, false);
    await readFile(join(root, persisted.resources[0].path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not mark a full manifest accepted when an update processes only a selected subset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const inventory = emptyInventory();
  const selected = descriptor('partial-selected', 'selected bytes');
  const omitted = descriptor('partial-omitted', 'omitted bytes');
  let fetched = false;
  let persisted = false;
  try {
    const plan = planResourceUpdate(stateFromInventory(inventory), manifest([selected, omitted], 1), {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    await assert.rejects(updateResources(plan, {
      ...options(root, inventory, async () => { persisted = true; }, async () => {
        fetched = true;
        return responseFor('selected bytes');
      }),
      resourceIds: [selected.id],
    }), /partial.*manifest|advanceManifestState.*false/i);
    assert.equal(fetched, false);
    assert.equal(persisted, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('supports a deliberate partial update without advancing the sequence and finishes it later', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-'));
  const inventory = emptyInventory();
  const selected = descriptor('partial-without-advance', 'selected bytes');
  const omitted = descriptor('still-pending-resource', 'pending bytes');
  const verified = manifest([selected, omitted], 1);
  let persisted;
  try {
    const firstPlan = planResourceUpdate(stateFromInventory(inventory), verified, {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    const firstResult = await updateResources(firstPlan, {
      ...options(root, inventory, async value => { persisted = value; }, async () => responseFor('selected bytes')),
      resourceIds: [selected.id],
      advanceManifestState: false,
    });
    assert.equal(persisted.manifestSequence, 0);
    assert.equal(persisted.resources.length, 1);
    assert.equal(persisted.resources[0].id, selected.id);
    assert.deepEqual(firstResult.installed.map(item => item.id), [selected.id]);

    const remainingPlan = planResourceUpdate(stateFromInventory(persisted), verified, {
      allowedOrigins: [origin],
      maxResourceBytes: 1024,
    });
    const secondResult = await updateResources(remainingPlan, {
      ...options(root, persisted, async value => { persisted = value; }, async () => responseFor('pending bytes')),
    });
    assert.equal(persisted.manifestSequence, 1);
    assert.deepEqual(persisted.resources.map(item => item.id), ['partial-without-advance', 'still-pending-resource']);
    assert.deepEqual(secondResult.installed.map(item => item.id), [omitted.id]);
    assert.deepEqual(secondResult.unchanged, [selected.id]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('does not report an update as successful when the inventory adapter does not commit it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-installer-no-commit-'));
  const current = emptyInventory();
  const resource = descriptor('inventory-no-commit', 'verified payload');
  try {
    const plan = planResourceUpdate(
      stateFromInventory(current),
      manifest([resource], 1),
      { allowedOrigins: [origin], maxResourceBytes: 1024 },
    );
    await assert.rejects(updateResources(plan, {
      ...options(root, current, async () => {}, async () => responseFor('verified payload')),
      getCurrentInventory: async () => current,
      persistInventory: async () => {},
    }), /inventory.*persist|persist.*inventory|read-back/i);
    assert.deepEqual(current, emptyInventory());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const versionRootFor = (root, resource) => join(
  root, '.brightdesk-resource-store', 'versions',
  hashSegment(resource.id.normalize('NFC').toLowerCase()),
  hashSegment(resource.version.normalize('NFC')),
);

for (const path of ['pack.bin', 'packs/nested/pack.bin']) {
  test(`reinstalls the same version after uninstall (${path})`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'brightdesk-reinstall-'));
    const resource = descriptor('reinstalled-pack', 'pack bytes', { path });
    let inventory = emptyInventory();
    const install = () => installResource(resource, {
      ...options(root, inventory, async value => { inventory = value; }, async () => responseFor('pack bytes')),
      verifiedManifest: manifest([resource]),
    });
    try {
      const first = await install();
      // Stands in for the resource owner's separate removal approval.
      inventory = {
        ...inventory,
        resources: inventory.resources.map(item => ({ ...item, ownerApprovedRemoval: true })),
      };
      const removal = await uninstallResources(planResourceUninstall('brightdesk-pages', inventory), {
        ...options(root, inventory, async value => { inventory = value; }),
        authorizeResourceRemoval: async () => true,
      });
      assert.deepEqual(removal.removed, [resource.id]);
      await assert.rejects(readFile(join(root, first.path)), { code: 'ENOENT' });

      const second = await install();
      assert.equal(second.path, first.path);
      assert.deepEqual(await readFile(join(root, second.path)), Buffer.from('pack bytes'));
      assert.deepEqual(inventory.resources.map(item => item.id), [resource.id]);
      assert.equal(inventory.resources[0].ownerApprovedRemoval, false);
      assert.deepEqual(await readdir(join(root, '.brightdesk-resource-store', 'staging')), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('completes an install that was interrupted after its version directories were created', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brightdesk-interrupted-'));
  const resource = descriptor('interrupted-pack', 'pack bytes', { path: 'packs/nested/pack.bin' });
  try {
    await mkdir(join(versionRootFor(root, resource), 'packs', 'nested'), { recursive: true });
    const result = await installResource(resource, {
      ...options(root, emptyInventory(), async () => {}, async () => responseFor('pack bytes')),
      verifiedManifest: manifest([resource]),
    });
    assert.deepEqual(await readFile(join(root, result.path)), Buffer.from('pack bytes'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const kind of ['file', 'link']) {
  test(`refuses to reuse a version directory containing an unexpected ${kind}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'brightdesk-unexpected-'));
    const resource = descriptor('unexpected-pack', 'pack bytes');
    const versionRoot = versionRootFor(root, resource);
    const unexpected = join(versionRoot, 'unexpected');
    let persisted = false;
    try {
      await mkdir(versionRoot, { recursive: true });
      if (kind === 'file') await writeFile(unexpected, 'keep me');
      else await symlink(root, unexpected, 'junction');
      await assert.rejects(installResource(resource, {
        ...options(root, emptyInventory(), async () => { persisted = true; }, async () => responseFor('pack bytes')),
        verifiedManifest: manifest([resource]),
      }), /unexpected content/i);
      assert.equal(persisted, false);
      assert.deepEqual(await readdir(versionRoot), ['unexpected']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
