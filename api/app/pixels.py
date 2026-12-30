"""The pixel treatment of a stored picture, for the two places the theme draws one.

`dissolve` writes a cover that breaks into pixels along one side, and the mask that
puts it back together. `portrait` writes the brightness map the home page's canvas
draws, and a still of it per theme for a page whose script has not started.

Everything is written the first time a page asks, as `media.shareable` does, so a new
upload needs no extra step. A mask depends on a cover's size alone, so covers of one
size share it. Every other file sits beside the WebP it came from. The names carry
VERSION because nginx serves /media as immutable. Change it with the look.
"""

import json
import math
import random
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError

from . import config, media

VERSION = "p3"

# A cell is 4 CSS pixels on the page, and 8 in the file for a 2x screen.
CELL = 8

# The boxes a cover is fitted to, in cells, and the side it dissolves on. A record or
# a book keeps its own shape. A post's cover is held between two heights.
ART = {"columns": 84, "high": 96, "side": "right"}
POST = {"columns": 76, "high": 54, "low": 50, "side": "left"}

SPILL = 0.5

# How many frames a cover takes to come together, the broken one and the whole one
# included, and the folder of MEDIA_ROOT that holds the masks.
FRAMES = 24
MASKS = "covers"

SPILL_RAMP = ("#2c284d", "#5d5294", "#7a6dc0", "#9184d9", "#d2cefd")

# The portrait's grid, and `--site-pixel-1` to `-5` of web/site.css per theme.
PORTRAIT = (164, 142)
PORTRAIT_RAMPS = {
    "dark": ("#3a3464", "#5d5294", "#9184d9", "#d2cefd", "#f5f4ff"),
    "light": ("#c3bdf0", "#9184d9", "#6a5ea8", "#4a4180", "#292b31"),
}
LEVELS = 63

# What a cut-out figure stands on, so that nothing around it is drawn in either theme.
GROUNDS = {"dark": 0, "light": 255}

# Maps cut out by hand, named after the picture they belong to. One wins over the map
# `_portrait_map` would compute.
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
    """The dissolving copy of a cover, its mask and its size in cells, or None for a
    picture this site did not store. `ground` is the colour a logo is padded with, or ''."""
    source = media.stored_file(url)
    if source is None:
        return None

    key = (str(source), box["side"])
    if key not in _known:
        target = source.with_name(f"{source.stem}.{VERSION}-{box['side']}.webp")
        try:
            with Image.open(source) as image:
                columns, rows = _cells(image.size, box)
                picture = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                ground = _plain_ground(picture)
                if not target.is_file():
                    drawn = _dissolved(_fitted(picture, ground, columns, rows), box["side"])
                    with media.written_whole(target) as temporary:
                        drawn.save(temporary, "WEBP", quality=86, method=6)
            mask = _mask(columns, rows, box["side"], picture.mode == "RGBA")
        except (UnidentifiedImageError, OSError):
            return None
        _known[key] = {
            "url": f"{url.rpartition('/')[0]}/{target.name}",
            "mask": mask,
            "frames": FRAMES,
            "columns": columns,
            "rows": rows,
            "spill": _spill(columns),
            "ground": "" if ground is None else f"#{bytes(ground).hex()}",
        }
    return _known[key]


def portrait(url: str) -> dict | None:
    """The brightness map of an avatar and its two stills, or None for a picture this
    site did not store."""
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
            "dark": f"{folder}/{stem}-dark.webp",
            "light": f"{folder}/{stem}-light.webp",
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
    """The colour of the picture's edge when all of it is one colour. A picture with
    transparency stands on nothing, so its ground is transparent."""
    if picture.mode == "RGBA":
        return 0, 0, 0, 0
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
    crumbs = _crumbs(photo, columns, rows).load() if photo.mode == "RGBA" else None
    grain = _grain(columns, rows)
    width = columns + _spill(columns)

    colours = Image.new("RGBA", (width, rows))
    painted = Image.new("1", (width, rows))
    kept = Image.new("1", (width, rows))
    ramp = [_rgb(value) for value in SPILL_RAMP]

    for row in range(rows):
        for column in range(width):
            if _breaks(grain, row, column) >= _broken(column / columns):
                kept.putpixel((column, row), column < columns)
                continue

            # The spill repeats the picture backwards, so its light carries over the edge.
            mirrored = column if column < columns else 2 * columns - 1 - column
            light = (grey[mirrored, row] / 255) ** 0.62
            lit = ramp[min(4, int(light * 4 + _threshold(row, column) * 1.2))]
            colours.putpixel((column, row), crumbs[column, row] if crumbs else (*lit, 255))
            painted.putpixel((column, row), 1)
            kept.putpixel((column, row), _lasts(grain, row, column) >= _gone(column / columns))

    size = (width * CELL, rows * CELL)
    out = Image.new("RGBA", size)
    out.paste(photo, (0, 0))
    out.paste(colours.resize(size, Image.NEAREST), (0, 0), painted.resize(size, Image.NEAREST))
    out.putalpha(ImageChops.darker(out.getchannel("A"), kept.resize(size, Image.NEAREST).convert("L")))
    return ImageOps.mirror(out) if side == "left" else out


def _crumbs(photo: Image.Image, columns: int, rows: int) -> Image.Image:
    """What a picture with transparency breaks into, one pixel a cell. It keeps its own
    colours, and cells near its edge drift off it. Repeated backwards, as a solid picture
    is, its outline would meet its reflection."""
    cells = photo.resize((columns, rows), Image.NEAREST)
    spill = _spill(columns)
    out = Image.new("RGBA", (columns + spill, rows))
    out.paste(cells, (0, 0))

    noise = random.Random(7)
    for far in range(spill):
        for row in range(rows):
            chance, back, drift = noise.random(), noise.randrange(columns // 6), noise.gauss(0, 0.5 + far * 0.16)
            if chance < 0.6 * (1 - far / spill) ** 1.6:
                start = min(max(row + round(drift), 0), rows - 1)
                out.putpixel((columns + far, row), cells.getpixel((columns - 1 - back, start)))
    return out


# The dissolve as a function of how whole the cover is, from 0 to 1. A cell breaks and
# goes missing by its own rank, and the two limits move past those ranks. The still is
# drawn at 0, so every frame of the mask is the same dissolve with less of it left.


def _grain(columns: int, rows: int) -> list[list[float]]:
    noise = random.Random(7)
    return [[noise.random() for _ in range(columns + _spill(columns))] for _ in range(rows)]


def _breaks(grain, row: int, column: int) -> float:
    """A cell's rank among those that turn from photograph to pixel."""
    return _threshold(row, column) * 0.55 + grain[row][column] * 0.45


def _lasts(grain, row: int, column: int) -> float:
    """A cell's rank among the pixels that go missing."""
    return _threshold(len(grain) - 1 - row, column) * 0.4 + grain[row][-1 - column] * 0.6


def _broken(x: float, whole: float = 0) -> float:
    """The share of cells that are pixels. The band moves off the photograph's edge."""
    return _smooth(x, 0.62 + 0.4 * whole, 1.02 + 0.4 * whole)


def _gone(x: float, whole: float = 0) -> float:
    """The share of pixels that are missing. The spill shrinks back to the edge."""
    return _smooth(x, 0.84, 1 + SPILL * 0.98 * (1 - whole))


def _mask(columns: int, rows: int, side: str, clear: bool) -> str:
    """The address of the mask for one size of cover, one pixel a cell. `clear` is for a
    picture with transparency, whose still must not show through it.

    The frames are stacked from broken to whole. Each has two parts side by side. The
    left one says where the photograph shows, and is as wide as the photograph. The
    right one says where the still shows, and is as wide as the photograph and its
    spill."""
    name = f"{VERSION}-{side}-{columns}x{rows}{'-clear' if clear else ''}.webp"
    target = config.MEDIA_ROOT / MASKS / name
    if not target.is_file():
        target.parent.mkdir(exist_ok=True)
        with media.written_whole(target) as temporary:
            _frames(columns, rows, side, clear).save(temporary, "WEBP", lossless=True, method=6)
    return f"{config.MEDIA_URL}/{MASKS}/{target.name}"


def _frames(columns: int, rows: int, side: str, clear: bool) -> Image.Image:
    grain = _grain(columns, rows)
    width = columns + _spill(columns)
    photo = Image.new("1", (columns, rows * FRAMES))
    still = Image.new("1", (width, rows * FRAMES), 1)

    for frame in range(FRAMES):
        whole = frame / (FRAMES - 1)
        for column in range(width):
            broken, gone = _broken(column / columns, whole), _gone(column / columns, whole)
            for row in range(rows):
                at = (column, frame * rows + row)
                if column >= columns:
                    still.putpixel(at, _lasts(grain, row, column) >= gone)
                    continue

                whole_here = _breaks(grain, row, column) >= broken
                photo.putpixel(at, whole_here)

                # The photograph covers the still, but its outer edge can fall inside a
                # screen pixel. A lit cell under that edge would leave a hairline. A picture
                # with transparency covers nothing, so there no cell shows both.
                if clear or column == columns - 1:
                    still.putpixel(at, not whole_here)

    if side == "left":
        photo, still = ImageOps.mirror(photo), ImageOps.mirror(still)
    shown = Image.new("L", (columns + width, rows * FRAMES))
    shown.paste(photo, (0, 0))
    shown.paste(still, (columns, 0))
    out = Image.new("RGBA", shown.size)
    out.putalpha(shown)
    return out


# ── the portrait ─────────────────────────────────────────────────────────────


def _write_portrait(source: Path, stem: str) -> None:
    hand_cut = HAND_CUT / f"{source.stem.rpartition('-')[0]}.json"
    if hand_cut.is_file():
        drawn = json.loads(hand_cut.read_text("utf-8"))
    else:
        with Image.open(source) as image:
            drawn = _portrait_map(image)

    for theme, ramp in PORTRAIT_RAMPS.items():
        with media.written_whole(source.with_name(f"{stem}-{theme}.webp")) as temporary:
            _still(drawn[theme], ramp).save(temporary, "WEBP", lossless=True, method=6)

    # Last, because its presence says the stills are there too.
    with media.written_whole(source.with_name(f"{stem}.json")) as temporary:
        temporary.write_text(json.dumps(drawn, separators=(",", ":")), "utf-8")


def _portrait_map(image: Image.Image) -> dict:
    """The brightness of each cell per theme, one character a cell.

    A cut-out picture brings its figure's outline, so only the figure is drawn. In any
    other, the middle, where a head and shoulders are, keeps its full contrast. The rest
    is quieter and fades out toward the text and the page below."""
    width, height = PORTRAIT
    side = 150
    margin = width - side

    cut = _cut_out(image)
    tones = _tones(image, side, cut)

    drawn = {"dark": [], "light": []}
    for row in range(height):
        for column in range(width):
            across = column - margin
            x, y = column / width, row / height
            if cut:
                figure, edge = _smooth(across / side, 0.0, 0.12) * (1 - _smooth(x, 0.86, 1.0)), 0.0
            else:
                figure = _figure(across / side, row / side) * (1 - _smooth(x, 0.86, 1.0))
                edge = _smooth(x, 0.02, 0.5) * (1 - _smooth(x, 0.7, 0.99)) * _smooth(y, -0.02, 0.16)
            behind = (1 - figure) * edge * 0.62
            down = 1 - _smooth(y, 0.6, 1.02)

            lit = _crisp(tones["dark"], abs(across), row)
            inked = 1 - _crisp(tones["light"], abs(across), row)
            drawn["dark"].append((lit**1.12 * 0.9 * figure + lit**1.25 * behind) * down)
            drawn["light"].append((inked**1.05 * 0.97 * figure + inked**1.5 * behind) * down)

    return {"w": width, "h": height, "dark": _encode(drawn["dark"]), "light": _encode(drawn["light"])}


def _cut_out(image: Image.Image) -> bool:
    """Whether a tenth of the picture or more is transparent. Rounded corners are less."""
    if "A" not in image.getbands():
        return False
    return ImageStat.Stat(image.getchannel("A")).mean[0] < 255 * 0.9


def _tones(image: Image.Image, side: int, cut: bool) -> dict:
    """The picture in grey per theme, one pixel a cell, each with its blurred copy."""
    square = (480, 480)
    if cut:
        fitted = ImageOps.fit(image.convert("RGBA"), square, Image.LANCZOS)
        alpha = fitted.getchannel("A")
        solid = alpha.point(lambda value: 255 if value > 127 else 0)
        figure = ImageOps.autocontrast(fitted.convert("L"), cutoff=(1, 2), mask=solid)
        greys = {
            theme: Image.composite(figure, Image.new("L", square, ground), alpha) for theme, ground in GROUNDS.items()
        }
    else:
        grey = ImageOps.autocontrast(ImageOps.fit(image.convert("L"), square, Image.LANCZOS), cutoff=(1, 2))
        greys = dict.fromkeys(GROUNDS, grey)

    tones = {}
    for theme, grey in greys.items():
        cells = grey.resize((side, side), Image.BOX)
        tones[theme] = cells.load(), cells.filter(ImageFilter.GaussianBlur(1.2)).load()
    return tones


def _crisp(tones, column: int, row: int) -> float:
    """A cell's brightness from 0 to 1, pushed away from that of the cells around it."""
    grey, soft = tones
    value = grey[column, row] / 255
    return min(max(value + (value - soft[column, row] / 255) * 0.55, 0.0), 1.0)


def _figure(x: float, y: float) -> float:
    """How much of a head and shoulders covers a point of a square avatar."""
    head = math.hypot((x - 0.5) / 0.27, (y - 0.4) / 0.38)
    shoulders = math.hypot((x - 0.5) / 0.56, (y - 1.08) / 0.5)
    return 1 - _smooth(min(head, shoulders), 0.72, 1.12)


def _encode(values) -> str:
    return "".join(chr(48 + round(min(max(value, 0.0), 1.0) * LEVELS)) for value in values)


def _still(cells: str, ramp) -> Image.Image:
    """One theme's map as the canvas draws it once it is still, one pixel a cell."""
    width, height = PORTRAIT
    colours = [_rgb(value) for value in ramp]
    out = Image.new("RGBA", (width, height))
    for index, cell in enumerate(cells):
        row, column = divmod(index, width)
        step = min(5, int((ord(cell) - 48) / LEVELS * 5 + _threshold(row, column)))
        if step > 0:
            out.putpixel((column, row), (*colours[step - 1], 255))
    return out


def _rgb(value: str) -> tuple[int, int, int]:
    return tuple(int(value[at : at + 2], 16) for at in (1, 3, 5))
