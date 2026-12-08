import { createHash, randomUUID } from 'node:crypto';
import { open, lstat, mkdir, realpath, link, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validateResource, resolveResourcePath } from './resource-manifest.mjs';

async function prepareDestination(destination, resourcePath) {
  await mkdir(destination, { recursive: true });
  const destinationInfo = await lstat(destination);
  if (destinationInfo.isSymbolicLink() || !destinationInfo.isDirectory()) {
    throw new Error('Resource destination root must be a real directory, not a symbolic link');
  }
  const root = await realpath(destination);
  const target = resolveResourcePath(root, resourcePath);
  const segments = resourcePath.split('/');
  let current = root;

  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    await mkdir(current).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lstat(current);
    if (info.isSymbolicLink()) {
      throw new Error('Resource destination must not contain a symbolic link');
    }
    if (!info.isDirectory()) {
      throw new Error('Resource destination path component is not a directory');
    }
  }

  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink()) {
      throw new Error('Resource target must not be a symbolic link');
    }
    if (!existing.isFile()) {
      throw new Error('Resource target already exists and is not a regular file');
    }
    throw new Error('Resource target already exists; refusing to replace it');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return target;
}

async function discardResponseBody(response) {
  if (!response?.body || typeof response.body.cancel !== 'function') return;
  await response.body.cancel().catch(() => {});
}

export async function downloadResource(resource, options = {}) {
  const {
    destination,
    allowedOrigins = [],
    maxBytes = 50 * 1024 * 1024,
    fetchImpl = globalThis.fetch,
    signal,
    onProgress,
  } = options;

  if (typeof destination !== 'string' || destination.length === 0) {
    throw new TypeError('A destination directory is required');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');

  const approved = validateResource(resource, { allowedOrigins, maxBytes });
  const target = await prepareDestination(destination, approved.path);
  const temporary = join(dirname(target), `.${randomUUID()}.download`);
  let installed = false;
  let file;

  try {
    const response = await fetchImpl(approved.url, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: {
        'Accept': 'application/octet-stream',
        'Accept-Encoding': 'identity',
      },
    });
    if (response.status >= 300 && response.status < 400) {
      await discardResponseBody(response);
      throw new Error('Resource redirects are not permitted');
    }
    if (response.status !== 200) {
      await discardResponseBody(response);
      throw new Error(`Resource request failed with HTTP ${response.status}; expected HTTP 200`);
    }
    const contentEncoding = response.headers.get('content-encoding');
    if (contentEncoding && contentEncoding.trim().toLowerCase() !== 'identity') {
      await discardResponseBody(response);
      throw new Error('Encoded resource responses are not permitted; expected identity Content-Encoding');
    }
    const declaredLength = response.headers.get('content-length');
    if (declaredLength !== null &&
        (declaredLength.length === 0 || /[^0-9]/.test(declaredLength) || BigInt(declaredLength) !== BigInt(approved.size))) {
      await discardResponseBody(response);
      throw new Error('Resource content length does not match the manifest');
    }
    if (!response.body) throw new Error('Resource response has no body');

    file = await open(temporary, 'wx', 0o600);
    const hash = createHash('sha256');
    let received = 0;

    for await (const chunk of response.body) {
      if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');
      const data = Buffer.from(chunk);
      received += data.length;
      if (received > approved.size || received > maxBytes) {
        throw new Error('Downloaded resource exceeds its permitted size');
      }
      hash.update(data);
      await file.writeFile(data);
      onProgress?.({ received, total: approved.size });
    }
    if (received !== approved.size) throw new Error('Downloaded resource size does not match the manifest');
    if (hash.digest('hex') !== approved.sha256) throw new Error('Resource SHA-256 mismatch');
    if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');

    await file.sync();
    await file.close();
    file = undefined;
    if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');

    // link() creates the final name atomically without replacing an existing
    // file, including one created by another process during the download.
    // The temporary file and target are in the same directory/filesystem.
    try {
      await link(temporary, target);
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new Error('Resource target already exists; refusing to replace it', { cause: error });
      }
      throw error;
    }
    installed = true;
    await rm(temporary, { force: true }).catch(() => {});
    return Object.freeze({ path: target, bytesWritten: received, sha256: approved.sha256 });
  } finally {
    if (file) await file.close().catch(() => {});
    if (!installed) await rm(temporary, { force: true }).catch(() => {});
  }
}
