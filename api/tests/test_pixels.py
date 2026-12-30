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


def _shown(answer):
    """Which cells of the photograph and of the still each frame shows."""
    columns, rows = answer["columns"], answer["rows"]
    with Image.open(config.MEDIA_ROOT / answer["mask"][len(config.MEDIA_URL) + 1 :]) as drawn:
        alpha = drawn.convert("RGBA").getchannel("A")
    assert alpha.size == (2 * columns + answer["spill"], rows * answer["frames"])
    frames = [alpha.crop((0, top, alpha.width, top + rows)) for top in range(0, alpha.height, rows)]
    return [
        (frame.crop((0, 0, columns, rows)).tobytes(), frame.crop((columns, 0, frame.width, rows)))
        for frame in frames
    ]


@pytest.mark.parametrize(("box", "beside"), [(pixels.ART, "right"), (pixels.POST, "left")])
def test_a_cover_comes_together_one_cell_at_a_time(media_root, box, beside):
    answer = pixels.dissolve(_stored(media_root, _photo((960, 700))), box)
    columns, rows, spill = answer["columns"], answer["rows"], answer["spill"]
    frames = _shown(answer)

    edge = columns if beside == "right" else 0
    spilled = [still.crop((edge, 0, edge + spill, rows)).tobytes() for _, still in frames]
    photographs = [photograph for photograph, _ in frames]

    with Image.open(config.MEDIA_ROOT / answer["url"][len(config.MEDIA_URL) + 1 :]) as drawn:
        still = drawn.convert("RGBA").getchannel("A").resize((columns + spill, rows), Image.NEAREST)
    assert spilled[0] == still.crop((edge, 0, edge + spill, rows)).tobytes(), "the broken cover is its still"
    assert set(photographs[-1]) == {255}, "the whole cover is all photograph"
    assert set(spilled[-1]) == {0}, "and has nothing beside it"
    for before, after in zip(photographs, photographs[1:]):
        assert all(b <= a for b, a in zip(before, after)), "a cell that has turned stays turned"
    for before, after in zip(spilled, spilled[1:]):
        assert all(b >= a for b, a in zip(before, after)), "a pixel that has gone stays gone"


def test_the_still_leaves_no_line_at_the_edge_of_a_whole_cover(media_root):
    answer = pixels.dissolve(_stored(media_root, _photo((960, 700))), pixels.ART)

    _, still = _shown(answer)[-1]
    last = answer["columns"] - 1
    assert still.crop((last, 0, last + 1, answer["rows"])).getextrema() == (0, 0)


def test_covers_of_one_size_share_a_mask(media_root):
    first = pixels.dissolve(_stored(media_root, _photo((960, 700))), pixels.ART)
    second = pixels.dissolve(_stored(media_root, _photo((480, 350)), 480), pixels.ART)
    flipped = pixels.dissolve(_stored(media_root, _photo((960, 700))), pixels.POST)

    assert first["url"] != second["url"]
    assert first["mask"] == second["mask"] != flipped["mask"]
    assert media.base_of(first["mask"]) is None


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


@pytest.mark.parametrize(("box", "beside"), [(pixels.ART, "right"), (pixels.POST, "left")])
def test_a_cover_without_a_background_gets_none(media_root, box, beside):
    logo = Image.new("RGBA", (960, 700))
    logo.paste((200, 0, 0, 255), (0, 300, 960, 400))
    answer = pixels.dissolve(_stored(media_root, logo), box)
    columns, rows, spill = answer["columns"], answer["rows"], answer["spill"]

    with Image.open(config.MEDIA_ROOT / answer["url"][len(config.MEDIA_URL) + 1 :]) as drawn:
        cells = drawn.convert("RGBA").resize((columns + spill, rows), Image.NEAREST)
    edge = 0 if beside == "right" else spill
    alpha = cells.getchannel("A")

    assert answer["ground"] == "#00000000"
    assert alpha.crop((edge, 0, edge + columns, rows // 3)).getextrema() == (0, 0), "nothing above the logo"
    assert alpha.crop((edge, rows // 2, edge + columns, rows // 2 + 1)).getextrema()[1] == 255
    # WebP is lossy, so the colour comes back within a few steps.
    seen = [colour for _, colour in cells.getcolors(columns * rows * 2) if colour[3] == 255]
    assert seen and all(red > 150 and blue < 60 for red, _, blue, _ in seen), "the pixels are the logo's own red"


def test_the_still_does_not_show_through_a_cover_without_a_background(media_root):
    solid = pixels.dissolve(_stored(media_root, _photo((960, 700))), pixels.POST)
    clear = pixels.dissolve(_stored(media_root, Image.new("RGBA", (480, 350), (200, 0, 0, 90)), 480), pixels.POST)

    assert clear["mask"] != solid["mask"]
    for photograph, still in _shown(clear):
        beneath = still.crop((clear["spill"], 0, still.width, still.height)).tobytes()
        assert all(a != b for a, b in zip(photograph, beneath, strict=True)), "a cell shows one of the two"


def test_a_new_avatar_gets_a_map_and_two_stills(media_root):
    answer = pixels.portrait(_stored(media_root, _photo((480, 480)), 480))

    folder = config.MEDIA_ROOT / "2026" / "12"
    drawn = json.loads((folder / f"{DIGEST}-480.{pixels.VERSION}.json").read_text("utf-8"))
    cells = answer["columns"] * answer["rows"]
    for theme in ("dark", "light"):
        assert len(drawn[theme]) == cells
        assert all(0 <= ord(cell) - 48 <= pixels.LEVELS for cell in drawn[theme])
        with Image.open(folder / answer[theme].rpartition("/")[2]) as still:
            assert still.size == (answer["columns"], answer["rows"])


def _cells(drawn, theme, columns):
    """One theme's map as rows of brightness, from 0 to LEVELS."""
    values = [ord(cell) - 48 for cell in drawn[theme]]
    return [values[at : at + columns] for at in range(0, len(values), columns)]


def test_nothing_is_drawn_around_a_cut_out_figure():
    picture = Image.new("RGBA", (480, 480))
    picture.paste(_photo((160, 240)), (160, 120))
    drawn = pixels._portrait_map(picture)

    for theme in ("dark", "light"):
        rows = _cells(drawn, theme, drawn["w"])
        assert any(rows[60]), "the figure is drawn"
        assert not any(map(any, rows[:30])), "above it"
        assert not any(row[column] for row in rows for column in (*range(55), *range(125, 164))), "beside it"


def test_a_picture_without_transparency_needs_none():
    photo = _photo((480, 480))
    rounded = photo.convert("RGBA")
    rounded.paste((0, 0, 0, 0), (0, 0, 40, 40))

    assert not pixels._cut_out(photo)
    assert not pixels._cut_out(photo.convert("RGBA"))
    assert not pixels._cut_out(rounded), "a corner is no outline"
    assert pixels._portrait_map(photo.convert("RGBA")) == pixels._portrait_map(photo)

    ground = _cells(pixels._portrait_map(photo), "light", pixels.PORTRAIT[0])
    assert any(ground[40][20:40]), "the ground of an opaque picture is still drawn"


def test_a_hand_cut_map_wins(media_root, tmp_path_factory, monkeypatch):
    kept = tmp_path_factory.mktemp("portraits")
    width, height = pixels.PORTRAIT
    cells = "o" * (width * height)
    (kept / f"{DIGEST}.json").write_text(json.dumps({"w": width, "h": height, "dark": cells, "light": cells}))
    monkeypatch.setattr(pixels, "HAND_CUT", kept)

    answer = pixels.portrait(_stored(media_root, _photo((480, 480)), 480))

    written = config.MEDIA_ROOT / answer["map"][len(config.MEDIA_URL) + 1 :]
    assert json.loads(written.read_text("utf-8"))["dark"] == cells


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
