import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const schemaUrl = new URL('../schemas/resource-manifest.v1.schema.json', import.meta.url);
const schema = JSON.parse(await readFile(schemaUrl, 'utf8'));

test('publishes the version 1 schema with a strict top-level contract', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'urn:brightdesk:schemas:resource-manifest.v1');
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, [
    'schemaVersion', 'keyId', 'sequence', 'issuedAt', 'expiresAt', 'resources',
  ]);
  assert.equal(schema.properties.schemaVersion.const, 1);
});

test('requires resource identity, location, size and integrity metadata', () => {
  const resource = schema.$defs.resource;
  assert.equal(resource.type, 'object');
  assert.deepEqual(resource.required, ['id', 'version', 'url', 'path', 'size', 'sha256']);
  assert.equal(resource.properties.url.pattern, '^https://');
  assert.equal(resource.properties.size.minimum, 1);
  assert.equal(resource.properties.sha256.pattern, '^[a-fA-F0-9]{64}$');
});
