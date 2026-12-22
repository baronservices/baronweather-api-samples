// Calculate the WMS request for a map view.
//
// A WMS image has a box (bbox) and a size. If their shapes do not agree, the
// API still returns an image, but a distorted one. So calculate both, and the
// corners of the image on the map, from the same numbers.

const RADIUS = 6378137;
const MAX_LATITUDE = 85.05112878; // Web Mercator stops here.
const MAX_SIDE = 3000; // The largest width or height that the API accepts.

const mercatorX = (lng) => (RADIUS * lng * Math.PI) / 180;
const mercatorY = (lat) => RADIUS * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** How far to move a longitude to bring it into -180 to 180. */
const worldShift = (lng) => 360 * Math.round(lng / 360);

/**
 * The request for the current view, or null if the view has no area.
 *
 * MapLibre lets the user move past 180 degrees, to the next copy of the world.
 * The API knows only -180 to 180. So move the view for the request, and move
 * the corners back to the copy on the screen.
 *
 * One image cannot cross 180 degrees. For such a view, use the larger part.
 */
export function viewGeometry({ west, east, south, north, clientWidth }) {
  const shift = worldShift((west + east) / 2);
  const left = clamp(west - shift, -180, 180);
  const right = clamp(east - shift, -180, 180);
  const bottom = clamp(south, -MAX_LATITUDE, MAX_LATITUDE);
  const top = clamp(north, -MAX_LATITUDE, MAX_LATITUDE);
  if (!(right > left && top > bottom && clientWidth > 0)) return null;

  const box = [mercatorX(left), mercatorY(bottom), mercatorX(right), mercatorY(top)];
  const ratio = (box[3] - box[1]) / (box[2] - box[0]);

  let width = (clientWidth * (right - left)) / (east - west);
  let height = width * ratio;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));

  const [w, e] = [left + shift, right + shift];
  return {
    bbox: box.map((n) => n.toFixed(4)).join(','),
    width,
    height,
    coordinates: [[w, top], [e, top], [e, bottom], [w, bottom]],
    crossesAntimeridian: west - shift < -180 || east - shift > 180,
  };
}

/** The bbox of one map pixel, at zoom 9, around a place. */
export function pixelBox(lng, lat) {
  const half = (2 * Math.PI * RADIUS) / 512 / 2 ** 9 / 2;
  const x = mercatorX(lng - worldShift(lng));
  const y = mercatorY(lat);
  return [x - half, y - half, x + half, y + half].map((n) => n.toFixed(4)).join(',');
}
