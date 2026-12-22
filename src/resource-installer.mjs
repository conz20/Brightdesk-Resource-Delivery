import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, mkdir, mkdtemp, readdir, realpath, link, rmdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadResource } from './resource-downloader.mjs';
import { validateResource } from './resource-manifest.mjs';
import { isResourceUpdatePlan, planResourceUpdate } from './resource-update-plan.mjs';
import { fingerprintResourceInventory } from './resource-inventory-fingerprint.mjs';

const RESOURCE_ORIGIN = 'https://resource-delivery.invalid';
const DEFAULT_MAX_RESOURCE_BYTES = 50 * 1024 * 1024;
const CONSUMER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const STORE_DIRECTORY = '.brightdesk-resource-store';
const MANAGED_STORE_PREFIX = '.brightdesk-resource-store/versions/';

function normalizeResourceId(value) {
  return value.normalize('NFC').toLowerCase();
}

function compareStableText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertConsumerId(value) {
  if (typeof value !== 'string' || !CONSUMER_ID_PATTERN.test(value)) {
    throw new TypeError('Consumer identifier must be a simple stable Brightdesk ID');
  }
  return value;
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function validateInventory(inventory, maxBytes) {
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
    assertObject(record, 'Inventory resource');
    if (typeof record.ownerApprovedRemoval !== 'boolean' ||
        !Array.isArray(record.consumers) ||
        record.consumers.some(id => typeof id !== 'string' || !CONSUMER_ID_PATTERN.test(id)) ||
        new Set(record.consumers).size !== record.consumers.length) {
      throw new TypeError('Inventory resource ownership metadata is invalid');
    }
    const managedSegments = typeof record.path === 'string' ? record.path.split('/') : [];
    if (typeof record.path !== 'string' || !record.path.startsWith(MANAGED_STORE_PREFIX) ||
        !SHA256_PATTERN.test(managedSegments[2] ?? '') ||
        !SHA256_PATTERN.test(managedSegments[3] ?? '') ||
        managedSegments.length < 5) {
      throw new TypeError('Inventory path must be inside the Resource Delivery version store');
    }
    const validated = validateResource({
      id: record.id,
      version: record.version,
      url: `${RESOURCE_ORIGIN}/inventory-record`,
      path: record.path,
      size: record.size,
      sha256: record.sha256,
    }, { allowedOrigins: [RESOURCE_ORIGIN], maxBytes });
    if (typeof record.logicalPath !== 'string' || record.logicalPath.length === 0) {
      throw new TypeError('Inventory resource logicalPath is required');
    }
    validateResource({
      id: validated.id,
      version: validated.version,
      url: `${RESOURCE_ORIGIN}/logical-record`,
      path: record.logicalPath,
      size: validated.size,
      sha256: validated.sha256,
    }, { allowedOrigins: [RESOURCE_ORIGIN], maxBytes });
    if (managedSegments[2] !== resourceIdSegment(validated.id) ||
        managedSegments[3] !== resourceVersionSegment(validated.version) ||
        managedSegments.slice(4).join('/') !== record.logicalPath) {
      throw new TypeError('Inventory path hashes and logical path must match the resource identity');
    }
    const id = validated.id.normalize('NFC').toLowerCase();
    const path = validated.path.normalize('NFC').toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate inventory resource identifier: ${validated.id}`);
    if (paths.has(path)) throw new Error(`Duplicate inventory managed path: ${validated.path}`);
    if (new Set(record.consumers).size !== record.consumers.length) {
      throw new Error(`Duplicate inventory consumer claim for resource: ${validated.id}`);
    }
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

function hashSegment(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function resourceIdSegment(value) {
  return hashSegment(value.normalize('NFC').toLowerCase());
}

function resourceVersionSegment(value) {
  return hashSegment(value.normalize('NFC'));
}

function versionDirectory(resource) {
  return join(
    STORE_DIRECTORY,
    'versions',
    resourceIdSegment(resource.id),
    resourceVersionSegment(resource.version),
  );
}

function portablePath(segments) {
  return segments.join('/');
}

async function ensureDirectories(root, relativeSegments) {
  let current = root;
  for (const segment of relativeSegments) {
    current = join(current, segment);
    await mkdir(current).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('Managed resource store contains an unsafe directory component');
    }
  }
  return current;
}

async function prepareStore(root) {
  const info = await lstat(root);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new TypeError('Managed resource root must be an existing real directory, not a link');
  }
  const canonicalRoot = await realpath(root);
  await ensureDirectories(canonicalRoot, [STORE_DIRECTORY, 'staging']);
  await ensureDirectories(canonicalRoot, [STORE_DIRECTORY, 'versions']);
  return canonicalRoot;
}

async function inspectVersion(root, resource, relativeVersionDirectory, maxBytes) {
  const target = join(root, relativeVersionDirectory, ...resource.path.split('/'));
  let current = join(root, relativeVersionDirectory);
  try {
    const versionInfo = await lstat(current);
    if (versionInfo.isSymbolicLink() || !versionInfo.isDirectory()) {
      throw new Error('Version directory is not a regular managed directory');
    }
    for (const segment of resource.path.split('/').slice(0, -1)) {
      current = join(current, segment);
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error('Versioned resource path contains an unsafe directory');
      }
    }
    const before = await lstat(target);
    if (before.isSymbolicLink() || !before.isFile() || before.size !== resource.size ||
        before.size > maxBytes) {
      throw new Error('Existing immutable resource version does not match its descriptor');
    }
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
          opened.size !== resource.size) {
        throw new Error('Existing resource changed while it was being inspected');
      }
      const bytes = await handle.readFile();
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== resource.sha256.toLowerCase()) {
        throw new Error('Existing immutable resource version has a different SHA-256 digest');
      }
    } finally {
      await handle.close();
    }
    return target;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Report whether a version directory holds nothing but real directories.
 * Uninstall and an install interrupted before publication both leave this
 * payload-free skeleton behind, and it is safe to publish into it again.
 * Any file, link or other entry means the directory must not be reused.
 */
async function isPayloadFreeDirectory(directory) {
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) return false;
  for (const name of await readdir(directory)) {
    if (!await isPayloadFreeDirectory(join(directory, name))) return false;
  }
  return true;
}

async function writeStageMarker(stageRoot, resource) {
  const markerPath = join(stageRoot, '.brightdesk-stage.json');
  const handle = await open(markerPath, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({
      schemaVersion: 1,
      resourceId: resource.id,
      version: resource.version,
      createdAt: new Date().toISOString(),
    }), 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function stageAndPromote(resource, options) {
  const {
    root,
    allowedOrigins,
    maxBytes,
    fetchImpl,
    signal,
    onProgress,
  } = options;
  const relativeVersionDirectory = versionDirectory(resource);
  await ensureDirectories(root, relativeVersionDirectory.split(/[\\\\/]/).slice(0, -1));
  const existing = await inspectVersion(root, resource, relativeVersionDirectory, maxBytes);
  if (existing) return portablePath([...relativeVersionDirectory.split(/[\\/]/), ...resource.path.split('/')]);

  const storeStaging = join(root, STORE_DIRECTORY, 'staging');
  const stageRoot = await mkdtemp(join(storeStaging, 'resource-'));
  let reservedVersionDirectory = false;
  try {
    await writeStageMarker(stageRoot, resource);
    await downloadResource(resource, {
      destination: stageRoot,
      allowedOrigins,
      maxBytes,
      fetchImpl,
      signal,
      onProgress,
    });

    await ensureDirectories(root, [...relativeVersionDirectory.split(/[\\/]/).slice(0, -1)]);
    const versionRoot = join(root, relativeVersionDirectory);
    try {
      await mkdir(versionRoot);
      reservedVersionDirectory = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const raced = await inspectVersion(root, resource, relativeVersionDirectory, maxBytes);
      if (raced) {
        await rm(stageRoot, { recursive: true, force: true });
        return portablePath([...relativeVersionDirectory.split(/[\\/]/), ...resource.path.split('/')]);
      }
      // The shared store lock is held, so a payload-free directory is a leftover
      // from an uninstall or interrupted install, not a live competing install.
      if (!await isPayloadFreeDirectory(versionRoot)) {
        throw new Error('The immutable resource version directory contains unexpected content; refusing to reuse it');
      }
    }

    const finalParentSegments = [
      ...relativeVersionDirectory.split(/[\\/]/),
      ...resource.path.split('/').slice(0, -1),
    ];
    await ensureDirectories(root, finalParentSegments);
    const stagedFile = join(stageRoot, ...resource.path.split('/'));
    const finalFile = join(root, relativeVersionDirectory, ...resource.path.split('/'));
    // The staging and version directories share the managed root/filesystem.
    // link() publishes the verified file under its immutable name without
    // replacing a file that may have appeared there after the version check.
    try {
      await link(stagedFile, finalFile);
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new Error('Immutable resource target already exists; refusing to replace it', { cause: error });
      }
      throw error;
    }
    await rm(stageRoot, { recursive: true, force: true });
    return portablePath([...relativeVersionDirectory.split(/[\\/]/), ...resource.path.split('/')]);
  } catch (error) {
    if (reservedVersionDirectory) {
      // Remove the reserved version directory only when it is still empty.
      // Never recursively delete content that could have appeared after reservation.
      await rmdir(join(root, relativeVersionDirectory)).catch(() => {});
    }
    await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function resourceStateFromInventory(inventory) {
  return {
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
  };
}

function descriptorMatches(left, right) {
  return left.id === right.id &&
    left.version === right.version &&
    left.path === right.path &&
    left.size === right.size &&
    left.sha256.toLowerCase() === right.sha256.toLowerCase() &&
    left.url === right.url;
}

async function persistNextInventory(nextInventory, persistInventory, currentInventory) {
  // The consumer must implement this callback as one durable atomic commit.
  // The expected state is supplied so adapters can reject stale concurrent writes.
  await persistInventory(cloneJson(nextInventory), {
    expectedManifestSequence: currentInventory.manifestSequence,
    expectedManifestSha256: currentInventory.manifestSha256,
    expectedInventorySha256: fingerprintResourceInventory(currentInventory),
  });
}

async function applyResourceBatch(resources, currentInventory, options) {
  const {
    root,
    consumerId,
    allowedOrigins,
    maxResourceBytes,
  } = options;
  const canonicalRoot = await prepareStore(root);
  const byId = new Map(currentInventory.resources.map(item => [normalizeResourceId(item.id), item]));
  const preparedResources = [];

  // Validate every descriptor and obtain every required owner approval before
  // starting network or filesystem staging. A later denial must not leave
  // earlier resources promoted into unreferenced version directories.
  for (const resource of resources) {
    const validated = validateResource(resource, {
      allowedOrigins,
      maxBytes: maxResourceBytes,
    });
    const previous = byId.get(normalizeResourceId(validated.id));
    if (previous && previous.version === validated.version && (
        previous.logicalPath !== validated.path ||
        previous.size !== validated.size ||
        previous.sha256.toLowerCase() !== validated.sha256.toLowerCase())) {
      throw new Error(`Resource ${validated.id} version ${validated.version} is immutable; publish a new version for changed content`);
    }
    const changesExistingPayload = previous && (
      previous.version !== validated.version ||
      previous.logicalPath !== validated.path ||
      previous.size !== validated.size ||
      previous.sha256.toLowerCase() !== validated.sha256.toLowerCase()
    );
    const affectedConsumers = previous?.consumers.filter(id => id !== consumerId) ?? [];
    if (changesExistingPayload && affectedConsumers.length > 0) {
      if (typeof options.authorizeSharedUpdate !== 'function') {
        throw new TypeError('Updating a shared resource requires an authorizeSharedUpdate owner-approval callback');
      }
      const approved = await options.authorizeSharedUpdate({
        resource: cloneJson(validated),
        previousRecord: cloneJson(previous),
        requestingConsumerId: consumerId,
        affectedConsumers: [...affectedConsumers].sort(),
      });
      if (approved !== true) {
        throw new Error(`The resource owner did not approve updating shared resource ${validated.id}`);
      }
    }
    preparedResources.push({ resource: validated, previous });
  }

  const stagedResults = [];
  for (const prepared of preparedResources) {
    const managedPath = await stageAndPromote(prepared.resource, {
      root: canonicalRoot,
      allowedOrigins,
      maxBytes: maxResourceBytes,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    stagedResults.push({ ...prepared, managedPath });
  }

  const nextInventory = cloneJson(currentInventory);
  for (const staged of stagedResults) {
    const { resource, managedPath, previous } = staged;
    const consumers = [...new Set([...(previous?.consumers ?? []), consumerId])].sort();
    const nextRecord = {
      id: resource.id,
      version: resource.version,
      path: managedPath,
      logicalPath: resource.path,
      size: resource.size,
      sha256: resource.sha256.toLowerCase(),
      consumers,
      // Only owner-controlled trusted inventory state can carry this approval.
      ownerApprovedRemoval: previous?.version === resource.version && previous.ownerApprovedRemoval === true,
    };
    const existingIndex = nextInventory.resources.findIndex(item => normalizeResourceId(item.id) === normalizeResourceId(resource.id));
    if (existingIndex >= 0) nextInventory.resources[existingIndex] = nextRecord;
    else nextInventory.resources.push(nextRecord);
  }
  nextInventory.resources.sort((a, b) => compareStableText(a.id, b.id));
  return { canonicalRoot, nextInventory, stagedResults };
}

/**
 * Install one descriptor taken from a caller-verified signed manifest.
 * The payload is stored under an immutable versioned directory. The owning
 * consumer's inventory callback is the activation/ownership commit point.
 */
export async function installResource(resource, options = {}) {
  const {
    verifiedManifest,
    inventory,
    persistInventory,
    root,
    consumerId,
    allowedOrigins,
    maxResourceBytes = DEFAULT_MAX_RESOURCE_BYTES,
  } = options;
  assertConsumerId(consumerId);
  if (typeof persistInventory !== 'function') throw new TypeError('A durable persistInventory callback is required');
  if (typeof root !== 'string' || root.length === 0) throw new TypeError('An application-owned managed resource root is required');
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) throw new TypeError('An explicit approved-origin list is required');
  if (!Number.isSafeInteger(maxResourceBytes) || maxResourceBytes < 1) throw new RangeError('Maximum resource size must be a positive safe integer');
  assertObject(verifiedManifest, 'Caller-verified manifest');
  if (!verifiedManifest.manifest || !Array.isArray(verifiedManifest.manifest.resources)) throw new TypeError('Caller-verified manifest resources are required');
  const validatedInventory = validateInventory(inventory ?? { schemaVersion: 1, resources: [] }, maxResourceBytes);
  const validatedResource = validateResource(resource, { allowedOrigins, maxBytes: maxResourceBytes });
  const signedResource = verifiedManifest.manifest.resources.find(item => item.id === validatedResource.id);
  if (!signedResource || !descriptorMatches(signedResource, validatedResource)) {
    throw new Error('Resource descriptor is not present in the caller-verified manifest');
  }
  const currentState = resourceStateFromInventory(validatedInventory);
  const plan = planResourceUpdate(currentState, verifiedManifest, { allowedOrigins, maxResourceBytes });
  const id = normalizeResourceId(validatedResource.id);
  if (![...plan.install, ...plan.update, ...plan.unchanged].some(item => normalizeResourceId(item.id) === id)) {
    throw new Error('Requested resource is not part of the verified update plan');
  }
  const result = await updateResources(plan, {
    ...options,
    inventory: validatedInventory,
    resourceIds: [validatedResource.id],
    advanceManifestState: false,
    // Resource ownership approval is controlled by the resource owner, not
    // by the consuming product that requests installation.
    ownerApprovedRemoval: false,
  });
  return result.installed.find(item => normalizeResourceId(item.id) === id) ?? {
    id: validatedResource.id,
    path: validatedInventory.resources.find(item => normalizeResourceId(item.id) === id)?.path,
    status: 'already-installed',
  };
}

/**
 * Stage all changed resources first, then atomically persist the complete new
 * inventory as the activation point. A failed staging step leaves the previous
 * inventory active; unreferenced version directories are harmless orphans.
 */
async function updateResourcesLocked(plan, options = {}) {
  if (!isResourceUpdatePlan(plan)) {
    throw new TypeError('A resource update plan must be returned by planResourceUpdate');
  }
  const {
    root,
    consumerId,
    inventory,
    persistInventory,
    allowedOrigins,
    maxResourceBytes = DEFAULT_MAX_RESOURCE_BYTES,
    advanceManifestState = true,
  } = options;
  assertConsumerId(consumerId);
  if (typeof root !== 'string' || root.length === 0) throw new TypeError('An application-owned managed resource root is required');
  if (typeof persistInventory !== 'function') throw new TypeError('A durable atomic persistInventory callback is required');
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) throw new TypeError('An explicit approved-origin list is required');
  if (!Number.isSafeInteger(maxResourceBytes) || maxResourceBytes < 1) throw new RangeError('Maximum resource size must be a positive safe integer');
  const currentInventory = validateInventory(inventory ?? { schemaVersion: 1, resources: [] }, maxResourceBytes);
  if (options.allowSharedUpdate !== undefined) {
    throw new TypeError('allowSharedUpdate is not supported; use the resource-owner authorizeSharedUpdate callback');
  }
  if (typeof advanceManifestState !== 'boolean') {
    throw new TypeError('advanceManifestState must be a boolean');
  }
  if (options.signal?.aborted) throw options.signal.reason ?? new Error('Resource update aborted');
  if (plan.currentSequence !== currentInventory.manifestSequence ||
      (plan.currentManifestSha256 ?? null) !== currentInventory.manifestSha256 ||
      typeof plan.currentInventorySha256 !== 'string' ||
      plan.currentInventorySha256 !== fingerprintResourceInventory(currentInventory)) {
    throw new Error('Resource update plan is stale; reload the full inventory and plan again');
  }
  if (!Array.isArray(plan.install) || !Array.isArray(plan.update) ||
      !Array.isArray(plan.unchanged) || !Array.isArray(plan.verifiedResources)) {
    throw new TypeError('Resource update plan is missing required descriptor lists');
  }
  if (advanceManifestState) {
    if (!Number.isSafeInteger(plan.sequence) || plan.sequence < 1 ||
        typeof plan.manifestSha256 !== 'string' || !SHA256_PATTERN.test(plan.manifestSha256)) {
      throw new TypeError('Update plan must carry a verified manifest sequence and digest');
    }
    if (plan.sequence < currentInventory.manifestSequence) throw new Error('Resource update plan attempts manifest rollback');
    if (plan.sequence === currentInventory.manifestSequence && currentInventory.manifestSequence > 0 &&
        plan.manifestSha256.toLowerCase() !== currentInventory.manifestSha256.toLowerCase()) {
      throw new Error('Resource update plan reuses a manifest sequence with a different digest');
    }
  }

  let plannedInstall = plan.install;
  let plannedUpdate = plan.update;
  let plannedUnchanged = plan.unchanged;
  if (options.resourceIds !== undefined) {
    if (!Array.isArray(options.resourceIds) || options.resourceIds.length === 0 ||
        options.resourceIds.some(id => typeof id !== 'string' || id.length === 0)) {
      throw new TypeError('resourceIds must be a non-empty array of resource identifiers');
    }
    const normalizedSelectedIds = options.resourceIds.map(id => id.normalize('NFC').toLowerCase());
    const selectedIds = new Set(normalizedSelectedIds);
    if (selectedIds.size !== normalizedSelectedIds.length) {
      throw new TypeError('resourceIds must not contain duplicates');
    }
    plannedInstall = plan.install.filter(item => selectedIds.has(item.id.normalize('NFC').toLowerCase()));
    plannedUpdate = plan.update.filter(item => selectedIds.has(item.id.normalize('NFC').toLowerCase()));
    plannedUnchanged = plan.unchanged.filter(item => selectedIds.has(item.id.normalize('NFC').toLowerCase()));
    const selectedCount = plannedInstall.length + plannedUpdate.length + plannedUnchanged.length;
    if (selectedCount !== selectedIds.size) {
      throw new Error('resourceIds contains an identifier that is not in the verified update plan');
    }
    const completePlanCount = plan.install.length + plan.update.length + plan.unchanged.length;
    if (advanceManifestState && selectedCount !== completePlanCount) {
      throw new Error('A partial resource update cannot advance the accepted manifest sequence; set advanceManifestState to false');
    }
  }

  const verifiedById = new Map(plan.verifiedResources.map(item => [normalizeResourceId(item.id), item]));
  const changed = [...plannedInstall, ...plannedUpdate];
  const changedIds = new Set();
  for (const descriptor of changed) {
    const signed = verifiedById.get(normalizeResourceId(descriptor.id));
    if (!signed || !descriptorMatches(signed, descriptor)) {
      throw new Error(`Changed resource ${descriptor.id} is not in the verified manifest plan`);
    }
    if (changedIds.has(normalizeResourceId(descriptor.id))) throw new Error(`Duplicate changed resource: ${descriptor.id}`);
    changedIds.add(normalizeResourceId(descriptor.id));
  }

  const existingById = new Map(currentInventory.resources.map(item => [normalizeResourceId(item.id), item]));
  for (const descriptor of plannedUnchanged) {
    const existing = existingById.get(normalizeResourceId(descriptor.id));
    if (!existing || existing.version !== descriptor.version ||
        existing.logicalPath !== descriptor.path || existing.size !== descriptor.size ||
        existing.sha256.toLowerCase() !== descriptor.sha256.toLowerCase()) {
      throw new Error(`Unchanged resource ${descriptor.id} is missing or differs from the active inventory`);
    }
  }

  const { canonicalRoot, nextInventory, stagedResults } = await applyResourceBatch(changed, currentInventory, {
    ...options,
    root,
    consumerId,
    allowedOrigins,
    maxResourceBytes,
  });
  for (const descriptor of plannedUnchanged) {
    const stored = nextInventory.resources.find(item => normalizeResourceId(item.id) === normalizeResourceId(descriptor.id));
    if (!stored.consumers.includes(consumerId)) stored.consumers.push(consumerId);
    stored.consumers.sort();
    const verifiedPath = await inspectVersion(
      canonicalRoot,
      descriptor,
      versionDirectory(descriptor),
      maxResourceBytes,
    );
    if (!verifiedPath) {
      throw new Error(`Unchanged managed resource file does not exist: ${descriptor.id}`);
    }
  }
  if (advanceManifestState) {
    nextInventory.manifestSequence = plan.sequence;
    nextInventory.manifestSha256 = plan.manifestSha256.toLowerCase();
  }
  if (options.signal?.aborted) throw options.signal.reason ?? new Error('Resource update aborted');
  if (!isResourceUpdatePlan(plan)) {
    throw new Error('Signed resource manifest expired before the inventory activation point');
  }
  const finalInventory = validateInventory(nextInventory, maxResourceBytes);
  await persistNextInventory(finalInventory, persistInventory, currentInventory);

  // A callback returning without committing must not be reported as success.
  // The caller already holds the shared store lock across this read-back.
  const persistedInventory = validateInventory(await options.getCurrentInventory(), maxResourceBytes);
  if (fingerprintResourceInventory(persistedInventory) !== fingerprintResourceInventory(finalInventory)) {
    throw new Error('Resource inventory persistence did not commit the expected state; read-back does not match');
  }

  return {
    installed: stagedResults.map(item => ({
      id: item.resource.id,
      version: item.resource.version,
      path: item.managedPath,
      logicalPath: item.resource.path,
      status: item.previous ? 'updated' : 'installed',
    })),
    unchanged: plannedUnchanged.map(item => item.id),
    removalCandidates: (plan.removalCandidates ?? []).map(item => item.id),
    inventory: finalInventory,
  };
}


/**
 * Serialize all resource-store mutation with a cross-process lock. The active
 * inventory is re-read after acquiring the lock, and the plan must match that
 * exact inventory snapshot before any download or filesystem mutation begins.
 */
export async function updateResources(plan, options = {}) {
  if (typeof options.withResourceStoreLock !== 'function') {
    throw new TypeError('A cross-product withResourceStoreLock callback is required for resource updates');
  }
  if (typeof options.getCurrentInventory !== 'function') {
    throw new TypeError('A getCurrentInventory callback is required for resource updates');
  }
  return options.withResourceStoreLock(async () => {
    const currentInventory = await options.getCurrentInventory();
    return updateResourcesLocked(plan, { ...options, inventory: currentInventory });
  });
}
