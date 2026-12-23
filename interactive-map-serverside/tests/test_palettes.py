"""Tests for palettes saved on the server."""

import json
import os

import httpx
import pytest

import palettes

GOOD = {
    "version": 1,
    "name": "My radar",
    "product": "north-american-radar",
    "mode": "linear",
    "stops": [{"index": 1, "color": "#00000080"}, {"index": 15, "color": "#ffffffff"}],
}
URL = "/api/palettes"


@pytest.fixture(autouse=True)
def folder(tmp_path, monkeypatch):
    target = tmp_path / "palettes"
    monkeypatch.setattr(palettes, "FOLDER", target)
    return target


def test_no_folder_yet_is_an_empty_list(client):
    assert client.get(URL).json() == {"palettes": []}


def test_create_list_replace_delete(client, folder):
    created = client.post(URL, json=GOOD)
    assert created.status_code == 201
    saved = created.json()
    assert saved == {"id": saved["id"], **GOOD}
    assert client.get(URL).json() == {"palettes": [saved]}

    changed = client.put(f"{URL}/{saved['id']}", json={**GOOD, "name": "New name"})
    assert changed.status_code == 200
    assert changed.json()["id"] == saved["id"]
    assert client.get(URL).json()["palettes"][0]["name"] == "New name"

    assert client.delete(f"{URL}/{saved['id']}").status_code == 204
    assert client.get(URL).json() == {"palettes": []}
    assert list(folder.iterdir()) == []


def stops(*items):
    return [{"index": index, "color": color} for index, color in items]


@pytest.mark.parametrize("change, word", [
    ({"version": 2}, "version"),
    ({"version": True}, "version"),
    ({"product": "nope"}, "product"),
    ({"product": ["x"]}, "product"),
    ({"mode": "smooth"}, "mode"),
    ({"stops": []}, "stops"),
    ({"stops": "x"}, "stops"),
    ({"stops": [1]}, "stop"),
    ({"stops": stops(*[(1, "#000000ff")] * 256)}, "stops"),
    ({"stops": stops((0, "#000000ff"))}, "index"),
    ({"stops": stops((256, "#000000ff"))}, "index"),
    ({"stops": stops((1.5, "#000000ff"))}, "index"),
    ({"stops": stops((True, "#000000ff"))}, "index"),
    ({"stops": stops((2, "#000000ff"), (2, "#000000ff"))}, "order"),
    ({"stops": stops((3, "#000000ff"), (2, "#000000ff"))}, "order"),
    ({"stops": stops((1, "red"))}, "color"),
    ({"stops": stops((1, "#000000"))}, "color"),
    ({"stops": stops((1, "#000000ff\n"))}, "color"),
    ({"stops": stops((1, None))}, "color"),
    ({"name": "   "}, "name"),
    ({"name": "x" * 61}, "name"),
    ({"name": 5}, "name"),
    ({"name": "\ud800"}, "name"),
    ({"extra": 1}, "extra"),
    ({"\ud800": 1}, "string"),
    ({"stops": [{"index": 1, "color": "#000000ff", "\ud800": 1}]}, "stops"),
    ({"version": 1.0}, "version"),
    ({"stops": stops(("1", "#000000ff"))}, "index"),
    ({"stops": [{"index": 1, "color": "#000000ff", "note": "x"}]}, "note"),
])
def test_a_bad_palette_is_400_with_a_reason(client, folder, change, word):
    body = json.dumps({**GOOD, **change})
    response = client.post(URL, content=body, headers={"content-type": "application/json"})
    assert response.status_code == 400
    assert word in response.json()["detail"].lower()
    assert not folder.exists() or list(folder.iterdir()) == []


@pytest.mark.parametrize("body", ["{bad", "[]", "null", "[" * 50000, '{"version": 1}'])
def test_a_body_that_is_not_a_palette_is_400(client, body):
    response = client.post(URL, content=body, headers={"content-type": "application/json"})
    assert response.status_code == 400


def test_a_bad_palette_names_the_field_and_not_the_value(client):
    body = {**GOOD, "stops": stops((1, "PRIVATE"))}
    detail = client.post(URL, json=body).json()["detail"]
    assert detail.startswith("stops.0.color: ")
    assert "PRIVATE" not in detail


def test_the_api_description_includes_the_palette_model(client):
    schemas = client.get("/openapi.json").json()["components"]["schemas"]
    assert {"Stop", "SavedPalette"} <= set(schemas)


def test_a_large_body_is_413(client):
    body = json.dumps({**GOOD, "name": "x" * 65536})
    response = client.post(URL, content=body, headers={"content-type": "application/json"})
    assert response.status_code == 413


def test_a_large_body_without_a_length_is_413(client):
    chunks = (b"x" * 1024 for _ in range(70))
    response = client.post(URL, content=chunks, headers={"content-type": "application/json"})
    assert response.status_code == 413


def test_only_json_is_accepted(client):
    # A form or text/plain request can come from another website without a
    # browser check. A JSON request cannot.
    response = client.post(URL, content=json.dumps(GOOD), headers={"content-type": "text/plain"})
    assert response.status_code == 415


@pytest.mark.parametrize("bad_id", ["published", "A" * 32, "a" * 31, "..main", "a" * 32])
def test_an_unknown_id_is_404(client, bad_id):
    assert client.put(f"{URL}/{bad_id}", json=GOOD).status_code == 404
    assert client.delete(f"{URL}/{bad_id}").status_code == 404


def test_the_name_never_becomes_a_file_name(client, folder):
    name = "../../x<b>é"
    saved = client.post(URL, json={**GOOD, "name": name}).json()
    assert saved["name"] == name
    assert [file.name for file in folder.iterdir()] == [f"{saved['id']}.json"]
    assert client.get(URL).json()["palettes"][0]["name"] == name


def test_a_damaged_file_does_not_hide_the_others(client, folder):
    saved = client.post(URL, json=GOOD).json()
    (folder / ("b" * 32 + ".json")).write_text("{bad")
    (folder / ("c" * 32 + ".json")).write_bytes(b"\xff\xfe")
    (folder / ("d" * 32 + ".json")).write_text('{"version": 1}')
    (folder / "notes.json").write_text(json.dumps(GOOD))
    assert client.get(URL).json() == {"palettes": [saved]}


def test_a_failed_write_keeps_the_old_file(client, folder, monkeypatch):
    saved = client.post(URL, json=GOOD).json()

    def fail(source, target):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", fail)
    response = client.put(f"{URL}/{saved['id']}", json={**GOOD, "name": "New"})
    assert response.status_code == 500
    assert "could not be saved" in response.json()["detail"]
    assert client.get(URL).json() == {"palettes": [saved]}
    assert len(list(folder.iterdir())) == 1


def test_palettes_work_without_credentials(client, monkeypatch):
    monkeypatch.setattr("baron._key", None)
    assert client.get(URL).status_code == 200
    assert isinstance(client.post(URL, json=GOOD), httpx.Response)
