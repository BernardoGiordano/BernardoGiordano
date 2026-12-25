"""The pixel treatment of an upload.

A page asks for a cover's dissolving copy or an avatar's brightness map, and the API
writes it beside the picture the first time. The media tree is a temporary directory.
"""

import json

import pytest
from PIL import Image

from app import config, media, pixels

DIGEST = "d" * 32


@pytest.fixture
def media_root(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    (root / "2026" / "12").mkdir(parents=True)
    monkeypatch.setattr(config, "MEDIA_ROOT", root)
    monkeypatch.setattr(pixels, "_known", {})
    return root


def _stored(root, image, width=960):
    image.save(root / "2026" / "12" / f"{DIGEST}-{width}.webp", "WEBP")
    return f"{config.MEDIA_URL}/2026/12/{DIGEST}-{width}.webp"


def _photo(size):
    """A picture with an edge of more than one colour."""
    return Image.linear_gradient("L").resize(size).convert("RGB")


@pytest.mark.parametrize(
    ("size", "box", "cells"),
    [
        ((960, 960), pixels.ART, (84, 84)),
        ((960, 863), pixels.ART, (84, 76)),
        ((438, 728), pixels.ART, (58, 96)),
        ((960, 237), pixels.POST, (76, 50)),
        ((960, 1280), pixels.POST, (76, 54)),
    ],
)
def test_a_cover_is_fitted_to_its_box(media_root, size, box, cells):
    answer = pixels.dissolve(_stored(media_root, _photo(size)), box)

    assert (answer["columns"], answer["rows"]) == cells
    assert answer["spill"] == cells[0] // 2
    with Image.open(config.MEDIA_ROOT / answer["url"][len(config.MEDIA_URL) + 1 :]) as drawn:
        assert drawn.size == ((cells[0] + answer["spill"]) * pixels.CELL, cells[1] * pixels.CELL)


@pytest.mark.parametrize(("box", "whole", "gone"), [(pixels.ART, 0, -1), (pixels.POST, -1, 0)])
def test_a_cover_is_whole_on_one_side_and_gone_on_the_other(media_root, box, whole, gone):
    answer = pixels.dissolve(_stored(media_root, _photo((960, 700))), box)

    with Image.open(config.MEDIA_ROOT / answer["url"][len(config.MEDIA_URL) + 1 :]) as drawn:
        alpha = drawn.convert("RGBA").getchannel("A")
        columns = [alpha.crop((x, 0, x + 1, alpha.height)).getextrema() for x in (0, alpha.width - 1)]
    assert columns[whole] == (255, 255)
    assert columns[gone][0] == 0


def test_a_cover_says_which_ground_it_was_padded_with(media_root):
    logo = Image.new("RGB", (960, 240), (240, 240, 250))
    logo.paste((200, 0, 0), (300, 100, 660, 140))

    # WebP is lossy, so the colour comes back within a step or two.
    ground = pixels.dissolve(_stored(media_root, logo), pixels.POST)["ground"]
    assert all(abs(int(ground[at : at + 2], 16) - want) < 4 for at, want in ((1, 240), (3, 240), (5, 250)))

    pixels._known.clear()
    assert pixels.dissolve(_stored(media_root, _photo((960, 700)), 480), pixels.POST)["ground"] == ""


def test_a_logo_is_padded_and_a_photograph_is_cropped():
    logo = Image.new("RGB", (960, 240), (240, 240, 250))
    logo.paste((200, 0, 0), (0, 100, 960, 140))
    framed = Image.new("RGB", (960, 240), (240, 240, 250))
    framed.paste((200, 0, 0), (300, 100, 660, 140))

    assert pixels._plain_ground(framed) == (240, 240, 250)
    assert pixels._plain_ground(logo) is None, "the red runs off its edge"
    # Padded, the ground is above and below the whole width of the logo.
    assert pixels._fitted(framed, (240, 240, 250), 76, 50).getpixel((300, 4)) == (240, 240, 250)


def test_a_new_avatar_gets_a_map_and_a_still(media_root):
    answer = pixels.portrait(_stored(media_root, _photo((480, 480)), 480))

    folder = config.MEDIA_ROOT / "2026" / "12"
    drawn = json.loads((folder / f"{DIGEST}-480.{pixels.VERSION}.json").read_text("utf-8"))
    cells = drawn["cells"]
    assert len(cells) == answer["columns"] * answer["rows"]
    assert all(cell == pixels.BARE or 0 <= ord(cell) - 48 <= pixels.LEVELS for cell in cells)
    with Image.open(folder / answer["still"].rpartition("/")[2]) as still:
        assert still.size == (answer["columns"], answer["rows"])


def test_a_portrait_is_solid_in_the_middle_and_open_at_its_edges():
    width, height = pixels.PORTRAIT
    cells = pixels._portrait_map(Image.new("RGB", (480, 480), (0, 0, 0)))["cells"]
    alpha = pixels._still(cells).getchannel("A")

    # Black, and painted all the same, or the shadows of a face would show the page.
    assert alpha.crop((70, 40, 100, 80)).getextrema() == (255, 255)
    assert alpha.crop((0, 0, 1, height)).getextrema() == (0, 0)
    assert alpha.crop((0, height - 1, width, height)).getextrema() == (0, 0)


def test_a_hand_cut_map_wins(media_root, tmp_path_factory, monkeypatch):
    kept = tmp_path_factory.mktemp("portraits")
    width, height = pixels.PORTRAIT
    cells = "o" * (width * height)
    (kept / f"{DIGEST}.json").write_text(json.dumps({"w": width, "h": height, "cells": cells}))
    monkeypatch.setattr(pixels, "HAND_CUT", kept)

    answer = pixels.portrait(_stored(media_root, _photo((480, 480)), 480))

    written = config.MEDIA_ROOT / answer["map"][len(config.MEDIA_URL) + 1 :]
    assert json.loads(written.read_text("utf-8"))["cells"] == cells


def test_the_files_are_written_once_and_leave_nothing_behind(media_root):
    url = _stored(media_root, _photo((960, 960)))
    answer = pixels.dissolve(url, pixels.ART)
    drawn = config.MEDIA_ROOT / answer["url"][len(config.MEDIA_URL) + 1 :]
    written = drawn.stat().st_mtime_ns

    pixels._known.clear()
    assert pixels.dissolve(url, pixels.ART) == answer
    assert drawn.stat().st_mtime_ns == written
    assert len(list(drawn.parent.iterdir())) == 2


def test_a_drawn_file_is_no_variant_of_its_picture(media_root):
    answer = pixels.dissolve(_stored(media_root, _photo((960, 960))), pixels.ART)

    assert media.base_of(answer["url"]) is None


@pytest.mark.parametrize(
    "url",
    ["", "https://example.com/cover.jpg", f"{config.MEDIA_URL}/2026/12/{'e' * 32}-960.webp"],
)
def test_a_picture_it_cannot_read_has_no_pixels(media_root, url):
    assert pixels.dissolve(url, pixels.ART) is None
    assert pixels.portrait(url) is None
