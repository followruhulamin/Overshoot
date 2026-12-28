import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, formatBytes, formatLastChecked, shouldCheckForUpdates } from '../src/updater.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

test('compares semantic versions with or without v prefix', () => {
  assert.equal(compareVersions('v0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.10', '0.1.2'), 1);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.equal(compareVersions('v1.2.3-rc1', '1.2.3'), 0);
});

test('decides whether to check for updates based on preferences and elapsed time', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  const ago = (ms) => new Date(now - ms).toISOString();

  assert.equal(shouldCheckForUpdates({ auto_check_updates: false, update_check_frequency: 'daily' }, now), false);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'never' }, now), false);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'daily', last_update_check: null }, now), true);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'daily', last_update_check: 'not-a-date' }, now), true);

  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'daily', last_update_check: ago(23 * HOUR) }, now), false);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'daily', last_update_check: ago(DAY) }, now), true);

  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'weekly', last_update_check: ago(6 * DAY) }, now), false);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'weekly', last_update_check: ago(7 * DAY) }, now), true);

  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'monthly', last_update_check: ago(29 * DAY) }, now), false);
  assert.equal(shouldCheckForUpdates({ auto_check_updates: true, update_check_frequency: 'monthly', last_update_check: ago(30 * DAY) }, now), true);
});

test('formats download sizes cleanly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512.0 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');
});

test('formats last checked timestamp safely', () => {
  assert.equal(formatLastChecked(null), 'Never checked');
  assert.equal(formatLastChecked('invalid'), 'Never checked');
  assert.notEqual(formatLastChecked('2026-12-28T06:00:00Z'), 'Never checked');
});
