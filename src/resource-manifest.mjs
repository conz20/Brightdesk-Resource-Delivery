import { isAbsolute, posix, relative, resolve, sep } from 'node:path';

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i;
const WINDOWS_INVALID_CHARACTERS = /[<>:"|?*]/;

export function validateResource(resource, options = {}) {
  const { allowedOrigins = [], maxBytes = 50 * 1024 * 1024 } = options;
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
    throw new TypeError('Resource must be an object');
  }
  for (const field of ['id', 'version', 'url', 'path', 'sha256']) {
    if (typeof resource[field] !== 'string' || resource[field].trim() === '') {
      throw new TypeError(`Resource ${field} is required`);
    }
  }
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => typeof origin !== 'string')) {
    throw new TypeError('Approved origins must be an array of origin strings');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('The configured size limit must be a positive safe integer');
  }

  let url;
  try {
    url = new URL(resource.url);
  } catch {
    throw new TypeError('Resource URL must be a valid HTTPS URL');
  }
  if (url.protocol !== 'https:') throw new TypeError('Resource URL must use HTTPS');
  if (url.username || url.password) throw new TypeError('Resource URL must not contain credentials');
  if (url.search || url.hash) throw new TypeError('Resource URL must not contain a query string or fragment');
  if (!allowedOrigins.includes(url.origin)) {
    throw new Error(`Resource URL origin is not an approved origin: ${url.origin}`);
  }
  if (!SHA256_PATTERN.test(resource.sha256)) {
    throw new TypeError('Resource SHA-256 must be 64 hexadecimal characters');
  }
  if (!Number.isSafeInteger(resource.size) || resource.size < 1) {
    throw new TypeError('Resource size must be a positive safe integer');
  }
  if (resource.size > maxBytes) {
    throw new RangeError('Resource exceeds the configured size limit');
  }

  const resourcePath = resource.path;
  const segments = resourcePath.split('/');
  if (segments[0] === '.brightdesk-stage.json') {
    throw new TypeError('Resource path uses a reserved installer staging-marker name');
  }
  if (resourcePath.length > 1024 ||
      resourcePath.includes('\\') ||
      resourcePath.includes('\0') ||
      isAbsolute(resourcePath) ||
      segments.some(part =>
        part === '' ||
        part === '.' ||
        part === '..' ||
        part.length > 255 ||
        WINDOWS_INVALID_CHARACTERS.test(part) ||
        /[. ]$/.test(part) ||
        WINDOWS_RESERVED_NAME.test(part)
      ) ||
      posix.normalize(resourcePath) !== resourcePath) {
    throw new TypeError('Resource path must be a safe, portable relative path');
  }
  return Object.freeze({ ...resource, sha256: resource.sha256.toLowerCase() });
}

export function resolveResourcePath(root, resourcePath) {
  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('A destination root is required');
  }
  if (typeof resourcePath !== 'string' || resourcePath.length === 0) {
    throw new TypeError('A non-empty resource path is required');
  }
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, ...resourcePath.split('/'));
  const fromRoot = relative(resolvedRoot, target);
  if (fromRoot === '' || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new TypeError('Resource path escapes destination');
  }
  return target;
}
