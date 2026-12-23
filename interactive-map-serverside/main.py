"""FastAPI server for the Baron Weather map.

The browser talks only to this server. This server talks to Baron. That one
sentence is the whole difference from ../interactive-map, where the browser
holds the key and the secret and signs for itself.

This module computes no signature — it asks baron.py for URLs and parameters
and forwards the bytes. Keeping that boundary is what makes the two apps
readable side by side.
"""

import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

import baron
import instances
import palettes
from cache import TTLCache

logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")

# Our own logger is the only one turned up to INFO.
#
# basicConfig configures the ROOT logger, and httpx logs every request it makes
# at INFO — including the full signed URL. That URL carries the API key in its
# path and a live signature in its query, so setting the root level to INFO
# writes both to stdout on every proxied tile: hundreds of times a minute while
# panning, into journald, docker logs, and CI output, with the signature
# replayable for about 15 minutes.
#
# That would hand away through the log exactly what this app exists to keep out
# of the browser. Turning httpx down explicitly as well, so that raising the
# root level later cannot quietly re-open it.
log = logging.getLogger("baron-map")
log.setLevel(logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

# Products live here and nowhere else. The page builds its tabs from
# /api/config, so adding a product is a change in one place.
# "pointQuery" says if the API answers point queries for the product.
PRODUCTS = [
    {
        "label": "North American Radar",
        "product": "north-american-radar",
        "config": "Standard-Mercator",
        "pointQuery": True,
    },
    {
        "label": "GOES East Full Disk IR",
        "product": "goes-east-fulldisk-hires-ir",
        "config": "Standard-Mercator",
        "pointQuery": False,
    },
    {
        "label": "GLM Lightning Heat Map, 5 min",
        "product": "glm-lightning-heatmap-5min",
        "config": "Standard-Mercator",
        "pointQuery": False,
    },
    {
        "label": "Rapid Analysis, CONUS Visibility",
        "product": "C42-0x080C-0",
        "config": "Standard-Mercator",
        "pointQuery": True,
    },
]

# The API accepts only "0" or "1" for WMS, so the routes accept the same.
# With "1", each pixel is an index into the product's color table.
Grayscale = Literal["0", "1"]

DEFAULT_CENTER = [-90, 30]
DEFAULT_ZOOM = 3

SETUP_MESSAGE = (
    "No credentials. Copy env.example to .env in interactive-map-serverside/ "
    "and fill in your Baron key and secret."
)

# Shared by the TMS and legend routes. WMS is deliberately excluded: a GetMap
# image is built for one arbitrary viewport and is essentially never requested
# twice, so caching it would spend memory for nothing.
tile_cache = TTLCache(ttl=60, maxsize=500)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Hold one httpx client for the process, so connections are pooled.

    The reference app this is modelled on used a ThreadPoolExecutor, a
    per-host Semaphore map, and an atexit hook to manage concurrency. Async
    handlers make all three unnecessary.
    """
    if baron.load_credentials():
        log.info("Baron credentials loaded")
    else:
        # A warning, not a crash. The server still serves the page, and
        # /api/config tells the browser to show the setup text.
        log.warning(SETUP_MESSAGE)

    app.state.client = httpx.AsyncClient(timeout=10.0)
    yield
    await app.state.client.aclose()


app = FastAPI(title="Baron Weather — Server-Side Map", lifespan=lifespan)

# This server spends your key, so it answers only its own address. Without
# this check, another website could use it through DNS rebinding.
ALLOWED_HOSTS = {"localhost:8000", "127.0.0.1:8000"}


@app.middleware("http")
async def check_host(request: Request, call_next):
    """Refuse a request that is not addressed to this server."""
    if request.headers.get("host") not in ALLOWED_HOSTS:
        return PlainTextResponse("This server answers only localhost:8000.", 403)
    return await call_next(request)


def find_product(product: str, config: str) -> dict | None:
    """Look up a product/config pair in PRODUCTS.

    Routes validate against this list so an unknown product/config pair
    cannot be turned into an arbitrary upstream request signed with our key.
    It says nothing about the other path segments: the instance `time` is
    caller-controlled too and is checked separately, with
    baron.valid_instance_time, right after this lookup in each route.
    """
    for entry in PRODUCTS:
        if entry["product"] == product and entry["config"] == config:
            return entry
    return None


def require_credentials() -> None:
    """Raise 503 with the setup text when no credentials are loaded.

    Answering 503 rather than letting the request fail upstream means a
    missing .env reads as a missing .env, not as a network fault.
    """
    if not baron.configured():
        raise HTTPException(status_code=503, detail=SETUP_MESSAGE)


@app.get("/health")
async def health() -> dict:
    """Liveness, plus whether the server can sign anything."""
    return {"status": "ok", "credentials": baron.configured()}


@app.get("/api/config")
async def config() -> JSONResponse:
    """Client configuration.

    Carries no key, no secret, and no signature — by design. Compare
    ../interactive-map, where the browser fetches .env itself.
    """
    return JSONResponse(
        {
            "products": PRODUCTS,
            "center": DEFAULT_CENTER,
            "zoom": DEFAULT_ZOOM,
            "credentials": baron.configured(),
            "setupMessage": SETUP_MESSAGE,
        }
    )


# The three real causes of a 401 or 403 from the signing endpoint. Listing
# them beats "unauthorized", which sends people to check the one thing —
# the key string — that is usually right.
AUTH_FAILURE_MESSAGE = (
    "Baron rejected the credentials. Three things cause this: the key is not "
    "entitled to this product, the secret is wrong or malformed, or this "
    "machine's clock is more than about 15 minutes out, which makes every "
    "signature look expired."
)


async def fetch_upstream(
    client: httpx.AsyncClient, url: str, params: dict, headers: dict | None = None
) -> httpx.Response:
    """GET an upstream URL, turning transport failures into HTTP errors.

    Timeouts and connection errors become 504 naming the host, so a reader of
    the panel can tell "the network is down" from "Baron said no".
    """
    try:
        return await client.get(url, params=params, headers=headers)
    except httpx.TimeoutException:
        raise HTTPException(
            status_code=504,
            detail=f"{httpx.URL(url).host} did not answer within 10 seconds.",
        )
    except httpx.RequestError:
        # The exception text can contain the signed URL, so do not repeat it.
        raise HTTPException(
            status_code=504,
            detail=f"Could not reach {httpx.URL(url).host}.",
        )


def log_upstream(route: str, response: httpx.Response, category: str) -> None:
    """Log an upstream problem without its body or its URL.

    An error body can repeat the signed URL, which contains the key and a
    signature that is valid for about 15 minutes. Log only safe facts.
    """
    log.warning(
        "%s: %s (status %s, content-type %r)",
        route,
        category,
        response.status_code,
        response.headers.get("content-type", ""),
    )


def looks_like_image(response: httpx.Response) -> bool:
    """True when a 200 upstream response is actually an image body.

    Answering an error with HTTP 200 plus an XML ServiceExceptionReport is
    the OGC convention, and an HTML error page or a zero-byte body have also
    been seen in the wild. All three would otherwise be cached for the full
    TTL and re-served to every browser labelled image/png, so 200 alone is
    not enough to trust — the content type and a non-empty body both have to
    agree it is actually a picture.
    """
    content_type = response.headers.get("content-type", "")
    return content_type.startswith("image/") and len(response.content) > 0


def image_reply(route: str, response: httpx.Response, headers: dict) -> Response:
    """Turn an upstream image response into the reply for the browser.

    The upstream status passes through, so a 403 still reads as a 403 in the
    browser. An upstream error body never does: the browser gets an empty one.
    """
    if response.status_code != 200:
        log_upstream(route, response, "error status")
        return Response(
            content=b"",
            status_code=response.status_code,
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )
    if not looks_like_image(response):
        log_upstream(route, response, "not an image")
        raise HTTPException(
            status_code=502, detail=f"The {route} reply was not an image."
        )
    return Response(content=response.content, media_type="image/png", headers=headers)


def parse_time(name: str, value: str) -> datetime:
    """Read a UTC time from the browser, or raise 400."""
    try:
        if not baron.valid_instance_time(value):
            raise ValueError
        time = datetime.strptime(value, instances.TIME_FORMAT)
        if not 2000 <= time.year < 2100:
            raise ValueError
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"{name} must be a UTC time, e.g. 2026-08-11T16:20:38Z.",
        )
    return time


def page_fetcher(product: str, config: str) -> instances.FetchPage:
    """Return a function that gets one page of instance times from Baron."""

    async def fetch_page(older_than: str | None) -> list[str]:
        params = {"page_size": instances.PAGE_SIZE, **baron.signed_params()}
        if older_than:
            params["older_than"] = older_than
        response = await fetch_upstream(
            app.state.client, baron.instance_url(product, config), params
        )
        if response.status_code in (401, 403):
            raise HTTPException(status_code=502, detail=AUTH_FAILURE_MESSAGE)
        if response.status_code != 200:
            log_upstream("instance", response, "error status")
            raise HTTPException(
                status_code=502,
                detail=f"Instance lookup failed with {response.status_code}.",
            )
        # A 200 is not proof of a usable list. Check each time.
        try:
            times = [entry["time"] for entry in response.json()]
            if not all(baron.valid_instance_time(time) for time in times):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            log_upstream("instance", response, "unreadable body")
            raise HTTPException(
                status_code=502,
                detail=f"{product} returned an unreadable instance list.",
            )
        return times

    return fetch_page


@app.get("/api/instance/{product}/{config}")
async def instance(product: str, config: str, at: str | None = None) -> dict:
    """The newest instance time, or the newest one at or before `at`."""
    require_credentials()
    if find_product(product, config) is None:
        raise HTTPException(status_code=404, detail=f"Unknown product: {product}")

    when = parse_time("at", at) if at is not None else None
    time = await instances.at_or_before(page_fetcher(product, config), when)
    if time is None and when is None:
        raise HTTPException(
            status_code=502, detail=f"{product} has no published instances."
        )
    if time is None:
        raise HTTPException(status_code=404, detail="No data for this time.")
    return {"time": time}


@app.get("/api/instances/{product}/{config}")
async def period(
    product: str, config: str, start: str, hours: int = Query(ge=1, le=12)
) -> dict:
    """Every instance time from `start` to `hours` later, oldest first.

    These times are the frames of an animation. The list can be empty.
    """
    require_credentials()
    if find_product(product, config) is None:
        raise HTTPException(status_code=404, detail=f"Unknown product: {product}")

    first = parse_time("start", start)
    try:
        times = await instances.in_period(
            page_fetcher(product, config), first, first + timedelta(hours=hours)
        )
    except instances.PageLimitError:
        raise HTTPException(
            status_code=502, detail="This period has too many instances."
        )
    return {"times": times}


@app.get("/api/tms/{product}/{config}/{time}/{z}/{x}/{y}.png")
async def tms_tile(
    product: str,
    config: str,
    time: str,
    z: int,
    x: int,
    y: int,
    grayscale: Grayscale = "0",
) -> Response:
    """One signed, proxied, cached TMS tile.

    z, x, and y pass through untouched, so Baron's bottom-up row order still
    reaches the browser and tms.js still needs scheme: 'tms' on the source.

    The instance time is part of the cache key, so a cached tile can never be
    stale — a new instance simply produces keys nobody has asked for yet.
    """
    require_credentials()
    if find_product(product, config) is None:
        raise HTTPException(status_code=404, detail=f"Unknown product: {product}")
    # `time` is interpolated straight into the signed upstream URL (see
    # baron.tms_url). Unvalidated, a "?" truncates that URL, a "#" swallows
    # the tile path into a fragment, and "../" walks it to a different
    # resource under our key — whose response would then be cached and
    # served as this tile. Reject anything that is not the instance
    # timestamp shape before it ever reaches the URL builder.
    if not baron.valid_instance_time(time):
        raise HTTPException(
            status_code=400,
            detail="time must look like an instance timestamp, e.g. "
            "2026-08-11T16:20:38Z.",
        )

    key = f"tms:{product}:{config}:{time}:{z}:{x}:{y}:{grayscale}"
    cached = tile_cache.get(key)
    if cached is not None:
        return Response(
            content=cached,
            media_type="image/png",
            headers={"Cache-Control": "public, max-age=300", "X-Cache": "HIT"},
        )

    response = await fetch_upstream(
        app.state.client,
        baron.tms_url(product, config, time, z, x, y),
        {"grayscale": grayscale, **baron.signed_params()},
    )

    reply = image_reply(
        "tms",
        response,
        {"Cache-Control": "public, max-age=300", "X-Cache": "MISS"},
    )
    # Keep only a good tile. A cached 403 or 404 would outlive its cause.
    if reply.status_code == 200:
        tile_cache.set(key, response.content)
    return reply


@app.get("/api/wms/{product}/{config}")
async def wms_image(
    product: str,
    config: str,
    time: str,
    bbox: str,
    width: int,
    height: int,
    grayscale: Grayscale = "0",
) -> Response:
    """One signed, proxied WMS GetMap image for the current view.

    Not cached, and not by oversight: WMS serves one image for one arbitrary
    viewport, so the same URL is essentially never requested twice.

    The browser derives height from the bbox aspect ratio, because a bbox whose
    aspect disagrees with width and height still returns HTTP 200 and silently
    distorts the image. There is no upstream error to catch, so the mismatch
    has to be prevented rather than detected.
    """
    require_credentials()
    if find_product(product, config) is None:
        raise HTTPException(status_code=404, detail=f"Unknown product: {product}")
    # See the matching check in tms_tile: `time` becomes the WMS "layers"
    # parameter (see baron.wms_url) and is just as capable of truncating or
    # redirecting the signed upstream request if left unvalidated.
    if not baron.valid_instance_time(time):
        raise HTTPException(
            status_code=400,
            detail="time must look like an instance timestamp, e.g. "
            "2026-08-11T16:20:38Z.",
        )

    if width < 1 or height < 1:
        raise HTTPException(
            status_code=400, detail="width and height must both be at least 1."
        )
    if len(bbox.split(",")) != 4:
        raise HTTPException(
            status_code=400, detail="bbox must be minx,miny,maxx,maxy."
        )

    url, params = baron.wms_url(product, config, time, bbox, width, height)
    params.update(baron.signed_params(), grayscale=grayscale)

    response = await fetch_upstream(app.state.client, url, params)

    return image_reply("wms", response, {"Cache-Control": "no-store"})


@app.get("/api/legend/{product}/{config}")
async def legend(product: str, config: str) -> Response:
    """The product's color table, or 404 when there is none.

    Entry N is the color of grayscale pixel value N. The legend CDN is
    public, so this route signs nothing and needs no credentials. It is
    proxied so that the browser has one origin and shares the tile cache.
    """
    if find_product(product, config) is None:
        raise HTTPException(status_code=404, detail=f"Unknown product: {product}")

    key = f"legend:{product}:{config}"
    cached = tile_cache.get(key)
    if cached is not None:
        return Response(
            content=cached,
            media_type="application/json",
            headers={"Cache-Control": "public, max-age=300", "X-Cache": "HIT"},
        )

    # No signed_params(): this host does not authenticate, and signing it
    # would imply to a reader that it does.
    response = await fetch_upstream(
        app.state.client, baron.legend_url(product, config), {}
    )

    if response.status_code in (403, 404):
        # The bucket denies ListBucket, so absent and forbidden look the same
        # from outside. Both mean the same thing to the client: no legend.
        raise HTTPException(
            status_code=404, detail="No legend published for this product."
        )
    if response.status_code != 200:
        # A 500 is an outage, not an absence. Keep them distinguishable.
        log_upstream("legend", response, "error status")
        raise HTTPException(
            status_code=502,
            detail=f"Legend fetch failed with {response.status_code}.",
        )

    # A 200 is not proof of a legend. Check the shape before it is cached.
    try:
        usable = bool(response.json()["palettes"][0]["entries"])
    except (ValueError, KeyError, TypeError, IndexError):
        usable = False
    if not usable:
        log_upstream("legend", response, "unreadable body")
        raise HTTPException(status_code=502, detail="The legend was not readable.")

    tile_cache.set(key, response.content)
    return Response(
        content=response.content,
        media_type="application/json",
        headers={"Cache-Control": "public, max-age=300", "X-Cache": "MISS"},
    )


@app.get("/api/point/{product}/{config}/{time}")
async def point(
    product: str,
    config: str,
    time: str,
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
) -> dict:
    """The data value at one place. A null value means no data there."""
    require_credentials()
    entry = find_product(product, config)
    if entry is None or not entry["pointQuery"]:
        raise HTTPException(status_code=404, detail=f"No point query for: {product}")
    parse_time("time", time)

    response = await fetch_upstream(
        app.state.client,
        baron.point_url(product, config, time),
        {"lat": lat, "lon": lon, **baron.signed_params()},
    )
    if response.status_code in (401, 403):
        raise HTTPException(status_code=502, detail=AUTH_FAILURE_MESSAGE)
    if response.status_code != 200:
        log_upstream("point", response, "error status")
        raise HTTPException(
            status_code=502,
            detail=f"Point query failed with {response.status_code}.",
        )
    try:
        body = response.json()
        return {"value": body.get("value"), "units": body.get("units")}
    except (ValueError, AttributeError):
        log_upstream("point", response, "unreadable body")
        raise HTTPException(status_code=502, detail="The point value was not readable.")


MAX_PALETTE_BYTES = 64 * 1024


async def read_palette(request: Request) -> palettes.Palette:
    """Read and check the palette in a request body.

    FastAPI can do this for a parameter of type Palette. This function also
    limits the size, and gives an error as one sentence that the page shows.
    """
    # Another website can send a form or plain text to this server without a
    # browser check, but not JSON. So accept only JSON.
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(status_code=415, detail="Send the palette as JSON.")
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_PALETTE_BYTES:
            raise HTTPException(status_code=413, detail="The palette is too large.")
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        raise HTTPException(status_code=400, detail="The body is not valid JSON.")
    try:
        palette = palettes.Palette.model_validate(data)
    except ValidationError as error:
        # Name the field and the rule, for example "stops.0.index: Input ...".
        first = error.errors()[0]
        field = ".".join(str(part) for part in first["loc"])
        detail = f"{field}: {first['msg']}" if field else first["msg"]
        raise HTTPException(status_code=400, detail=detail)
    if palette.product not in {entry["product"] for entry in PRODUCTS}:
        raise HTTPException(status_code=400, detail="Unknown product.")
    return palette


CheckedPalette = Annotated[palettes.Palette, Depends(read_palette)]


@app.exception_handler(palettes.StorageError)
async def palette_not_saved(request: Request, error: Exception) -> JSONResponse:
    log.error("A palette file operation failed")
    return JSONResponse({"detail": "The palette could not be saved."}, 500)


@app.get("/api/palettes")
def list_palettes() -> dict[str, list[palettes.SavedPalette]]:
    """Every palette saved on this server."""
    return {"palettes": palettes.list_all()}


@app.post("/api/palettes", status_code=201)
def create_palette(palette: CheckedPalette) -> palettes.SavedPalette:
    """Save a new palette. The server makes the id."""
    return palettes.create(palette)


@app.put("/api/palettes/{palette_id}")
def replace_palette(palette_id: str, palette: CheckedPalette) -> palettes.SavedPalette:
    """Replace a saved palette."""
    try:
        return palettes.replace(palette_id, palette)
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown palette.")


@app.delete("/api/palettes/{palette_id}", status_code=204)
def delete_palette(palette_id: str) -> None:
    """Delete a saved palette."""
    try:
        palettes.delete(palette_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown palette.")


@app.get("/basemap/{path:path}")
async def basemap(path: str) -> Response:
    """One basemap file: a style, map data, an imagery tile, or a font.

    The browser asks this route, so the key stays on the server.
    """
    require_credentials()
    url = baron.basemap_url(path)
    if url is None:
        raise HTTPException(status_code=404, detail="Unknown basemap file.")

    response = await fetch_upstream(
        app.state.client, url, {}, headers=baron.basemap_headers()
    )
    if response.status_code == 200:
        return Response(
            content=response.content,
            media_type=response.headers.get("content-type"),
            headers={"Cache-Control": "public, max-age=3600"},
        )
    log_upstream("basemap", response, "error status")
    # A redirect is not followed: it could take the signature to another host.
    status = response.status_code if response.status_code >= 400 else 502
    return Response(status_code=status, headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------
# The static mount must stay at the bottom of this file.
#
# StaticFiles at "/" matches every path, and Starlette matches routes in
# declaration order, so mounting it above any /api route silently shadows the
# whole API. Only static/ is exposed, which is why .env — one level up — is
# unreachable.
# ---------------------------------------------------------------------------
# A bare "static" resolves against the process's current working directory,
# not this file's location, so `python3 -m pytest` from any other directory
# raises RuntimeError before a single test runs. baron.py anchors ".env" the
# same way for the same reason: import-time behaviour must not depend on
# where the process happened to be launched from.
STATIC_DIR = Path(__file__).resolve().parent / "static"
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
