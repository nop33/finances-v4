import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInfo } from './build.js';
import { serviceWorkerCacheVersion } from './static.js';

test('buildInfo defaults blank env to dev', () => {
  assert.deepEqual(buildInfo({}), { git_sha: 'dev', build_date: 'dev' });
  assert.deepEqual(buildInfo({ GIT_SHA: '  ', BUILD_DATE: '' }), { git_sha: 'dev', build_date: 'dev' });
  assert.deepEqual(buildInfo({ GIT_SHA: undefined, BUILD_DATE: undefined }), {
    git_sha: 'dev',
    build_date: 'dev'
  });
});

test('buildInfo trims GIT_SHA and BUILD_DATE', () => {
  assert.deepEqual(buildInfo({ GIT_SHA: ' 41e243b ', BUILD_DATE: ' 2026-12-07T12:56:00Z ' }), {
    git_sha: '41e243b',
    build_date: '2026-12-07T12:56:00Z'
  });
});

test('service worker cache uses GIT_SHA when it is not the dev fallback', () => {
  assert.equal(serviceWorkerCacheVersion({ GIT_SHA: '41e243bdeadbeef' }), '41e243bdeadbeef');
  assert.match(serviceWorkerCacheVersion({ GIT_SHA: 'dev' }), /^[0-9a-f]{12}$/);
  assert.match(serviceWorkerCacheVersion({}), /^[0-9a-f]{12}$/);
});
