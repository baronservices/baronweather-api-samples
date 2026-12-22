"""Tests for the basemap route. It signs with headers, not with a query."""

import httpx
import pytest

import baron
from test_api import LEAKY_ERROR_BODY, mock_upstream

GOOD = [
    "styles/light/style.json",
    "styles/light/sprite@2x.png",
    "data/planet.json",
    "data/planet/4/3/6.pbf",
    "tiles/s2/mercator/3/2/3.jpeg",
    "fonts/Noto Sans Regular/0-255.pbf",
]
BAD = [
    "",
    "/styles/x",
    "//evil.example/styles/x",
    "styles/../v1/x",
    "styles/./x",
    "styles//x",
    "v1/key/x",
    "styles",
    "styles/x?y=1",
    "styles/x#y",
    "styles\\x",
    "styles/%2e%2e/x",
    "styles/x\n",
]
STYLE = "/basemap/styles/light/style.json"


@pytest.mark.parametrize("path", GOOD)
def test_basemap_paths_stay_on_the_basemap_host(path):
    url = httpx.URL(baron.basemap_url(path))
    assert url.scheme == "https"
    assert url.host == "cdnmaps.velocityweather.com"
    assert url.path == "/" + path
    assert " " not in str(url)


@pytest.mark.parametrize("path", BAD)
def test_other_basemap_paths_are_rejected(path):
    assert baron.basemap_url(path) is None


def test_basemap_request_is_signed_with_headers(client):
    def handler(request):
        assert str(request.url) == "https://cdnmaps.velocityweather.com/styles/light/style.json"
        assert request.headers["x-vw-key"] == "demo_key"
        assert request.headers["x-vw-sig"].endswith("=")
        assert request.headers["x-vw-ts"].isdigit()
        return httpx.Response(200, json={"version": 8})

    client.app.state.client = mock_upstream(handler)
    response = client.get(STYLE)
    assert response.status_code == 200
    assert response.json() == {"version": 8}
    assert response.headers["content-type"] == "application/json"
    assert response.headers["cache-control"] == "public, max-age=3600"
    assert not [name for name in response.headers if name.startswith("x-vw")]


@pytest.mark.parametrize("path", [
    "/basemap/%2f%2fevil.example/styles/x",
    "/basemap/styles/light/style.json%3fa=1",
    "/basemap/styles/%2e%2e/v1/x",
])
def test_a_bad_basemap_path_makes_no_upstream_call(client, path):
    calls = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(200)

    client.app.state.client = mock_upstream(handler)
    assert client.get(path).status_code == 404
    assert calls == []


def test_a_basemap_redirect_is_not_followed(client):
    calls = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(302, headers={"location": "https://evil.example/"})

    client.app.state.client = mock_upstream(handler)
    assert client.get(STYLE).status_code == 502
    assert len(calls) == 1


def test_a_basemap_error_body_reaches_neither_browser_nor_log(client, caplog):
    client.app.state.client = mock_upstream(
        lambda request: httpx.Response(403, content=LEAKY_ERROR_BODY))
    response = client.get(STYLE)
    assert response.status_code == 403
    assert response.content == b""
    assert response.headers["cache-control"] == "no-store"
    assert "SECRET_KEY" not in caplog.text


def test_basemap_without_credentials_is_503(client, monkeypatch):
    monkeypatch.setattr(baron, "_key", None)
    assert client.get(STYLE).status_code == 503
