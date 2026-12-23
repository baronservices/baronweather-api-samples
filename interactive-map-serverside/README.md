# Baron API Map Sample — Server-Side

This sample shows API programmers how to do common tasks with the
[Baron Weather](https://www.baronweather.com/) API. A FastAPI server holds the credentials and signs
each request. The browser talks only to `localhost:8000`, and never gets the key, the secret, or a
signature.

Compare it with [`../interactive-map`](../interactive-map), which signs in the browser.

| Task | Read this file |
|---|---|
| Sign a request | `baron.py` |
| Find the times that have data, now or in the past | `instances.py`, `static/js/instances.js` |
| Show one time with TMS tiles | `static/js/tms.js` |
| Animate a period with WMS images | `static/js/wms-animation.js`, `static/js/playback.js` |
| Calculate a WMS request for a map view | `static/js/geometry.js` |
| Get grayscale data and use your own colors | `static/js/recolor.js`, `static/js/palettes.js` |
| Get the value at one place | `static/js/point-query.js` |
| Use the Baron basemap | `static/js/basemap.js` |

## Setup

You need **Python 3.10 or newer**. Run each command from `interactive-map-serverside/`.

```bash
cp env.example .env      # then fill in your key and secret
./run.sh
```

Open <http://localhost:8000/>. Press `Ctrl-C` to stop the server.

Without a `.env` file, the page opens and shows a setup message. The map is empty, because the
basemap also needs the credentials.

## Use the app

- **Product:** select one of the four tabs. One product shows at a time.
- **Version:** Standard shows the image with the published colors. Grayscale gets the data as pixel
  indexes, and the browser adds the colors.
- **Palette:** in Grayscale, select a palette, or select **Edit** to make your own. Click a color
  handle to change its color with a color wheel or RGB values. Drag a handle to move it, or click the
  gradient to add a color. The app calculates the colors between them.
- **Start time:** select a date and time, for example 3 or 6 months ago. **Get latest** gets the
  newest data.
- **View:** Static uses TMS. Animation uses WMS, and plays every instance in the lapse length, from 1
  to 12 hours. Select **Play** to start.
- **Point query** and **Legend:** turn these map tools on or off. Drag the legend by its title.
  To query with the keyboard, move the map with the arrow keys, then press Enter.

## Security

The secret stays in the server process. Only `static/` is served, so the browser cannot get `.env`.
The server answers only requests for `localhost:8000` and `127.0.0.1:8000`, and it does not write
signed URLs to its log.

The app has no TLS, no user accounts, and no rate limit. It is a demonstration for your own computer,
not a deployment. Everyone who uses the same server shares the saved palettes.

## Products

| Label | Code | Point query |
|---|---|---|
| North American Radar | `north-american-radar` | Value in dBZ |
| GOES East Full Disk IR | `goes-east-fulldisk-hires-ir` | Pixel index |
| GLM Lightning Heat Map, 5 min | `glm-lightning-heatmap-5min` | Pixel index |
| Rapid Analysis, CONUS Visibility | `C42-0x080C-0` | Value in km |

All use the `Standard-Mercator` config. The list is in one place, `main.py`. Your key must include a
product to show it.

## Server routes

| Route | Returns |
|---|---|
| `GET /api/config` | Products, default view, and whether credentials are loaded |
| `GET /api/instance/{product}/{config}?at=` | The newest time, or the newest one in the 60 minutes before `at` |
| `GET /api/instances/{product}/{config}?start=&hours=` | Every time in a period, oldest first |
| `GET /api/tms/{product}/{config}/{time}/{z}/{x}/{y}.png?grayscale=` | One tile |
| `GET /api/wms/{product}/{config}?time=&bbox=&width=&height=&grayscale=` | One image |
| `GET /api/legend/{product}/{config}` | The published color table |
| `GET /api/point/{product}/{config}/{time}?lat=&lon=` | `{"value": 35, "units": "dBZ"}` |
| `GET /basemap/{path}` | A basemap file |
| `GET`, `POST /api/palettes`, and `PUT`, `DELETE /api/palettes/{id}` | Saved palettes |
| `GET /health` | `{"status": "ok", "credentials": true}` |

The server keeps tiles and legends in memory for 60 seconds. It does not keep WMS images, because
almost every map view is different.

## API notes

### Signing

```
ts      = floor(unix seconds)
to_sign = "<key>:<ts>"
sig     = urlsafe_base64(HMAC_SHA1(secret, to_sign))
query   = "ts=<ts>&sig=<sig>"
```

A signature is valid for about 15 minutes, so the clock of your computer must be correct. Give the
signature to httpx as it is. httpx changes the `=` at its end to `%3D`. If you do that first, the
result is `%253D`, and the API returns 403.

### Instances

```
GET /v1/{key}/meta/tiles/product-instances/{product}/{config}.json?page_size=100&older_than={time}
→ [{"time":"2026-08-11T16:20:38Z","created":"2026-08-11T16:21:59Z"}, ...]
```

- The newest instance is first. One request gives at most 100.
- To go back in time, send the oldest time that you have as `older_than`.
- `older_than` is exclusive. To include a time, add one second to it.
- The same tile, image, and point requests work for old instances. Each product keeps a different
  length of history.

### TMS

```
/v1/{key}/tms/1.0.0/{product}+{config}+{time}/{z}/{x}/{y}.png
```

The time is necessary. Tile rows start at the bottom, so a MapLibre source needs `scheme: 'tms'`. The
`+` and `:` characters do not need encoding.

### WMS

```
/v1/{key}/wms/{product}/{config}
  ?service=WMS&version=1.3.0&request=GetMap&crs=EPSG:3857
  &bbox={minx},{miny},{maxx},{maxy}&width={w}&height={h}
  &format=image/png&transparent=true&layers={instance time}
```

- `layers` is the instance time, not the product code.
- `version` must be `1.3.0`, and `crs` must be `EPSG:3857`.
- `width` and `height` can be at most 3000.
- The shape of the image must match the shape of the `bbox`. If it does not, the image is stretched.
  `viewGeometry()` calculates both from the same numbers.

### Grayscale

Add `grayscale=1` to a TMS or WMS request. Each pixel is then an index, 0 to 255, into the color table
of the product:

```
https://static.velocityweather.com/legends/{product}/{config}/geotiff_legend.json
→ {"palettes": [{"entries": [{"color": "#00000000", "value": "Undefined"}, ..., {"color": "#077518ff", "value": "31 dBZ"}, ...]}]}
```

- Entry N is the color of pixel value N. This request needs no signature.
- An entry with alpha 0 means no data. Some products have no values, only "Undefined".
- Use `geotiff_legend.json` for this, not `legend.json`. `legend.json` has no entries for the
  transparent values, so its positions are different.
- Change the indexes to colors at the original image size. If you scale the image first, the browser
  mixes the indexes, and the result is wrong data.

### Point query

```
GET /v1/{key}/point/{product}/{config}/{time}.json?lat={lat}&lon={lon}
→ {"value": 35, "units": "dBZ"}
```

Where there is no data, the reply has no `value`. It is `{}` or `{"text": "Undefined"}`.

The time must be a real instance time. For the IR and lightning products, this sample gets a grayscale
WMS image of 1 x 1 pixel, and shows the index. An index is not a physical value.

When you zoom out, one map pixel covers a large area. The point value can then be different from the
color of that pixel.

### Basemap

The basemap host, `cdnmaps.velocityweather.com`, uses the same signature, but in the request headers
`X-VW-key`, `X-VW-sig`, and `X-VW-ts`. [`../basemap`](../basemap) is the smallest example.

## Palette files

Saved palettes are JSON files in `palettes/`, which Git ignores. Import and Export use the same format:

```json
{
  "version": 1,
  "name": "My radar",
  "product": "north-american-radar",
  "mode": "linear",
  "stops": [
    { "index": 67, "color": "#01f3f7ff" },
    { "index": 255, "color": "#ffffffff" }
  ]
}
```

`linear` blends the colors between stops. `step` keeps a color until the next stop. A palette belongs
to one product, because an index has a different meaning in each product.

## Tests

```bash
source venv/bin/activate     # run.sh makes this
pytest
mypy
node --test tests/js/
```

The tests use no network and no credentials. `mypy` checks the types in the Python
code. Only the last command needs Node.js, in a recent version. The app itself does not use Node.js.

## Limits

- One WMS image cannot cross 180 degrees. In Animation, the app shows the larger part of such a view
  and a message. Static shows both sides.
- If a frame does not load, the app tries again up to 3 times, after 0.5, 1, and 2 seconds. It does
  not send a refused request (4xx) again, except 408 and 429. Playback skips a frame that still
  fails.
- An animation uses one map view. After you move the map, the frames load again.
- A long period has many frames. For example, 12 hours of lightning has about 720.
