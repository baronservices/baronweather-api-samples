// Connect the parts. Each API task has its own file:
//
//   instances.js      which times have data
//   tms.js            static view: tiles
//   wms-animation.js  animation: one image for each time
//   recolor.js        grayscale indexes to colors
//   palettes.js       palette rules, and palettes saved on the server
//   point-query.js    the value at one place
//   basemap.js        the map below the weather
//
// The browser asks only this app's server. The server signs each request, so
// no key or signature is in the browser.

import { fetchJson } from './api.js';
import { createMap, setBasemap } from './basemap.js';
import { createCalendar } from './calendar.js';
import { getInstance, getPeriod } from './instances.js';
import { builtIns, listPalettes, publishedTable, tableFor } from './palettes.js';
import { formatLocal, loopStart } from './time.js';
import { createTimeBar } from './time-bar.js';
import { registerIndexTiles, removeTms, repaintTms, showTms } from './tms.js';
import { createAnimation } from './wms-animation.js';

const $ = (id) => document.getElementById(id);

const state = {
  product: null, // One entry of `products` in /api/config.
  grayscale: false,
  view: 'static', // Or 'animation'.
  start: null, // The selected start time in UTC. null means Latest.
  at: null, // After an animation, Static shows this time.
  hours: 1,
  time: null, // Static: the instance on the map.
  times: [], // Animation: every instance in the period.
  entries: null, // The published color table of the product.
  palette: null, // The palette for Grayscale.
  savedPalettes: [],
};

let map;
let animation;
let timeBar;
let calendar;
let table = null; // The colors on the map now. See palettes.js.
let styleReady = false;
let failureShown = false;

// Each refresh gets a number. If the user changes something during a request,
// the number is old, and the late reply is not used.
let generation = 0;

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

// --- Get and draw the weather -----------------------------------------------

const legends = new Map();

/** The published color table. Null if the product has none. */
async function getEntries({ product, config }) {
  if (!legends.has(product)) {
    const legend = await fetchJson(`/api/legend/${product}/${config}`);
    legends.set(product, legend.palettes[0].entries);
  }
  return legends.get(product);
}

/** Find the time or times to show, then draw them. */
async function refresh({ play = false } = {}) {
  const mine = ++generation;
  const { product, view, start, at, hours } = state;
  animation.destroy();
  removeTms(map);
  state.time = null;
  state.times = [];
  // This can change the height of the map. Do it before the frames load.
  timeBar.clear(view);
  setStatus('Loading');

  try {
    const entries = await getEntries(product);
    if (mine !== generation) return;
    if (state.entries !== entries) {
      state.entries = entries;
      state.palette = builtIns(product.product, entries)[0];
      showPalettes();
    }
    updateTable();

    if (view === 'static') {
      const time = await getInstance(product, at ?? start);
      if (mine !== generation) return;
      state.time = time;
    } else {
      const from = start ?? loopStart(await getInstance(product), hours);
      const times = await getPeriod(product, from, hours);
      if (mine !== generation) return;
      if (!times.length) throw new Error('No data for this time.');
      state.times = times;
    }
    setStatus('');
    draw();
    if (play) animation.play();
  } catch (error) {
    if (mine === generation) setStatus(error.message, true);
  }
}

/** Draw the present time or times. The map style must be ready. */
function draw(startIndex = 0) {
  failureShown = false;
  if (!styleReady) return;
  const { product: { product, config }, grayscale, time, times } = state;
  if (state.view === 'static' && time) {
    showTms(map, { product, config, time, grayscale });
    timeBar.showStatic(time);
  } else if (times.length) {
    animation.load({ product, config, times, grayscale, startIndex });
  }
}

/** Calculate the colors again, and show them. */
function updateTable() {
  const { grayscale, palette, entries } = state;
  table = grayscale ? tableFor(palette, entries) : publishedTable(entries);
}

function repaint() {
  updateTable();
  if (state.view === 'static') repaintTms(map);
  else animation.repaint();
}

function onAnimation(frames) {
  timeBar.showAnimation(frames);
  if (frames.failed === frames.states.length) {
    setStatus('No frame could be loaded.', true);
  } else if (frames.crossesAntimeridian) {
    setStatus('This view crosses 180 degrees. One WMS image cannot show both sides. The Static view shows them.');
  } else {
    setStatus('');
  }
}

// --- Controls ---------------------------------------------------------------

/** Fill an element with radio buttons. CSS shows them as tabs or segments. */
function addRadios(container, options, selected, onChange) {
  container.replaceChildren(...options.map(([value, text]) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    Object.assign(input, { type: 'radio', name: container.id, value, checked: value === selected });
    input.onchange = () => onChange(value);
    label.append(input, text);
    return label;
  }));
}

function selectRadio(container, value) {
  for (const input of container.querySelectorAll('input')) input.checked = input.value === value;
}

function selectProduct(entry) {
  state.product = entry;
  refresh();
}

function selectVersion(grayscale) {
  state.grayscale = grayscale;
  $('palette-field').hidden = !grayscale;
  if (!state.entries) return;
  updateTable();
  // Keep the frame and the playback.
  const playing = animation.isPlaying();
  draw(animation.currentIndex());
  if (playing) animation.play();
}

function selectView(view, options) {
  if (view === 'static') state.at = animation.currentTime();
  state.view = view;
  selectRadio($('view'), view);
  $('lapse-field').hidden = view === 'static';
  refresh(options);
}

/** `start` is a UTC time, or null for Latest. */
function selectStart(start) {
  state.start = start;
  state.at = null;
  showStart();
  refresh();
}

function showStart() {
  $('start-time').textContent = state.start ? formatLocal(state.start) : 'Latest';
  $('latest').hidden = !state.start;
  calendar.set(state.start ?? new Date().toISOString());
}

function showPalettes() {
  const { product: { product }, entries, palette, savedPalettes } = state;
  const group = (label, list) => {
    const element = document.createElement('optgroup');
    element.label = label;
    element.append(...list.map((p) => new Option(p.name, p.id, false, p.id === palette.id)));
    return element;
  };
  const saved = savedPalettes.filter((p) => p.product === product);
  $('palette').replaceChildren(group('Built-in', builtIns(product, entries)));
  if (saved.length) $('palette').append(group('Saved', saved));
}

function selectPalette(id) {
  const { product: { product }, entries, savedPalettes } = state;
  state.palette = [...builtIns(product, entries), ...savedPalettes].find((p) => p.id === id);
  repaint();
}

// --- Start ------------------------------------------------------------------

async function start() {
  const config = await fetchJson('/api/config');
  [state.product] = config.products;

  addRadios($('products'), config.products.map((p) => [p.product, p.label]), state.product.product,
    (code) => selectProduct(config.products.find((p) => p.product === code)));
  addRadios($('version'), [['standard', 'Standard'], ['grayscale', 'Grayscale']], 'standard',
    (value) => selectVersion(value === 'grayscale'));
  addRadios($('view'), [['static', 'Static'], ['animation', 'Animation']], 'static', selectView);
  for (let h = 1; h <= 12; h++) $('lapse').add(new Option(h === 1 ? '1 hour' : `${h} hours`, h));

  timeBar = createTimeBar($('timebar'), {
    onPlay: () => {
      if (state.view === 'static') selectView('animation', { play: true });
      else if (animation.isPlaying()) animation.pause();
      else animation.play();
    },
    onStep: (delta) => animation.step(delta),
    onSeek: (index) => animation.seek(index),
    onSpeed: (fps) => animation.setSpeed(fps),
  });
  calendar = createCalendar($('start-time'), $('calendar'), { onSelect: selectStart });

  if (!config.credentials) {
    setStatus(config.setupMessage, true);
    return; // The basemap needs the credentials too.
  }

  map = createMap('map', $('basemap').value, config);
  animation = createAnimation(map, { getTable: () => table, onChange: onAnimation });
  registerIndexTiles(() => table);

  $('basemap').onchange = (event) => {
    styleReady = false;
    setBasemap(map, event.target.value);
  };
  // A new style has no weather layer, so add it again.
  map.on('style.load', () => {
    styleReady = true;
    if (animation.currentTime()) animation.attach();
    else draw();
  });
  map.on('error', ({ error, sourceId }) => {
    console.error('Map error:', error?.message);
    if (failureShown) return;
    failureShown = true;
    setStatus(sourceId === 'weather'
      ? 'Some weather tiles did not load. Your key must include this product.'
      : 'Some of the basemap did not load.', true);
  });

  $('latest').onclick = () => selectStart(null);
  $('lapse').onchange = (event) => {
    state.hours = Number(event.target.value);
    refresh();
  };
  $('palette').onchange = (event) => selectPalette(event.target.value);

  showStart();
  listPalettes().then((list) => {
    state.savedPalettes = list;
    if (state.entries) showPalettes();
  }).catch((error) => setStatus(error.message, true));
  refresh();
}

start().catch((error) => setStatus(`The app did not start: ${error.message}`, true));
