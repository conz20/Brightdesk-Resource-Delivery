import test from 'node:test';
import assert from 'node:assert/strict';
import * as publicApi from '@brightdesk/resource-delivery';
import { validateResource } from '@brightdesk/resource-delivery/resource-manifest';
import { downloadResource } from '@brightdesk/resource-delivery/resource-downloader';
import { verifySignedManifest } from '@brightdesk/resource-delivery/signed-manifest';

test('exposes the documented root and subpath module entry points', () => {
  assert.equal(typeof publicApi.validateResource, 'function');
  assert.equal(typeof publicApi.resolveResourcePath, 'function');
  assert.equal(typeof publicApi.downloadResource, 'function');
  assert.equal(typeof publicApi.verifySignedManifest, 'function');
  assert.equal(typeof validateResource, 'function');
  assert.equal(typeof downloadResource, 'function');
  assert.equal(typeof verifySignedManifest, 'function');
});
