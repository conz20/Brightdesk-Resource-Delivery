import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveResourcePath, validateResource } from './resource-manifest.mjs';
import { fingerprintResourceInventory } from './resource-inventory-fingerprint.mjs';

const RESOURCE_ORIGIN = 'https://resource-delivery.invalid';
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024;
const MANAGED_STORE_PREFIX = '.brightdesk-resource-store/versions/';

function hashSegment(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function resourceIdSegment(value) {
  return hashSegment(value.normalize('NFC').toLowerCase());
}

function resourceVersionSegment(value) {
  return hashSegment(value.normalize('NFC'));
}
const HASHED_SEGMENT_PATTERN = /^[a-f0-9]{64}$/;
const CONSUMER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const UNINSTALL_PLANS = new WeakSet();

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

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function validateConsumerId(value) {
  if (typeof value !== 'string' || !CONSUMER_ID_PATTERN.test(value)) {
    throw new TypeError('Consumer identifier must be a simple stable Brightdesk ID');
  }
  return value;
}

function validateInventory(inventory, maxFileBytes) {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory) ||
      inventory.schemaVersion !== 1 || !Array.isArray(inventory.resources)) {
    throw new TypeError('Resource inventory must use schemaVersion 1 and contain a resources array');
  }

  const manifestSequence = inventory.manifestSequence ?? 0;
  const manifestSha256 = inventory.manifestSha256 ?? null;
  if (!Number.isSafeInteger(manifestSequence) || manifestSequence < 0) {
    throw new TypeError('Inventory manifestSequence must be a non-negative safe integer');
  }
  if (manifestSequence > 0 &&
      (typeof manifestSha256 !== 'string' || !SHA256_PATTERN.test(manifestSha256))) {
    throw new TypeError('Inventory manifestSha256 is required for an accepted manifest sequence');
  }
  if (manifestSequence === 0 && manifestSha256 !== null &&
      (typeof manifestSha256 !== 'string' || !SHA256_PATTERN.test(manifestSha256))) {
    throw new TypeError('Inventory manifestSha256 must be null or a SHA-256 digest');
  }

  const ids = new Set();
  const paths = new Set();
  const resources = inventory.resources.map(record => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new TypeError('Each managed resource inventory entry must be an object');
    }
    if (typeof record.ownerApprovedRemoval !== 'boolean') {
      throw new TypeError('Each managed resource must declare ownerApprovedRemoval');
    }
    if (!Array.isArray(record.consumers) ||
        record.consumers.some(id => typeof id !== 'string' || !CONSUMER_ID_PATTERN.test(id))) {
      throw new TypeError('Each managed resource must contain valid consumer claims');
    }
    if (new Set(record.consumers).size !== record.consumers.length) {
      throw new Error(`Duplicate consumer claim for resource: ${record.id}`);
    }

    if (typeof record.logicalPath !== 'string' || record.logicalPath.length === 0) {
      throw new TypeError('Managed resource logicalPath is required');
    }
    const managedSegments = typeof record.path === 'string' ? record.path.split('/') : [];
    if (typeof record.path !== 'string' || !record.path.startsWith(MANAGED_STORE_PREFIX) ||
        !HASHED_SEGMENT_PATTERN.test(managedSegments[2] ?? '') ||
        !HASHED_SEGMENT_PATTERN.test(managedSegments[3] ?? '') ||
        managedSegments.length < 5) {
      throw new TypeError('Managed resource path must be inside the Resource Delivery version store');
    }
    const validated = validateResource({
      id: record.id,
      version: record.version,
      url: `${RESOURCE_ORIGIN}/inventory-entry`,
      path: record.path,
      size: record.size,
      sha256: record.sha256,
    }, {
      allowedOrigins: [RESOURCE_ORIGIN],
      maxBytes: maxFileBytes,
    });

    validateResource({
      id: validated.id,
      version: validated.version,
      url: 'https://resource-delivery.invalid/logical-entry',
      path: record.logicalPath,
      size: validated.size,
      sha256: validated.sha256,
    }, { allowedOrigins: ['https://resource-delivery.invalid'], maxBytes: maxFileBytes });
    if (managedSegments[2] !== resourceIdSegment(validated.id) ||
        managedSegments[3] !== resourceVersionSegment(validated.version) ||
        managedSegments.slice(4).join('/') !== record.logicalPath) {
      throw new TypeError('Managed path hashes and logical path must match resource identity');
    }
    const id = validated.id.normalize('NFC').toLowerCase();
    const path = validated.path.normalize('NFC').toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate managed resource identifier: ${validated.id}`);
    if (paths.has(path)) throw new Error(`Duplicate managed resource path: ${validated.path}`);
    ids.add(id);
    paths.add(path);

    return {
      ...cloneJson(record),
      id: validated.id,
      version: validated.version,
      path: validated.path,
      size: validated.size,
      sha256: validated.sha256,
      consumers: [...record.consumers].sort(),
    };
  });

  return { schemaVersion: 1, manifestSequence, manifestSha256, resources };
}

function buildPlan(consumerId, validatedInventory) {
  const deleteResources = [];
  const releaseOnly = [];
  const retainByOwner = [];
  for (const record of validatedInventory.resources) {
    if (!record.consumers.includes(consumerId)) continue;
    if (record.consumers.length > 1) {
      releaseOnly.push(record);
    } else if (record.ownerApprovedRemoval) {
      deleteResources.push(record);
    } else {
      retainByOwner.push(record);
    }
  }
  const sortById = (a, b) => compareStableText(a.id, b.id);
  deleteResources.sort(sortById);
  releaseOnly.sort(sortById);
  retainByOwner.sort(sortById);
  return deepFreeze({
    schemaVersion: 1,
    consumerId,
    inventory: cloneJson(validatedInventory),
    inventorySha256: fingerprintResourceInventory(validatedInventory),
    delete: deleteResources,
    releaseOnly,
    retainByOwner,
  });
}

/**
 * Build a read-only uninstall preview from the trusted, app-owned inventory.
 * Physical deletion is proposed only for the final consumer and only when the
 * resource owner has explicitly approved removal.
 */
export function planResourceUninstall(consumerId, inventory, options = {}) {
  validateConsumerId(consumerId);
  const { maxFileBytes = DEFAULT_MAX_FILE_BYTES } = options;
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) {
    throw new RangeError('Maximum managed file size must be a positive safe integer');
  }
  const plan = buildPlan(consumerId, validateInventory(inventory, maxFileBytes));
  UNINSTALL_PLANS.add(plan);
  return plan;
}

export function isResourceUninstallPlan(value) {
  return Boolean(value && typeof value === 'object' && UNINSTALL_PLANS.has(value));
}

async function inspectManagedFile(root, resource, maxFileBytes) {
  const target = resolveResourcePath(root, resource.path);
  const segments = resource.path.split('/');
  let current = root;

  try {
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment);
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        return { status: 'conflict', reason: 'unsafe-path' };
      }
    }
    const linkInfo = await lstat(target);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
      return { status: 'conflict', reason: 'unsafe-path' };
    }
    if (linkInfo.size !== resource.size || linkInfo.size > maxFileBytes) {
      return { status: 'conflict', reason: 'content-mismatch' };
    }

    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    const handle = await open(target, flags);
    try {
      const openedInfo = await handle.stat();
      if (!openedInfo.isFile() || openedInfo.dev !== linkInfo.dev ||
          openedInfo.ino !== linkInfo.ino || openedInfo.size !== resource.size) {
        return { status: 'conflict', reason: 'file-changed' };
      }
      const bytes = await handle.readFile();
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== resource.sha256.toLowerCase()) {
        return { status: 'conflict', reason: 'content-mismatch' };
      }
      const finalInfo = await lstat(target);
      if (finalInfo.isSymbolicLink() || !finalInfo.isFile() ||
          finalInfo.dev !== openedInfo.dev || finalInfo.ino !== openedInfo.ino ||
          finalInfo.size !== openedInfo.size) {
        return { status: 'conflict', reason: 'file-changed' };
      }
      return { status: 'verified', target };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'absent' };
    if (error.code === 'ELOOP') return { status: 'conflict', reason: 'unsafe-path' };
    return { status: 'conflict', reason: 'filesystem-error' };
  }
}

/**
 * Execute a previously reviewed dry-run plan. Inventory persistence is supplied
 * by the owning application and must be durable and atomic. File deletion is
 * limited to exact digest-matching regular files inside the managed root.
 */
export async function uninstallResources(plan, options = {}) {
  if (!isResourceUninstallPlan(plan)) {
    throw new TypeError('An uninstall plan must be returned by planResourceUninstall');
  }
  const consumerId = validateConsumerId(plan.consumerId);
  const {
    root,
    getCurrentInventory,
    withResourceStoreLock,
    authorizeResourceRemoval,
    persistInventory,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    signal,
  } = options;

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('An application-owned managed resource root is required');
  }
  if (typeof getCurrentInventory !== 'function') {
    throw new TypeError('A getCurrentInventory callback is required to prevent stale uninstall plans');
  }
  if (typeof withResourceStoreLock !== 'function') {
    throw new TypeError('A cross-process withResourceStoreLock callback is required for safe shared-resource uninstall');
  }
  if (typeof persistInventory !== 'function') {
    throw new TypeError('A durable persistInventory callback is required');
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) {
    throw new RangeError('Maximum managed file size must be a positive safe integer');
  }

  const plannedInventory = validateInventory(plan.inventory, maxFileBytes);
  if (fingerprintResourceInventory(plannedInventory) !== plan.inventorySha256) {
    throw new Error('Uninstall plan inventory changed after the dry-run review');
  }
  const reviewedPlan = buildPlan(consumerId, plannedInventory);
  if (reviewedPlan.delete.length > 0 && typeof authorizeResourceRemoval !== 'function') {
    throw new TypeError('An owner-provided authorizeResourceRemoval callback is required before deleting managed resources');
  }

  // A product-wide, cross-process lock must cover the inventory read, physical
  // removal and inventory commit. This prevents another consumer claiming a
  // shared resource after the dry-run but before deletion.
  return withResourceStoreLock(async () => {
    if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
    const currentInventory = validateInventory(await getCurrentInventory(), maxFileBytes);
    const currentFingerprint = fingerprintResourceInventory(currentInventory);
    if (currentFingerprint !== plan.inventorySha256) {
      throw new Error('Uninstall plan is stale; refresh the inventory and review a new plan');
    }

    const rootInfo = await lstat(root);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new TypeError('Managed resource root must be a real directory, not a link');
    }
    const canonicalRoot = await realpath(root);

    // Obtain every resource-owner decision before the first filesystem
    // mutation. A callback failure or cancellation must not leave earlier
    // resources deleted without a corresponding inventory commit.
    const ownerApprovals = new Map();
    for (const resource of reviewedPlan.delete) {
      if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
      const approved = await authorizeResourceRemoval(resource);
      if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
      ownerApprovals.set(resource.id, approved === true);
    }

    const removed = [];
    const alreadyAbsent = [];
    const preserved = [];
    const conflicts = [];
    const nextInventory = cloneJson(currentInventory);

    for (const resource of reviewedPlan.releaseOnly) {
      const stored = nextInventory.resources.find(item => item.id === resource.id);
      stored.consumers = stored.consumers.filter(id => id !== consumerId);
      preserved.push(resource.id);
    }

    for (const resource of reviewedPlan.retainByOwner) {
      const stored = nextInventory.resources.find(item => item.id === resource.id);
      stored.consumers = stored.consumers.filter(id => id !== consumerId);
      preserved.push(resource.id);
    }

    for (const resource of reviewedPlan.delete) {
      if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
      if (ownerApprovals.get(resource.id) !== true) {
        conflicts.push({ id: resource.id, reason: 'owner-approval-not-confirmed' });
        continue;
      }
      const inspection = await inspectManagedFile(canonicalRoot, resource, maxFileBytes);
      if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
      if (inspection.status === 'conflict') {
        conflicts.push({ id: resource.id, reason: inspection.reason });
        continue;
      }
      if (inspection.status === 'absent') {
        alreadyAbsent.push(resource.id);
        nextInventory.resources = nextInventory.resources.filter(item => item.id !== resource.id);
        continue;
      }
      if (signal?.aborted) throw signal.reason ?? new Error('Uninstall aborted');
      try {
        await unlink(inspection.target);
        removed.push(resource.id);
        nextInventory.resources = nextInventory.resources.filter(item => item.id !== resource.id);
      } catch {
        conflicts.push({ id: resource.id, reason: 'deletion-failed' });
      }
    }

    // Persist while still holding the shared lock. The adapter must compare the
    // full inventory fingerprint, not only the manifest sequence/digest.
    await persistInventory(cloneJson(nextInventory), {
      expectedManifestSequence: currentInventory.manifestSequence,
      expectedManifestSha256: currentInventory.manifestSha256,
      expectedInventorySha256: currentFingerprint,
    });

    // Verify the commit while the shared store lock is still held. This catches
    // adapters that return without saving or that expose a different inventory.
    const persistedInventory = validateInventory(await getCurrentInventory(), maxFileBytes);
    const expectedCommittedInventory = validateInventory(nextInventory, maxFileBytes);
    if (fingerprintResourceInventory(persistedInventory) !== fingerprintResourceInventory(expectedCommittedInventory)) {
      throw new Error('Resource inventory persistence did not commit the expected state; read-back does not match');
    }

    return deepFreeze({
      removed: removed.sort(),
      alreadyAbsent: alreadyAbsent.sort(),
      preserved: preserved.sort(),
      conflicts: conflicts.sort((a, b) => compareStableText(a.id, b.id)),
      inventory: nextInventory,
    });
  });
}
