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
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator

log = logging.getLogger("baron-map.palettes")

FOLDER = Path(__file__).resolve().parent / "palettes"
ID = re.compile(r"\A[0-9a-f]{32}\Z")


class StorageError(Exception):
    """A palette file could not be written or deleted."""


class Model(BaseModel):
    """Refuse unknown fields, and do not convert types, such as "1" to 1."""

    model_config = ConfigDict(extra="forbid", strict=True)


class Stop(Model):
    """The color of one grayscale pixel value."""

    index: int = Field(ge=1, le=255)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{8}$")


class Palette(Model):
    """A palette, as the browser sends it."""

    # Not Literal[1], which also accepts true and 1.0.
    version: int = Field(ge=1, le=1)
    # The pattern refuses a name that has only spaces.
    name: str = Field(max_length=60, pattern=r"\S")
    product: str
    mode: Literal["step", "linear"]
    stops: list[Stop] = Field(min_length=1, max_length=255)

    @field_validator("stops")
    @classmethod
    def in_order(cls, stops: list[Stop]) -> list[Stop]:
        indexes = [stop.index for stop in stops]
        if indexes != sorted(set(indexes)):
            raise ValueError("The stops must be in order, with no index twice.")
        return stops


class SavedPalette(Palette):
    """A palette with the id that the server gave it."""

    id: str


def list_all() -> list[SavedPalette]:
    """Every saved palette, by name. A damaged file is skipped."""
    found = []
    for file in FOLDER.glob("*.json"):
        if not ID.match(file.stem):
            continue
        try:
            data = json.loads(file.read_text(encoding="utf-8"))
            palette = Palette.model_validate(data)
        except (OSError, ValueError, RecursionError):
            log.warning("Skipped a palette file that is not readable: %s", file.name)
            continue
        found.append(with_id(file.stem, palette))
    return sorted(found, key=lambda palette: (palette.name.lower(), palette.id))


def with_id(palette_id: str, palette: Palette) -> SavedPalette:
    return SavedPalette(id=palette_id, **palette.model_dump())


def create(palette: Palette) -> SavedPalette:
    """Save a palette under a new id."""
    return write(uuid4().hex, palette)


def replace(palette_id: str, palette: Palette) -> SavedPalette:
    """Replace a saved palette. Raises KeyError if the id is unknown."""
    path_of(palette_id)
    return write(palette_id, palette)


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


def write(palette_id: str, palette: Palette) -> SavedPalette:
    """Write to a temporary file first, so a failure keeps the old palette."""
    temporary = FOLDER / f"{palette_id}.{uuid4().hex}.tmp"
    try:
        FOLDER.mkdir(exist_ok=True)
        temporary.write_text(palette.model_dump_json(indent=2), encoding="utf-8")
        os.replace(temporary, FOLDER / f"{palette_id}.json")
    except OSError as error:
        temporary.unlink(missing_ok=True)
        raise StorageError from error
    return with_id(palette_id, palette)
