import test from 'node:test';
import assert from 'node:assert/strict';
import { hsvToRgb, rgbToHsv, wheelToColor, colorToWheel } from '../../static/js/color.js';

test('known colors', () => {
  assert.deepEqual(rgbToHsv([255, 0, 0]), { h: 0, s: 1, v: 1 });
  assert.deepEqual(rgbToHsv([0, 0, 255]), { h: 240, s: 1, v: 1 });
  assert.deepEqual(rgbToHsv([0, 0, 0]), { h: 0, s: 0, v: 0 });
  assert.deepEqual(rgbToHsv([255, 255, 255]), { h: 0, s: 0, v: 1 });
  assert.deepEqual(hsvToRgb({ h: 60, s: 1, v: 1 }), [255, 255, 0]);
  assert.deepEqual(hsvToRgb({ h: 360, s: 1, v: 1 }), [255, 0, 0]);
});

test('RGB to HSV and back gives the same color', () => {
  for (let r = 0; r < 256; r += 15) {
    for (let g = 0; g < 256; g += 15) {
      for (let b = 0; b < 256; b += 15) {
        assert.deepEqual(hsvToRgb(rgbToHsv([r, g, b])), [r, g, b]);
      }
    }
  }
});

test('the center of the wheel is white, and the right edge is red', () => {
  assert.equal(wheelToColor(0, 0).s, 0);
  assert.deepEqual(wheelToColor(1, 0), { h: 0, s: 1 });
  assert.deepEqual(wheelToColor(0, 1), { h: 90, s: 1 });
  assert.deepEqual(wheelToColor(0, -1), { h: 270, s: 1 });
});

test('a point outside the wheel gives the color at its edge', () => {
  assert.deepEqual(wheelToColor(5, 0), { h: 0, s: 1 });
});

test('a color has the same place on the wheel', () => {
  const { x, y } = colorToWheel(wheelToColor(-0.3, 0.4));
  assert.ok(Math.abs(x + 0.3) < 1e-9 && Math.abs(y - 0.4) < 1e-9);
});
