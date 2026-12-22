import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addStop, builtIns, checkImport, dataRange, editableCopy, exactCopy,
  moveStop, publishedTable, removeStop, tableFor, valueAt,
} from '../../static/js/palettes.js';

const hex = (n) => n.toString(16).padStart(2, '0');
const RADAR = Array.from({ length: 16 }, (_, i) => ({
  color: i === 0 ? '#00000000' : `#${hex(i * 16)}${hex(255 - i * 9)}40${hex(100 + i * 10)}`,
  value: i === 0 ? '' : `${i * 5} dBZ`,
}));
const IR = Array.from({ length: 256 }, (_, i) => ({
  color: i < 2 ? '#00000000' : `#${hex(i)}${hex((i * 7) % 256)}${hex(255 - i)}ff`,
  value: 'Undefined',
}));
const at = (table, index) => [...table.slice(index * 4, index * 4 + 4)];
const palette = (mode, ...stops) => ({
  version: 1, name: 'Test', product: 'p', mode,
  stops: stops.map(([index, color]) => ({ index, color })),
});

test('the data range leaves out transparent entries', () => {
  assert.deepEqual(dataRange(RADAR), { first: 1, last: 15 });
  assert.deepEqual(dataRange(IR), { first: 2, last: 255 });
});

test('linear mode blends the colors between stops', () => {
  const table = tableFor(palette('linear', [1, '#000000ff'], [11, '#ffffffff']), RADAR);
  assert.deepEqual(at(table, 6), [128, 128, 128, 255]);
});

test('linear mode blends opacity too', () => {
  const table = tableFor(palette('linear', [1, '#ff000000'], [11, '#ff0000ff']), RADAR);
  assert.deepEqual(at(table, 6), [255, 0, 0, 128]);
});

test('step mode keeps a color until the next stop', () => {
  const table = tableFor(palette('step', [1, '#000000ff'], [11, '#ffffffff']), RADAR);
  assert.deepEqual(at(table, 10), [0, 0, 0, 255]);
  assert.deepEqual(at(table, 11), [255, 255, 255, 255]);
});

test('no color before the first stop, and the last color continues', () => {
  const table = tableFor(palette('linear', [4, '#112233ff'], [8, '#445566ff']), RADAR);
  assert.equal(at(table, 3)[3], 0);
  assert.deepEqual(at(table, 15), [0x44, 0x55, 0x66, 255]);
});

test('an index that the legend makes transparent stays transparent', () => {
  const table = tableFor(palette('step', [1, '#ffffffff']), IR);
  assert.equal(at(table, 0)[3], 0);
  assert.equal(at(table, 1)[3], 0);
  assert.equal(at(table, 2)[3], 255);
});

for (const [name, entries] of [['radar', RADAR], ['IR', IR]]) {
  test(`the Published palette equals the legend for ${name}`, () => {
    const published = builtIns('p', entries).find((p) => p.id === 'published');
    assert.deepEqual(tableFor(published, entries), publishedTable(entries));
  });

  test(`built-in ramps use the full range for ${name}`, () => {
    const { first, last } = dataRange(entries);
    const list = builtIns('p', entries);
    assert.deepEqual(list.map((p) => p.id), ['published', 'gray', 'blue', 'contrast']);
    for (const p of list) {
      assert.equal(p.stops[0].index, first);
      assert.equal(p.stops.at(-1).index, last);
      assert.equal(p.product, 'p');
      assert.equal(checkImport(p, 'p', entries), null);
    }
    const gray = tableFor(list[1], entries);
    assert.notDeepEqual(at(gray, first), at(gray, last));
  });
}

test('an editable copy is smooth and has at most 8 handles', () => {
  const [published] = builtIns('p', IR);
  const { palette: copy, approximate } = editableCopy(published, IR);
  assert.equal(copy.mode, 'linear');
  assert.equal(copy.id, undefined);
  assert.ok(copy.stops.length >= 2 && copy.stops.length <= 8);
  assert.equal(checkImport(copy, 'p', IR), null);
  assert.equal(approximate, true);
});

test('a copy of a smooth palette is exact', () => {
  const gray = builtIns('p', IR)[1];
  const { palette: copy, approximate } = editableCopy(gray, IR);
  assert.equal(approximate, false);
  assert.deepEqual(tableFor(copy, IR), tableFor(gray, IR));
});

test('an exact copy exists only for a legend with few colors', () => {
  const copy = exactCopy(RADAR, 'p');
  assert.equal(copy.mode, 'step');
  assert.deepEqual(tableFor(copy, RADAR), publishedTable(RADAR));
  assert.equal(exactCopy(IR, 'p'), null);
});

const STOPS = palette('linear', [4, '#000000ff'], [7, '#888888ff'], [10, '#ffffffff']).stops;
const RANGE = { first: 1, last: 15 };

test('a moved stop stays between its neighbors', () => {
  assert.equal(moveStop(STOPS, 1, 12, RANGE)[1].index, 9);
  assert.equal(moveStop(STOPS, 1, 2, RANGE)[1].index, 5);
  assert.equal(moveStop(STOPS, 0, -9, RANGE)[0].index, 1);
  assert.equal(moveStop(STOPS, 2, 99, RANGE)[2].index, 15);
  assert.equal(STOPS[1].index, 7, 'the first list does not change');
});

test('stops are added in order, and never twice', () => {
  const added = addStop(STOPS, 5, '#123456ff');
  assert.deepEqual(added.map((s) => s.index), [4, 5, 7, 10]);
  assert.equal(addStop(STOPS, 7, '#123456ff'), STOPS);
});

test('the last stop cannot be removed', () => {
  assert.deepEqual(removeStop(STOPS, 1).map((s) => s.index), [4, 10]);
  assert.equal(removeStop([STOPS[0]], 0).length, 1);
});

test('an import with a problem gives a sentence that names it', () => {
  const good = palette('step', [1, '#000000ff']);
  assert.equal(checkImport(good, 'p', RADAR), null);
  assert.match(checkImport({ ...good, product: 'other' }, 'p', RADAR), /other/);
  assert.match(checkImport(palette('step', [16, '#000000ff']), 'p', RADAR), /16.*1 to 15/);
  assert.match(checkImport(palette('step', [2, 'red']), 'p', RADAR), /color/i);
  assert.match(checkImport(palette('step', [3, '#000000ff'], [2, '#000000ff']), 'p', RADAR), /order/i);
  for (const bad of [null, [], 5, {}, { ...good, stops: [null] }, { ...good, mode: 'x' },
    { ...good, version: 2 }, { ...good, name: ' ' }]) {
    assert.equal(typeof checkImport(bad, 'p', RADAR), 'string');
  }
});

test('a legend value is split into a number and its unit', () => {
  assert.deepEqual(valueAt([{ value: '35 dBZ' }], 0), { number: '35', unit: 'dBZ' });
  assert.deepEqual(valueAt([{ value: '0.05 km' }], 0), { number: '0.05', unit: 'km' });
  for (const value of ['Undefined', '', undefined]) assert.equal(valueAt([{ value }], 0), null);
  assert.equal(valueAt([], 3), null);
});
