import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, mkdir, realpath, link, rename, rm } from 'node:fs/promises';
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

/** The name of the unfinished file that `resume` keeps beside its target. */
export const partialDownloadName = sha256 => `.${sha256}.partial`;

/**
 * Take over the unfinished file of an earlier try. Renaming it first means that
 * two downloads can never write to the same file. Its bytes are hashed again,
 * because nothing says what happened to them since.
 */
async function takeOverPartial(partial, temporary, size, signal) {
  try {
    await rename(partial, temporary);
  } catch {
    return null; // There is none, or another download has just taken it.
  }
  let file;
  try {
    if (!(await lstat(temporary)).isFile()) throw new Error('The unfinished download is not a regular file');
    file = await open(temporary, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    const saved = (await file.stat()).size;
    if (saved === 0 || saved >= size) throw new Error('The unfinished download has an unusable size');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let received = 0;
    while (received < saved) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, saved - received), received);
      if (bytesRead === 0) throw new Error('The unfinished download became shorter');
      hash.update(buffer.subarray(0, bytesRead));
      received += bytesRead;
    }
    return { file, hash, received };
  } catch (error) {
    await file?.close().catch(() => {});
    if (signal?.aborted) {
      await rename(temporary, partial).catch(() => {});
      throw error;
    }
    await rm(temporary, { recursive: true, force: true });
    return null;
  }
}

async function writeAt(file, data, position) {
  for (let done = 0; done < data.length;) {
    done += (await file.write(data, done, data.length - done, position + done)).bytesWritten;
  }
}

/**
 * Download one approved resource, check its size and SHA-256, and only then give it its name.
 * With `resume`, a download that is cut off keeps what it has, and the next try goes on from there.
 * The caller removes an unfinished file that is no longer wanted: see partialDownloadName.
 */
export async function downloadResource(resource, options = {}) {
  const {
    destination,
    allowedOrigins = [],
    maxBytes = 50 * 1024 * 1024,
    fetchImpl = globalThis.fetch,
    signal,
    onProgress,
    resume = false,
  } = options;

  if (typeof destination !== 'string' || destination.length === 0) {
    throw new TypeError('A destination directory is required');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');

  const approved = validateResource(resource, { allowedOrigins, maxBytes });
  const target = await prepareDestination(destination, approved.path);
  const temporary = join(dirname(target), `.${randomUUID()}.download`);
  const partial = join(dirname(target), partialDownloadName(approved.sha256));
  let installed = false;
  let file;
  let hash = createHash('sha256');
  let received = 0;
  // Bytes that turned out to be wrong are never kept for a next try.
  let worthKeeping = resume;

  try {
    const earlier = resume ? await takeOverPartial(partial, temporary, approved.size, signal) : null;
    if (earlier) ({ file, hash, received } = earlier);
    const start = received;
    const response = await fetchImpl(approved.url, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: {
        'Accept': 'application/octet-stream',
        'Accept-Encoding': 'identity',
        ...(start > 0 && { 'Range': `bytes=${start}-` }),
      },
    });
    if (response.status >= 300 && response.status < 400) {
      await discardResponseBody(response);
      throw new Error('Resource redirects are not permitted');
    }
    const goesOn = start > 0 && response.status === 206;
    if (goesOn && response.headers.get('content-range')?.trim().toLowerCase() !== `bytes ${start}-${approved.size - 1}/${approved.size}`) {
      worthKeeping = false;
      await discardResponseBody(response);
      throw new Error('Resource content range does not match the request');
    }
    if (response.status !== 200 && !goesOn) {
      // 416: the server cannot go on from there, so the next try has to start again.
      if (response.status === 416) worthKeeping = false;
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
        (declaredLength.length === 0 || /[^0-9]/.test(declaredLength) || BigInt(declaredLength) !== BigInt(approved.size - (goesOn ? start : 0)))) {
      await discardResponseBody(response);
      throw new Error('Resource content length does not match the manifest');
    }
    if (!response.body) throw new Error('Resource response has no body');

    if (start > 0 && !goesOn) {
      // This server sends the whole file again.
      await file.truncate(0);
      hash = createHash('sha256');
      received = 0;
    }
    file ??= await open(temporary, 'wx', 0o600);

    for await (const chunk of response.body) {
      if (signal?.aborted) throw signal.reason ?? new Error('Download aborted');
      const data = Buffer.from(chunk);
      if (received + data.length > approved.size || received + data.length > maxBytes) {
        worthKeeping = false;
        throw new Error('Downloaded resource exceeds its permitted size');
      }
      hash.update(data);
      await writeAt(file, data, received);
      received += data.length;
      onProgress?.({ received, total: approved.size });
    }
    if (received !== approved.size) throw new Error('Downloaded resource size does not match the manifest');
    if (hash.digest('hex') !== approved.sha256) {
      worthKeeping = false;
      throw new Error('Resource SHA-256 mismatch');
    }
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
  } catch (error) {
    // On a full disk the space matters more than the head start.
    if (error?.code === 'ENOSPC') worthKeeping = false;
    throw error;
  } finally {
    if (file) await file.close().catch(() => {});
    if (!installed && worthKeeping && received > 0) await rename(temporary, partial).catch(() => {});
    if (!installed) await rm(temporary, { force: true }).catch(() => {});
  }
}
