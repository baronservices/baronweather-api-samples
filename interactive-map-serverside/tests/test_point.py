"""Tests for the point query route."""

import httpx
import pytest

from test_api import LEAKY_ERROR_BODY, mock_upstream

RADAR = "/api/point/north-american-radar/Standard-Mercator/2026-08-11T16:20:38Z"
PLACE = {"lat": 34.7, "lon": -86.6}


def test_point_returns_the_value_and_units(client):
    def handler(request):
        assert request.url.path == (
            "/v1/demo_key/point/north-american-radar/Standard-Mercator/2026-08-11T16:20:38Z.json")
        assert request.url.params["lat"] == "34.7"
        assert request.url.params["lon"] == "-86.6"
        assert "sig" in request.url.params
        return httpx.Response(200, json={"value": 35, "units": "dBZ"})

    client.app.state.client = mock_upstream(handler)
    response = client.get(RADAR, params=PLACE)
    assert response.status_code == 200
    assert response.json() == {"value": 35, "units": "dBZ"}


@pytest.mark.parametrize("reply", [{}, {"text": "Undefined"}])
def test_a_point_reply_without_a_value_means_no_data(client, reply):
    client.app.state.client = mock_upstream(lambda request: httpx.Response(200, json=reply))
    assert client.get(RADAR, params=PLACE).json() == {"value": None, "units": None}


@pytest.mark.parametrize("place", [
    {"lat": 91, "lon": 0}, {"lat": 0, "lon": 181}, {"lat": "nan", "lon": 0}, {"lat": 0},
])
def test_a_bad_place_is_422(client, place):
    assert client.get(RADAR, params=place).status_code == 422


@pytest.mark.parametrize("path, status", [
    ("/api/point/goes-east-fulldisk-hires-ir/Standard-Mercator/2026-08-11T16:20:38Z", 404),
    ("/api/point/nope/Standard-Mercator/2026-08-11T16:20:38Z", 404),
    ("/api/point/north-american-radar/Standard-Mercator/latest", 400),
])
def test_a_refused_point_query_makes_no_upstream_call(client, path, status):
    calls = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(200, json={})

    client.app.state.client = mock_upstream(handler)
    assert client.get(path, params=PLACE).status_code == status
    assert calls == []


@pytest.mark.parametrize("upstream", [
    httpx.Response(403, content=LEAKY_ERROR_BODY),
    httpx.Response(500, content=LEAKY_ERROR_BODY),
    httpx.Response(200, content=b"<html>"),
    httpx.Response(200, json=[1]),
])
def test_a_point_failure_is_502_and_leaks_nothing(client, caplog, upstream):
    client.app.state.client = mock_upstream(lambda request: upstream)
    response = client.get(RADAR, params=PLACE)
    assert response.status_code == 502
    for text in (caplog.text, response.text):
        assert "SECRET_KEY" not in text
