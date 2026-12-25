"""The pixel treatment of a stored picture, for the two places the theme draws one.

`dissolve` writes a cover that breaks into pixels along one side. `portrait` writes
the brightness map the home page's canvas draws, and a still of it for a page whose
script has not started. Both keep their colours in either theme.

Everything is written beside the WebP it came from the first time a page asks, as
`media.shareable` does, so a new upload needs no extra step. The names carry VERSION
because nginx serves /media as immutable. Change it with the look.
"""

import json
import math
import random
from pathlib import Path

from PIL import Image, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError

from . import config, media

VERSION = "p2"

# A cell is 4 CSS pixels on the page, and 8 in the file for a 2x screen.
CELL = 8

# The boxes a cover is fitted to, in cells, and the side it dissolves on. A record or
# a book keeps its own shape. A post's cover is held between two heights.
ART = {"columns": 84, "high": 96, "side": "right"}
POST = {"columns": 76, "high": 54, "low": 50, "side": "left"}

SPILL = 0.5
SPILL_RAMP = ("#2c284d", "#5d5294", "#7a6dc0", "#9184d9", "#d2cefd")

# The portrait's grid, and `--site-pixel-0` to `-5` of web/site.css.
PORTRAIT = (164, 142)
PORTRAIT_RAMP = ("#161826", "#3a3464", "#5d5294", "#9184d9", "#d2cefd", "#f5f4ff")
LEVELS = 63

# A cell of the map that is not painted, so the page shows through.
BARE = " "

# Maps cut out by hand, named after the picture they belong to. One wins over the map
# `_portrait_map` would compute, because no rule here finds a figure's outline.
HAND_CUT = Path(__file__).with_name("portraits")

BAYER = (
    (0, 32, 8, 40, 2, 34, 10, 42),
    (48, 16, 56, 24, 50, 18, 58, 26),
    (12, 44, 4, 36, 14, 46, 6, 38),
    (60, 28, 52, 20, 62, 30, 54, 22),
    (3, 35, 11, 43, 1, 33, 9, 41),
    (51, 19, 59, 27, 49, 17, 57, 25),
    (15, 47, 7, 39, 13, 45, 5, 37),
    (63, 31, 55, 23, 61, 29, 53, 21),
)

# The media tree is content-addressed, so an answer never changes. A failure is not
# kept, because the file may arrive later.
_known: dict[tuple, dict] = {}


def dissolve(url: str, box: dict) -> dict | None:
    """The dissolving copy of a cover and its size in cells, or None for a picture
    this site did not store. `ground` is the colour a logo is padded with, or ''."""
    source = media.stored_file(url)
    if source is None:
        return None

    key = (str(source), box["side"])
    if key not in _known:
        target = source.with_name(f"{source.stem}.{VERSION}-{box['side']}.webp")
        try:
            with Image.open(source) as image:
                columns, rows = _cells(image.size, box)
                picture = image.convert("RGB")
                ground = _plain_ground(picture)
                if not target.is_file():
                    drawn = _dissolved(_fitted(picture, ground, columns, rows), box["side"])
                    with media.written_whole(target) as temporary:
                        drawn.save(temporary, "WEBP", quality=86, method=6)
        except (UnidentifiedImageError, OSError):
            return None
        _known[key] = {
            "url": f"{url.rpartition('/')[0]}/{target.name}",
            "columns": columns,
            "rows": rows,
            "spill": _spill(columns),
            "ground": "" if ground is None else "#{:02x}{:02x}{:02x}".format(*ground),
        }
    return _known[key]


def portrait(url: str) -> dict | None:
    """The brightness map of an avatar and its still, or None for a picture this site did
    not store."""
    source = media.stored_file(url)
    if source is None:
        return None

    key = (str(source), "portrait")
    if key not in _known:
        stem = f"{source.stem}.{VERSION}"
        try:
            if not source.with_name(f"{stem}.json").is_file():
                _write_portrait(source, stem)
        except (UnidentifiedImageError, OSError):
            return None
        folder = url.rpartition("/")[0]
        _known[key] = {
            "map": f"{folder}/{stem}.json",
            "still": f"{folder}/{stem}-still.webp",
            "columns": PORTRAIT[0],
            "rows": PORTRAIT[1],
        }
    return _known[key]


# ── covers ───────────────────────────────────────────────────────────────────


def _cells(size, box) -> tuple[int, int]:
    """A cover's size in cells."""
    width, height = size
    columns, high = box["columns"], box["high"]
    rows = max(1, round(columns * height / width))
    if "low" in box:
        return columns, min(max(rows, box["low"]), high)
    if rows > high:
        return max(1, round(high * width / height)), high
    return columns, rows


def _spill(columns: int) -> int:
    return int(columns * SPILL)


def _smooth(x: float, start: float, end: float) -> float:
    t = min(max((x - start) / (end - start), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def _threshold(row: int, column: int) -> float:
    return (BAYER[row % 8][column % 8] + 0.5) / 64


def _fitted(picture: Image.Image, ground: tuple | None, columns: int, rows: int) -> Image.Image:
    """The picture at its size in the file. One on a plain ground, such as a logo, is
    shown whole on more of that ground. Any other is cropped to fill."""
    size = (columns * CELL, rows * CELL)
    if ground is None:
        return ImageOps.fit(picture, size, Image.LANCZOS)
    return ImageOps.pad(picture, size, Image.LANCZOS, color=ground)


def _plain_ground(picture: Image.Image) -> tuple | None:
    """The colour of the picture's edge when all of it is one colour."""
    small = picture.resize((64, 64), Image.BOX)
    edge = Image.new("L", small.size, 255)
    edge.paste(0, (2, 2, 62, 62))
    stat = ImageStat.Stat(small, edge)
    if max(stat.stddev) > 4:
        return None
    return tuple(round(value) for value in stat.mean)


def _dissolved(photo: Image.Image, side: str) -> Image.Image:
    columns, rows = photo.width // CELL, photo.height // CELL
    if side == "left":
        photo = ImageOps.mirror(photo)

    grey = ImageOps.autocontrast(photo.convert("L").resize((columns, rows), Image.LANCZOS), cutoff=1).load()
    noise = random.Random(7)
    grain = [[noise.random() for _ in range(columns + _spill(columns))] for _ in range(rows)]
    width = columns + _spill(columns)

    colours = Image.new("RGB", (width, rows))
    painted = Image.new("1", (width, rows))
    kept = Image.new("1", (width, rows))
    ramp = [_rgb(value) for value in SPILL_RAMP]

    for row in range(rows):
        for column in range(width):
            x = column / columns
            bayer = _threshold(row, column)
            is_pixel = bayer * 0.55 + grain[row][column] * 0.45 < _smooth(x, 0.62, 1.02)
            if not is_pixel:
                kept.putpixel((column, row), column < columns)
                continue

            # The spill repeats the picture backwards, so its light carries over the edge.
            mirrored = column if column < columns else 2 * columns - 1 - column
            light = (grey[mirrored, row] / 255) ** 0.62
            fade = _threshold(rows - 1 - row, column) * 0.4 + grain[row][width - 1 - column] * 0.6
            colours.putpixel((column, row), ramp[min(4, int(light * 4 + bayer * 1.2))])
            painted.putpixel((column, row), 1)
            kept.putpixel((column, row), fade >= _smooth(x, 0.84, 1 + SPILL * 0.98))

    size = (width * CELL, rows * CELL)
    out = Image.new("RGB", size)
    out.paste(photo, (0, 0))
    out.paste(colours.resize(size, Image.NEAREST), (0, 0), painted.resize(size, Image.NEAREST))
    out.putalpha(kept.resize(size, Image.NEAREST).convert("L"))
    return ImageOps.mirror(out) if side == "left" else out


# ── the portrait ─────────────────────────────────────────────────────────────


def _write_portrait(source: Path, stem: str) -> None:
    hand_cut = HAND_CUT / f"{source.stem.rpartition('-')[0]}.json"
    if hand_cut.is_file():
        drawn = json.loads(hand_cut.read_text("utf-8"))
    else:
        with Image.open(source) as image:
            drawn = _portrait_map(image)

    with media.written_whole(source.with_name(f"{stem}-still.webp")) as temporary:
        _still(drawn["cells"]).save(temporary, "WEBP", lossless=True, method=6)

    # Last, because its presence says the still is there too.
    with media.written_whole(source.with_name(f"{stem}.json")) as temporary:
        temporary.write_text(json.dumps(drawn, separators=(",", ":")), "utf-8")


def _portrait_map(image: Image.Image) -> dict:
    """The brightness of each cell, one character a cell, and BARE where there is none.

    The middle of the picture, where a head and shoulders are, keeps its full contrast.
    The rest is quieter, and breaks up into the page toward the edges."""
    width, height = PORTRAIT
    side = 150
    margin = width - side

    square = ImageOps.fit(image.convert("L"), (480, 480), Image.LANCZOS)
    grey = ImageOps.autocontrast(square, cutoff=(1, 2)).resize((side, side), Image.BOX)
    soft = grey.filter(ImageFilter.GaussianBlur(1.2)).load()
    grey = grey.load()

    noise = random.Random(7)
    cells = []
    for row in range(height):
        for column in range(width):
            across = column - margin
            at = abs(across)
            value = grey[at, row] / 255
            value = min(max(value + (value - soft[at, row] / 255) * 0.55, 0.0), 1.0)

            x, y = column / width, row / height
            figure = _figure(across / side, row / side) * (1 - _smooth(x, 0.86, 1.0))
            edge = _smooth(x, 0.02, 0.5) * (1 - _smooth(x, 0.7, 0.99)) * _smooth(y, -0.02, 0.16)
            down = 1 - _smooth(y, 0.6, 1.02)

            behind = (1 - figure) * edge * 0.62
            fade = _threshold(height - 1 - row, column) * 0.5 + noise.random() * 0.5
            is_painted = fade < min(1.0, figure + behind) * (1 - _smooth(y, 0.84, 1.0))
            light = (value**1.12 * 0.9 * figure + value**1.25 * behind) * down
            cells.append(_encoded(light) if is_painted else BARE)

    return {"w": width, "h": height, "cells": "".join(cells)}


def _figure(x: float, y: float) -> float:
    """How much of a head and shoulders covers a point of a square avatar."""
    head = math.hypot((x - 0.5) / 0.27, (y - 0.4) / 0.38)
    shoulders = math.hypot((x - 0.5) / 0.56, (y - 1.08) / 0.5)
    return 1 - _smooth(min(head, shoulders), 0.72, 1.12)


def _encoded(value: float) -> str:
    return chr(48 + round(min(max(value, 0.0), 1.0) * LEVELS))


def _still(cells: str) -> Image.Image:
    """The map as the canvas draws it once it is still, one pixel a cell."""
    width, height = PORTRAIT
    colours = [_rgb(value) for value in PORTRAIT_RAMP]
    out = Image.new("RGBA", (width, height))
    for index, cell in enumerate(cells):
        if cell == BARE:
            continue
        row, column = divmod(index, width)
        step = min(5, int((ord(cell) - 48) / LEVELS * 5 + _threshold(row, column)))
        out.putpixel((column, row), (*colours[step], 255))
    return out


def _rgb(value: str) -> tuple[int, int, int]:
    return tuple(int(value[at : at + 2], 16) for at in (1, 3, 5))
