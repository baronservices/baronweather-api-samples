"""Check and store the palettes that users make.

Each palette is one JSON file in palettes/. The server makes the file name,
so text from a user never becomes a path.

A palette has stops. Each stop gives a color to one grayscale pixel value.
In "step" mode a color continues until the next stop. In "linear" mode the
colors between two stops are blended.
"""

import json
import logging
import os
import re
from pathlib import Path
from uuid import uuid4

log = logging.getLogger("baron-map.palettes")

FOLDER = Path(__file__).resolve().parent / "palettes"

FIELDS = {"version", "name", "product", "mode", "stops"}
MODES = ("step", "linear")
MAX_STOPS = 255
MAX_NAME = 60
COLOR = re.compile(r"\A#[0-9a-fA-F]{8}\Z")
ID = re.compile(r"\A[0-9a-f]{32}\Z")


class StorageError(Exception):
    """A palette file could not be written or deleted."""


def validate(data: object, products: set[str] | None = None) -> dict:
    """Return the palette, or raise ValueError with a reason for the user."""
    if not isinstance(data, dict):
        raise ValueError("A palette must be a JSON object.")
    if unknown := sorted(set(data) - FIELDS):
        raise ValueError(f"Unknown field: {unknown[0]!a}.")
    if missing := sorted(FIELDS - set(data)):
        raise ValueError(f"Missing field: {missing[0]}.")
    # type() and not isinstance(), because True is also an int in Python.
    if type(data["version"]) is not int or data["version"] != 1:
        raise ValueError("The version must be 1.")
    check_name(data["name"])
    if not isinstance(data["product"], str):
        raise ValueError("The product must be text.")
    if products is not None and data["product"] not in products:
        raise ValueError("Unknown product.")
    if data["mode"] not in MODES:
        raise ValueError('The mode must be "step" or "linear".')
    check_stops(data["stops"])
    return data


def check_name(name: object) -> None:
    if not isinstance(name, str) or not name.strip() or len(name) > MAX_NAME:
        raise ValueError(f"The name must have 1 to {MAX_NAME} characters.")
    try:
        name.encode()
    except UnicodeEncodeError:
        raise ValueError("The name has a character that is not valid.")


def check_stops(stops: object) -> None:
    if not isinstance(stops, list) or not 1 <= len(stops) <= MAX_STOPS:
        raise ValueError(f"The stops must be a list of 1 to {MAX_STOPS} items.")
    last = 0
    for stop in stops:
        if not isinstance(stop, dict) or set(stop) != {"index", "color"}:
            raise ValueError("Each stop must have an index and a color.")
        index, color = stop["index"], stop["color"]
        if type(index) is not int or not 1 <= index <= 255:
            raise ValueError("Each index must be a whole number from 1 to 255.")
        if index <= last:
            raise ValueError("The stops must be in order, with no index twice.")
        if not isinstance(color, str) or not COLOR.match(color):
            raise ValueError("Each color must look like #rrggbbaa.")
        last = index


def list_all() -> list[dict]:
    """Every saved palette, by name. A damaged file is skipped."""
    found = []
    for file in FOLDER.glob("*.json"):
        if not ID.match(file.stem):
            continue
        try:
            palette = validate(json.loads(file.read_text(encoding="utf-8")))
        except (OSError, ValueError, RecursionError):
            log.warning("Skipped a palette file that is not readable: %s", file.name)
            continue
        found.append({"id": file.stem, **palette})
    return sorted(found, key=lambda palette: (palette["name"].lower(), palette["id"]))


def create(data: dict) -> dict:
    """Save a checked palette under a new id."""
    return write(uuid4().hex, data)


def replace(palette_id: str, data: dict) -> dict:
    """Replace a saved palette. Raises KeyError if the id is unknown."""
    path_of(palette_id)
    return write(palette_id, data)


def delete(palette_id: str) -> None:
    """Delete a saved palette. Raises KeyError if the id is unknown."""
    path = path_of(palette_id)
    try:
        path.unlink(missing_ok=True)
    except OSError as error:
        raise StorageError from error


def path_of(palette_id: str) -> Path:
    path = FOLDER / f"{palette_id}.json"
    if not ID.match(palette_id) or not path.is_file():
        raise KeyError(palette_id)
    return path


def write(palette_id: str, data: dict) -> dict:
    """Write to a temporary file first, so a failure keeps the old palette."""
    temporary = FOLDER / f"{palette_id}.{uuid4().hex}.tmp"
    try:
        FOLDER.mkdir(exist_ok=True)
        temporary.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(temporary, FOLDER / f"{palette_id}.json")
    except OSError as error:
        temporary.unlink(missing_ok=True)
        raise StorageError from error
    return {"id": palette_id, **data}
