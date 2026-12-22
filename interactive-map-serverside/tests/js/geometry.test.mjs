import test from 'node:test';
import assert from 'node:assert/strict';
import { pixelBox, viewGeometry } from '../../static/js/geometry.js';

const view = (west, east, south, north, clientWidth = 1200) =>
  viewGeometry({ west, east, south, north, clientWidth });
const lng = (geometry) => geometry.coordinates.map(([x]) => Math.round(x * 1e6) / 1e6);

for (const [name, bounds] of [
  ['a normal view', [-120, -70, 25, 50]],
  ['a view across 180 degrees', [175, 185, 20, 50]],
  ['a view past 180 degrees', [185, 195, 30, 35]],
  ['a view wider than the world', [-200, 200, -85, 85]],
  ['a view past the poles', [-100, 100, -89, 89]],
]) {
  test(`${name} has an image with the shape of its box`, () => {
    const { bbox, width, height } = view(...bounds);
    const [x1, y1, x2, y2] = bbox.split(',').map(Number);
    const wanted = (y2 - y1) / (x2 - x1);
    assert.ok(Math.abs(height / width / wanted - 1) < 0.01);
    assert.ok(width >= 1 && width <= 3000 && height >= 1 && height <= 3000);
    assert.ok(x1 >= -20037508.35 && x2 <= 20037508.35);
    assert.ok(Number.isInteger(width) && Number.isInteger(height));
  });
}

test('a normal view uses the full width', () => {
  const geometry = view(-120, -70, 25, 50);
  assert.deepEqual([geometry.width, geometry.height], [1200, 770]);
  assert.equal(geometry.crossesAntimeridian, false);
  assert.deepEqual(geometry.coordinates, [[-120, 50], [-70, 50], [-70, 25], [-120, 25]]);
});

test('a view across 180 degrees shows one side, on the correct copy', () => {
  const geometry = view(175, 185, 20, 50);
  assert.equal(geometry.crossesAntimeridian, true);
  // 5 of 10 degrees remain, so 600 pixels. Then the height limit scales both.
  assert.deepEqual([geometry.width, geometry.height], [400, 3000]);
  const [west, east] = lng(geometry);
  assert.equal(east - west, 5);
  assert.ok(west >= 175 && east <= 185);
});

test('a view past 180 degrees asks for the real place', () => {
  const geometry = view(185, 195, 30, 35);
  const [x1, , x2] = geometry.bbox.split(',').map(Number);
  assert.ok(Math.abs(x1 / 111319.4908 + 175) < 1e-4);
  assert.ok(Math.abs(x2 / 111319.4908 + 165) < 1e-4);
  assert.deepEqual(lng(geometry), [185, 195, 195, 185]);
  assert.equal(geometry.crossesAntimeridian, false);
});

test('a view with no area gives null', () => {
  assert.equal(view(10, 10, 20, 30), null);
  assert.equal(view(10, 20, 30, 30), null);
  assert.equal(view(10, 20, 20, 30, 0), null);
});

test('a pixel box is a small square around the place', () => {
  for (const longitude of [-86.6, 273.4]) {
    const [x1, y1, x2, y2] = pixelBox(longitude, 34.7).split(',').map(Number);
    assert.ok(Math.abs(x2 - x1 - (y2 - y1)) < 0.01);
    assert.ok(x2 - x1 < 620);
    assert.ok(Math.abs((x1 + x2) / 2 - -86.6 * 111319.4908) < 1);
  }
});
