// Static view: TMS tiles.
//
// TMS gives small, fixed tiles. It is the best choice for one time, because
// tiles load quickly and the server and the browser can cache them.
//
// In Grayscale, MapLibre asks our own function for each tile. The function
// gets the index tile, changes the indexes to colors, and returns the result.

import { weatherBeforeId } from './basemap.js';
import { decodeIndexes, recolor } from './recolor.js';

const ID = 'weather';
const PROTOCOL = 'index';
const MAX_TILES = 300;

// Decoded index tiles. A palette change uses them again, with no request.
const tiles = new Map();
let current = null;
let version = 0;
let changed = false;

function indexTile(url) {
  let tile = tiles.get(url);
  if (!tile) {
    tile = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`Tile request failed with ${response.status}.`);
      return response.blob();
    }).then(decodeIndexes);
    tile.catch(() => tiles.delete(url));
  }
  // Put it last, so that the first tile in the map is the oldest.
  tiles.delete(url);
  tiles.set(url, tile);
  if (tiles.size > MAX_TILES) tiles.delete(tiles.keys().next().value);
  return tile;
}

/** Tell MapLibre how to load index:// tiles. `getTable` gives the colors. */
export function registerIndexTiles(getTable) {
  maplibregl.addProtocol(PROTOCOL, async ({ url }) => {
    const path = url.slice(PROTOCOL.length + 2).split('&v=')[0];
    const { indexes, width, height } = await indexTile(path);
    const image = new ImageData(width, height);
    recolor(indexes, getTable(), image.data);
    return { data: await createImageBitmap(image) };
  });
}

function tileUrl({ product, config, time, grayscale }) {
  const path = `/api/tms/${product}/${config}/${encodeURIComponent(time)}/{z}/{x}/{y}.png`;
  // MapLibre keeps the colored tiles. A new number makes it ask again.
  return grayscale
    ? `${PROTOCOL}:/${path}?grayscale=1&v=${version}`
    : `${location.origin}${path}`;
}

export function showTms(map, request) {
  removeTms(map);
  current = request;
  map.addSource(ID, {
    type: 'raster',
    tiles: [tileUrl(request)],
    tileSize: 256,
    scheme: 'tms', // Baron counts tile rows from the bottom.
  });
  map.addLayer(
    { id: ID, type: 'raster', source: ID, paint: { 'raster-fade-duration': 0 } },
    weatherBeforeId(map));
}

/** Show the present palette. Waits for the previous change to finish. */
export function repaintTms(map) {
  changed = true;
  const apply = () => {
    if (!changed || !current?.grayscale || !map.getSource(ID)) return;
    if (!map.isSourceLoaded(ID)) {
      map.once('idle', apply);
      return;
    }
    changed = false;
    version += 1;
    map.getSource(ID).setTiles([tileUrl(current)]);
  };
  apply();
}

export function removeTms(map) {
  current = null;
  if (map.getLayer(ID)) map.removeLayer(ID);
  if (map.getSource(ID)) map.removeSource(ID);
}
