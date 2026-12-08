import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, realpath, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validateResource } from './resource-manifest.mjs';

const STORE_DIRECTORY = '.brightdesk-resource-store';
const STAGING_DIRECTORY = 'staging';
const STAGING_PREFIX = 'resource-';
const MARKER_FILE = '.brightdesk-stage.json';
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_STAGE_MARKER_BYTES = 4 * 1024;
const RESOURCE_ORIGIN = 'https://resource-delivery.invalid';
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const CONSUMER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function compareStableText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}



function hashSegment(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function referencedVersionDirectories(inventory) {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory) ||
      inventory.schemaVersion !== 1 || !Array.isArray(inventory.resources) ||
      !Number.isSafeInteger(inventory.manifestSequence) || inventory.manifestSequence < 0) {
    throw new TypeError('Resource recovery requires a valid complete schemaVersion 1 inventory');
  }
  const manifestSha256 = inventory.manifestSha256 ?? null;
  if ((inventory.manifestSequence > 0 &&
       (typeof manifestSha256 !== 'string' || !HASH_PATTERN.test(manifestSha256))) ||
      (inventory.manifestSequence === 0 && manifestSha256 !== null &&
       (typeof manifestSha256 !== 'string' || !HASH_PATTERN.test(manifestSha256)))) {
    throw new TypeError('Resource recovery inventory manifest rollback state is invalid');
  }

  const referenced = new Set();
  const ids = new Set();
  const paths = new Set();
  for (const record of inventory.resources) {
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        typeof record.ownerApprovedRemoval !== 'boolean' ||
        !Array.isArray(record.consumers) ||
        record.consumers.some(id => typeof id !== 'string' || !CONSUMER_ID_PATTERN.test(id)) ||
        new Set(record.consumers).size !== record.consumers.length) {
      throw new TypeError('Resource recovery inventory ownership metadata is invalid');
    }
    const validated = validateResource({
      id: record.id,
      version: record.version,
      url: RESOURCE_ORIGIN + '/inventory-record',
      path: record.logicalPath,
      size: record.size,
      sha256: record.sha256,
    }, { allowedOrigins: [RESOURCE_ORIGIN], maxBytes: Number.MAX_SAFE_INTEGER });
    const segments = typeof record.path === 'string' ? record.path.split('/') : [];
    if (segments.length < 5 ||
        segments[0] !== STORE_DIRECTORY ||
        segments[1] !== 'versions' ||
        !HASH_PATTERN.test(segments[2] ?? '') ||
        !HASH_PATTERN.test(segments[3] ?? '') ||
        segments[2] !== hashSegment(validated.id.normalize('NFC').toLowerCase()) ||
        segments[3] !== hashSegment(validated.version.normalize('NFC')) ||
        segments.slice(4).join('/') !== validated.path) {
      throw new TypeError('Resource recovery inventory contains an invalid managed version path');
    }
    const normalizedId = validated.id.normalize('NFC').toLowerCase();
    const normalizedPath = record.path.normalize('NFC').toLowerCase();
    if (ids.has(normalizedId) || paths.has(normalizedPath)) {
      throw new TypeError('Resource recovery inventory contains duplicate resource ownership records');
    }
    ids.add(normalizedId);
    paths.add(normalizedPath);
    referenced.add(segments.slice(0, 4).join('/'));
  }
  return referenced;
}

function emptyRecoveryResult() {
  return {
    removed: [],
    retained: [],
    removedVersionDirectories: [],
    retainedVersionDirectories: [],
  };
}

async function recoverEmptyVersionDirectories(root, referenced, maxAgeMs, now, signal) {
  const removed = [];
  const retained = [];
  const versionsPath = join(root, STORE_DIRECTORY, 'versions');
  let versionsInfo;
  try {
    versionsInfo = await lstat(versionsPath);
  } catch (error) {
    if (error.code === 'ENOENT') return { removed, retained };
    throw error;
  }
  if (versionsInfo.isSymbolicLink() || !versionsInfo.isDirectory()) {
    retained.push({ path: STORE_DIRECTORY + '/versions', reason: 'unsafe-directory' });
    return { removed, retained };
  }

  const idEntries = await readdir(versionsPath, { withFileTypes: true });
  for (const idEntry of idEntries) {
    if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
    const idRelative = STORE_DIRECTORY + '/versions/' + idEntry.name;
    if (!HASH_PATTERN.test(idEntry.name) || !idEntry.isDirectory() || idEntry.isSymbolicLink()) {
      retained.push({ path: idRelative, reason: 'unsafe-entry' });
      continue;
    }
    const idPath = join(versionsPath, idEntry.name);
    const idInfo = await lstat(idPath);
    if (idInfo.isSymbolicLink() || !idInfo.isDirectory()) {
      retained.push({ path: idRelative, reason: 'unsafe-entry' });
      continue;
    }

    const versionEntries = await readdir(idPath, { withFileTypes: true });
    for (const versionEntry of versionEntries) {
      if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
      const versionRelative = idRelative + '/' + versionEntry.name;
      if (!HASH_PATTERN.test(versionEntry.name) ||
          !versionEntry.isDirectory() || versionEntry.isSymbolicLink()) {
        retained.push({ path: versionRelative, reason: 'unsafe-entry' });
        continue;
      }
      if (referenced.has(versionRelative)) {
        retained.push({ path: versionRelative, reason: 'referenced-by-inventory' });
        continue;
      }

      const versionPath = join(idPath, versionEntry.name);
      const before = await lstat(versionPath);
      if (before.isSymbolicLink() || !before.isDirectory()) {
        retained.push({ path: versionRelative, reason: 'unsafe-entry' });
        continue;
      }
      if (now - before.mtimeMs < maxAgeMs) {
        retained.push({ path: versionRelative, reason: 'not-old-enough' });
        continue;
      }
      const contents = await readdir(versionPath);
      if (contents.length !== 0) {
        retained.push({ path: versionRelative, reason: 'not-empty' });
        continue;
      }

      const latest = await lstat(versionPath);
      if (latest.isSymbolicLink() || !latest.isDirectory() ||
          latest.dev !== before.dev || latest.ino !== before.ino ||
          latest.mtimeMs !== before.mtimeMs ||
          (await readdir(versionPath)).length !== 0) {
        retained.push({ path: versionRelative, reason: 'changed-during-inspection' });
        continue;
      }
      if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
      try {
        await rmdir(versionPath);
        removed.push(versionRelative);
      } catch (error) {
        if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') {
          retained.push({ path: versionRelative, reason: 'not-empty' });
          continue;
        }
        throw error;
      }
    }
  }

  removed.sort(compareStableText);
  retained.sort((left, right) => compareStableText(left.path, right.path));
  return { removed, retained };
}

async function readStageMarker(markerPath, observedInfo) {
  if (observedInfo.size > MAX_STAGE_MARKER_BYTES) return null;

  let handle;
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    handle = await open(markerPath, flags);
  } catch (error) {
    if (error.code === 'ELOOP' || error.code === 'ENOENT') return null;
    throw error;
  }

  try {
    const before = await handle.stat();
    if (!before.isFile() ||
        before.dev !== observedInfo.dev ||
        before.ino !== observedInfo.ino ||
        before.size !== observedInfo.size ||
        before.size > MAX_STAGE_MARKER_BYTES) {
      return null;
    }

    // Read at most one byte beyond the limit so recovery never loads
    // unbounded marker metadata into memory.
    const buffer = Buffer.alloc(MAX_STAGE_MARKER_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const result = await handle.read(
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        bytesRead,
      );
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead > MAX_STAGE_MARKER_BYTES) return null;

    const after = await handle.stat();
    if (after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        bytesRead !== after.size ||
        after.size > MAX_STAGE_MARKER_BYTES) {
      return null;
    }

    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

function parseStageMarker(text) {
  let marker;
  try {
    marker = JSON.parse(text);
  } catch {
    return null;
  }
  if (!marker || typeof marker !== 'object' || Array.isArray(marker) ||
      marker.schemaVersion !== 1 ||
      typeof marker.resourceId !== 'string' || marker.resourceId.trim() === '' ||
      typeof marker.version !== 'string' || marker.version.trim() === '' ||
      typeof marker.createdAt !== 'string') {
    return null;
  }
  const timestamp = Date.parse(marker.createdAt);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== marker.createdAt) {
    return null;
  }
  return { timestamp };
}

/**
 * Remove old installer-created staging directories with valid transaction
 * markers. When a complete inventory reader is supplied, also remove old,
 * empty immutable-version directories that are not referenced by that
 * inventory. Version pruning uses non-recursive rmdir and never deletes files.
 * The caller's cross-process resource-store lock must be shared with every
 * install, update, uninstall and recovery operation.
 *
 * Unknown, malformed, recent, referenced, non-empty and symlinked entries
 * are intentionally retained.
 */
export async function recoverResourceStore(options = {}) {
  const {
    root,
    withResourceStoreLock,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    orphanVersionMaxAgeMs = DEFAULT_MAX_AGE_MS,
    getCurrentInventory,
    now = Date.now(),
    signal,
  } = options;

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('An application-owned resource store root is required');
  }
  if (typeof withResourceStoreLock !== 'function') {
    throw new TypeError('A cross-product withResourceStoreLock callback is required');
  }
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) {
    throw new RangeError('Staging recovery age must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(orphanVersionMaxAgeMs) || orphanVersionMaxAgeMs < 0) {
    throw new RangeError('Orphan version recovery age must be a non-negative safe integer');
  }
  if (getCurrentInventory !== undefined && typeof getCurrentInventory !== 'function') {
    throw new TypeError('getCurrentInventory must be a function when empty-version recovery is enabled');
  }
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new RangeError('Recovery clock must be a non-negative safe integer');
  }

  return withResourceStoreLock(async () => {
    if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
    const rootInfo = await lstat(root);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new TypeError('Resource store root must be a real directory, not a symbolic link');
    }
    const canonicalRoot = await realpath(root);
    const storePath = join(canonicalRoot, STORE_DIRECTORY);
    let storeInfo;
    try {
      storeInfo = await lstat(storePath);
    } catch (error) {
      if (error.code === 'ENOENT') return emptyRecoveryResult();
      throw error;
    }
    if (storeInfo.isSymbolicLink() || !storeInfo.isDirectory()) {
      throw new TypeError('Resource store directory must be a real directory');
    }

    // Read and validate the complete ownership inventory before any recovery
    // mutation. Without this reader, staging cleanup remains available but
    // immutable-version pruning is deliberately disabled.
    const referencedVersions = typeof getCurrentInventory === 'function'
      ? referencedVersionDirectories(await getCurrentInventory())
      : null;

    const stagingPath = join(storePath, STAGING_DIRECTORY);
    let stagingInfo;
    try {
      stagingInfo = await lstat(stagingPath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (referencedVersions === null) return emptyRecoveryResult();
        const versionResult = await recoverEmptyVersionDirectories(
          canonicalRoot, referencedVersions, orphanVersionMaxAgeMs, now, signal,
        );
        return {
          ...emptyRecoveryResult(),
          removedVersionDirectories: versionResult.removed,
          retainedVersionDirectories: versionResult.retained,
        };
      }
      throw error;
    }
    if (stagingInfo.isSymbolicLink() || !stagingInfo.isDirectory()) {
      throw new TypeError('Resource staging directory must be a real directory');
    }

    const removed = [];
    const retained = [];
    const entries = await readdir(stagingPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.name.startsWith(STAGING_PREFIX)) continue;
      if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        retained.push({ name: entry.name, reason: 'unsafe-entry' });
        continue;
      }

      const stagePath = join(stagingPath, entry.name);
      const before = await lstat(stagePath);
      if (before.isSymbolicLink() || !before.isDirectory()) {
        retained.push({ name: entry.name, reason: 'unsafe-entry' });
        continue;
      }

      const markerPath = join(stagePath, MARKER_FILE);
      let markerInfo;
      try {
        markerInfo = await lstat(markerPath);
      } catch (error) {
        if (error.code === 'ENOENT') {
          retained.push({ name: entry.name, reason: 'missing-marker' });
          continue;
        }
        throw error;
      }
      if (markerInfo.isSymbolicLink() || !markerInfo.isFile()) {
        retained.push({ name: entry.name, reason: 'invalid-marker' });
        continue;
      }

      const markerText = await readStageMarker(markerPath, markerInfo);
      const marker = markerText === null ? null : parseStageMarker(markerText);
      if (!marker) {
        retained.push({ name: entry.name, reason: 'invalid-marker' });
        continue;
      }
      if (now - marker.timestamp < maxAgeMs) {
        retained.push({ name: entry.name, reason: 'not-old-enough' });
        continue;
      }

      const latest = await lstat(stagePath);
      if (latest.isSymbolicLink() || !latest.isDirectory() ||
          latest.dev !== before.dev || latest.ino !== before.ino) {
        retained.push({ name: entry.name, reason: 'unsafe-entry' });
        continue;
      }
      if (signal?.aborted) throw signal.reason ?? new Error('Resource recovery aborted');
      await rm(stagePath, { recursive: true, force: false });
      removed.push(entry.name);
    }

    removed.sort(compareStableText);
    retained.sort((a, b) => compareStableText(a.name, b.name));
    const versionResult = referencedVersions === null
      ? { removed: [], retained: [] }
      : await recoverEmptyVersionDirectories(
          canonicalRoot, referencedVersions, orphanVersionMaxAgeMs, now, signal,
        );
    return {
      removed,
      retained,
      removedVersionDirectories: versionResult.removed,
      retainedVersionDirectories: versionResult.retained,
    };
  });
}
