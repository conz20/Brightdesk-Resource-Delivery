import { createHash } from 'node:crypto';

function canonicalJsonValue(value, active = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object') {
    throw new TypeError('Inventory fingerprints require JSON-compatible values');
  }
  if (active.has(value)) throw new TypeError('Inventory fingerprints do not support cyclic values');
  active.add(value);
  try {
    if (Array.isArray(value)) {
      const result = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) throw new TypeError('Sparse arrays are not JSON-compatible inventory values');
        result.push(canonicalJsonValue(value[index], active));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Inventory fingerprints require plain JSON objects');
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== 'string')) {
      throw new TypeError('Symbol keys are not JSON-compatible inventory values');
    }
    const result = Object.create(null);
    for (const key of keys.sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
        throw new TypeError('Inventory fingerprints do not accept accessor properties');
      }
      result[key] = canonicalJsonValue(descriptor.value, active);
    }
    return result;
  } finally {
    active.delete(value);
  }
}

/**
 * Return a deterministic SHA-256 fingerprint for a JSON resource inventory.
 * Object keys are sorted recursively; array order remains significant.
 */
export function fingerprintResourceInventory(inventory) {
  const canonical = JSON.stringify(canonicalJsonValue(inventory));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
