// Palettes: rules that give a color to each grayscale pixel value.
//
//   { version: 1, name, product, mode: 'step' | 'linear',
//     stops: [{ index: 1, color: '#rrggbbaa' }, ...] }
//
// "entries" is the published color table from /api/legend. Entry N belongs to
// pixel value N. A "table" is 256 colors x 4 bytes, ready for recolor().

import { fetchJson } from './api.js';

const COLOR = /^#[0-9a-f]{8}$/i;
const MAX_HANDLES = 8;
const MAX_EXACT_STEPS = 32;

/** '#rrggbbaa' to [red, green, blue, alpha], 0 to 255. */
export function toRgba(color) {
  return [1, 3, 5, 7].map((i) => parseInt(color.slice(i, i + 2) || 'ff', 16));
}

/** [red, green, blue, alpha] to '#rrggbbaa'. */
export function toHex(rgba) {
  return `#${[...rgba].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

// --- Color tables -----------------------------------------------------------

/** The first and last pixel values that hold data. */
export function dataRange(entries) {
  const visible = (entry) => toRgba(entry.color)[3] > 0;
  return { first: entries.findIndex(visible), last: entries.findLastIndex(visible) };
}

/** The data value of an index: { number, unit }, or null if it has none. */
export function valueAt(entries, index) {
  const match = /^(-?[\d.]+)\s*(.*)$/.exec(entries[index]?.value ?? '');
  return match && { number: match[1], unit: match[2] };
}

/** The colors that the product publishes. */
export function publishedTable(entries) {
  const table = new Uint8ClampedArray(1024);
  entries.forEach((entry, index) => {
    const rgba = toRgba(entry.color);
    if (rgba[3] > 0) table.set(rgba, index * 4);
  });
  return table;
}

/** The color of one index in a palette. */
function colorAt({ mode, stops }, index) {
  const next = stops.findIndex((stop) => stop.index > index);
  if (next === 0) return [0, 0, 0, 0];
  const from = stops.at(next === -1 ? -1 : next - 1);
  const start = toRgba(from.color);
  if (mode === 'step' || next === -1) return start;

  const to = stops[next];
  const part = (index - from.index) / (to.index - from.index);
  return toRgba(to.color).map((end, i) => Math.round(start[i] + (end - start[i]) * part));
}

/** The colors of a palette, for all 256 pixel values. */
export function tableFor(palette, entries) {
  const table = new Uint8ClampedArray(1024);
  const published = publishedTable(entries);
  for (let index = 0; index < 256; index++) {
    // An index that is transparent in the published table means "no data".
    if (published[index * 4 + 3] > 0) table.set(colorAt(palette, index), index * 4);
  }
  return table;
}

// --- Built-in palettes ------------------------------------------------------

/** Spread colors evenly between the first and last data values. */
function ramp(colors, { first, last }) {
  return colors.map((color, i) => ({
    index: Math.round(first + ((last - first) * i) / (colors.length - 1)),
    color: `${color}ff`,
  }));
}

/** One stop at each place where the published color changes. */
function publishedStops(entries) {
  const { first, last } = dataRange(entries);
  const table = publishedTable(entries);
  const stops = [];
  for (let index = first; index <= last; index++) {
    const color = toHex(table.slice(index * 4, index * 4 + 4));
    if (color !== stops.at(-1)?.color) stops.push({ index, color });
  }
  return stops;
}

export function builtIns(product, entries) {
  const range = dataRange(entries);
  const make = (id, name, mode, stops) => ({ id, version: 1, name, product, mode, stops });
  const published = publishedStops(entries);
  // Keep a stop at the end of the range, also if the last colors are equal.
  if (published.at(-1).index !== range.last) {
    published.push({ index: range.last, color: published.at(-1).color });
  }
  return [
    make('published', 'Published', 'step', published),
    make('gray', 'Gray', 'linear', ramp(['#1a1a1a', '#ffffff'], range)),
    make('blue', 'Blue', 'linear', ramp(['#dcecf7', '#5fa3d0', '#08306b'], range)),
    // These colors get steadily lighter, so they are also clear to people who
    // do not see all colors.
    make('contrast', 'High contrast', 'linear',
      ramp(['#00224e', '#434e6c', '#7d7c78', '#bcaf6f', '#fee838'], range)),
  ];
}

// --- Copies for the editor --------------------------------------------------

/** How much two tables differ at one index. */
function difference(a, b, index) {
  let sum = 0;
  for (let i = index * 4; i < index * 4 + 4; i++) sum += Math.abs(a[i] - b[i]);
  return sum;
}

/**
 * A smooth copy with a few handles, easy to edit.
 *
 * Start with the two ends. Then add a handle where the copy differs most from
 * the original, until the copy is equal or has 8 handles.
 */
export function editableCopy(palette, entries) {
  const { first, last } = dataRange(entries);
  const wanted = tableFor(palette, entries);
  const stopAt = (index) => ({ index, color: toHex(wanted.slice(index * 4, index * 4 + 4)) });

  const copy = {
    version: 1,
    name: `Copy of ${palette.name}`.slice(0, 60),
    product: palette.product,
    mode: 'linear',
    stops: first === last ? [stopAt(first)] : [stopAt(first), stopAt(last)],
  };
  for (;;) {
    const table = tableFor(copy, entries);
    let worst = first;
    for (let index = first; index <= last; index++) {
      if (difference(table, wanted, index) > difference(table, wanted, worst)) worst = index;
    }
    const approximate = difference(table, wanted, worst) > 0;
    if (!approximate || copy.stops.length === MAX_HANDLES) return { palette: copy, approximate };
    copy.stops = addStop(copy.stops, worst, stopAt(worst).color);
  }
}

/** A step copy with every published color, or null if there are too many. */
export function exactCopy(entries, product) {
  const stops = publishedStops(entries);
  if (stops.length > MAX_EXACT_STEPS) return null;
  return { version: 1, name: 'Copy of Published', product, mode: 'step', stops };
}

// --- Changes to the stops. Each function returns a new list. ----------------

export function addStop(stops, index, color) {
  if (stops.some((stop) => stop.index === index)) return stops;
  return [...stops, { index, color }].sort((a, b) => a.index - b.index);
}

/** Move a stop. It cannot pass its neighbors or leave the data range. */
export function moveStop(stops, i, index, { first, last }) {
  const low = i > 0 ? stops[i - 1].index + 1 : first;
  const high = i < stops.length - 1 ? stops[i + 1].index - 1 : last;
  const place = Math.max(low, Math.min(high, index));
  return stops.map((stop, n) => (n === i ? { ...stop, index: place } : stop));
}

export function removeStop(stops, i) {
  return stops.length > 1 ? stops.filter((_, n) => n !== i) : stops;
}

// --- Import and the server --------------------------------------------------

/** Check an imported palette. Returns a sentence for the user, or null. */
export function checkImport(data, product, entries) {
  if (data?.version !== 1 || !Array.isArray(data.stops) || !data.stops.length) {
    return 'This file is not a palette from this app.';
  }
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 60) {
    return 'The palette name must have 1 to 60 characters.';
  }
  if (data.mode !== 'step' && data.mode !== 'linear') {
    return 'The palette mode must be "step" or "linear".';
  }
  if (data.product !== product) {
    return `This palette is for the product ${data.product}, not for ${product}.`;
  }
  const { first, last } = dataRange(entries);
  let previous = 0;
  for (const stop of data.stops) {
    if (!Number.isInteger(stop?.index) || stop.index < first || stop.index > last) {
      return `Index ${stop?.index} is not in the data range of this product, ${first} to ${last}.`;
    }
    if (stop.index <= previous) return 'The stops must be in order, with no index twice.';
    if (!COLOR.test(stop.color)) return `The color at index ${stop.index} must look like #rrggbbaa.`;
    previous = stop.index;
  }
  return null;
}

export async function listPalettes() {
  return (await fetchJson('/api/palettes')).palettes;
}

/** The parts of a palette that belong in a file. */
export function withoutId({ version, name, product, mode, stops }) {
  return { version, name, product, mode, stops };
}

/** Palettes on the server have a long id. Built-in ones have a name. */
export function isSaved(palette) {
  return /^[0-9a-f]{32}$/.test(palette.id ?? '');
}

/** Save a palette. One without an id is new, and the server gives it an id. */
export function savePalette(palette) {
  return fetchJson(palette.id ? `/api/palettes/${palette.id}` : '/api/palettes', {
    method: palette.id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(withoutId(palette)),
  });
}

export function deletePalette(id) {
  return fetchJson(`/api/palettes/${id}`, { method: 'DELETE' });
}
