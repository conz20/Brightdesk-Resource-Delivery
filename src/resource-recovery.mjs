import { constants } from 'node:fs';
import { open, lstat, realpath, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const STORE_DIRECTORY = '.brightdesk-resource-store';
const STAGING_DIRECTORY = 'staging';
const STAGING_PREFIX = 'resource-';
const MARKER_FILE = '.brightdesk-stage.json';
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_STAGE_MARKER_BYTES = 4 * 1024;

function compareStableText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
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
 * Remove only old installer-created staging directories that carry a valid
 * transaction marker. The caller's cross-process resource-store lock must be
 * shared with every install, update, uninstall and recovery operation.
 *
 * Unknown, malformed, recent and symlinked entries are intentionally retained.
 */
export async function recoverResourceStore(options = {}) {
  const {
    root,
    withResourceStoreLock,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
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
      if (error.code === 'ENOENT') return { removed: [], retained: [] };
      throw error;
    }
    if (storeInfo.isSymbolicLink() || !storeInfo.isDirectory()) {
      throw new TypeError('Resource store directory must be a real directory');
    }

    const stagingPath = join(storePath, STAGING_DIRECTORY);
    let stagingInfo;
    try {
      stagingInfo = await lstat(stagingPath);
    } catch (error) {
      if (error.code === 'ENOENT') return { removed: [], retained: [] };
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
    return { removed, retained };
  });
}
