import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampSize } from '../src/resizer.js';

test('the map can grow until only the search bar is left, and shrink to a strip', () => {
  const phone = { stacked: true, viewport: 844, layoutWidth: 390 };
  assert.equal(clampSize(500, phone), 500);
  assert.equal(clampSize(2000, phone), 694);
  assert.equal(clampSize(20, phone), 160);
});

test('side by side, the list keeps at least 300 px and leaves the map 300 px', () => {
  const desktop = { stacked: false, viewport: 900, layoutWidth: 1400 };
  assert.equal(clampSize(600, desktop), 600);
  assert.equal(clampSize(100, desktop), 300);
  assert.equal(clampSize(1300, desktop), 1100);
});
