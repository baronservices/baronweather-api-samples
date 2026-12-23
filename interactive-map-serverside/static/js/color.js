// Color math for the color picker.
//
// HSV describes a color with a hue (0 to 360 degrees), a saturation (0 to 1),
// and a value, which is the brightness (0 to 1). On the wheel, the angle is
// the hue, and the distance from the center is the saturation.

/** [red, green, blue], 0 to 255, to { h, s, v }. */
export function rgbToHsv([red, green, blue]) {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const v = Math.max(r, g, b);
  const range = v - Math.min(r, g, b);
  let h = 0;
  if (range > 0) {
    if (v === r) h = ((g - b) / range + 6) % 6;
    else if (v === g) h = (b - r) / range + 2;
    else h = (r - g) / range + 4;
  }
  return { h: h * 60, s: v > 0 ? range / v : 0, v };
}

/** { h, s, v } to [red, green, blue], 0 to 255. */
export function hsvToRgb({ h, s, v }) {
  return [5, 3, 1].map((n) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))));
  });
}

/** The hue and saturation at a place. The center is 0, 0 and the radius is 1. */
export function wheelToColor(x, y) {
  const degrees = (Math.atan2(y, x) * 180) / Math.PI;
  return { h: (degrees + 360) % 360, s: Math.min(1, Math.hypot(x, y)) };
}

export function colorToWheel({ h, s }) {
  const angle = (h * Math.PI) / 180;
  return { x: s * Math.cos(angle), y: s * Math.sin(angle) };
}
