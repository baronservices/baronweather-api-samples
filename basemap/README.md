# basemap

Shows the Baron vector basemap on a MapLibre map, with a Light, Dark and Satellite switch.
Nothing else. Local demonstration only.

## Run

You need Node.js 20.12+ and a Baron access key and secret. There are no packages to install.

```
cp env.example .env     # then write your key and secret in .env
npm start
```

Open http://localhost:8788/.

## How it works

| File | Purpose |
|---|---|
| `index.html` | The map. `transformRequest` sends each `cdnmaps.velocityweather.com` request to `/basemap/...` |
| `server.js` | Serves the page. Signs each `/basemap/...` request and gets the file from Baron. Holds the secret |

The styles are at `https://cdnmaps.velocityweather.com/styles/{light,dark,satellite}/style.json`.
Keep the attribution on the map.
