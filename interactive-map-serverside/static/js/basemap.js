// The Baron basemap. ../../../basemap has the smallest possible example.

const CDN = 'https://cdnmaps.velocityweather.com/';
const styleUrl = (name) => `${CDN}styles/${name}/style.json`;

export function createMap(container, style, { center, zoom }) {
  // Arabic and Hebrew labels need this plugin. MapLibre loads it when it
  // first meets one.
  maplibregl.setRTLTextPlugin(
    'https://cdn.jsdelivr.net/npm/@mapbox/mapbox-gl-rtl-text@0.2.3/mapbox-gl-rtl-text.min.js', true);

  const map = new maplibregl.Map({
    container,
    style: styleUrl(style),
    center,
    zoom,
    // A WMS image is a rectangle with north at the top, so do not turn the map.
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: { customAttribution: '&copy; Baron Weather' },
    // Send every basemap request through this app's server, which signs it.
    transformRequest: (url) =>
      url.startsWith(CDN) ? { url: `${location.origin}/basemap/${url.slice(CDN.length)}` } : undefined,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }));

  // The ocean is cut at 180 degrees, and the styles draw that cut as a line.
  // Hide the ocean outline and the water offset that show it.
  map.on('style.load', () => {
    for (const layer of map.getStyle().layers) {
      if (layer['source-layer'] !== 'water') continue;
      if (layer.type === 'line' && JSON.stringify(layer.filter ?? '').includes('"ocean"')) {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
      }
      if (layer.type === 'fill') map.setPaintProperty(layer.id, 'fill-translate', [0, 0]);
    }
  });
  return map;
}

/** Change the style. This removes the weather layer. Add it on style.load. */
export function setBasemap(map, style) {
  // diff: false loads the whole style again, so style.load always runs.
  map.setStyle(styleUrl(style), { diff: false });
}

/** Weather goes below the first label layer, so that labels stay readable. */
export function weatherBeforeId(map) {
  return map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id;
}
