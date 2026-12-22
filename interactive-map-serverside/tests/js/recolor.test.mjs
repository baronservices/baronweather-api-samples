import test from 'node:test';
import assert from 'node:assert/strict';
import { recolor } from '../../static/js/recolor.js';

test('each index becomes exactly its color in the table', () => {
  const table = new Uint8ClampedArray(1024);
  table.set([10, 20, 30, 40], 1 * 4);
  table.set([50, 60, 70, 255], 15 * 4);
  const out = new Uint8ClampedArray(12);
  recolor(Uint8Array.of(0, 1, 15), table, out);
  assert.deepEqual([...out], [0, 0, 0, 0, 10, 20, 30, 40, 50, 60, 70, 255]);
});
