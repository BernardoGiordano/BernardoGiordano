"""The social card names an image a scraper can decode.

Some link-preview scrapers cannot read WebP, which is the only format
`media.store` writes. So the API hands the page a JPEG twin of the same variant,
written beside the WebP the first time a page needs it, and web/src/head.js
makes it absolute on the site's origin.

The media tree is a temporary directory.
"""

import pytest
from PIL import Image

from app import config, media

NAME = f"{'c' * 32}-960"
STEM = f"2026/10/{NAME}"


@pytest.fixture
def media_root(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    (root / "2026" / "10").mkdir(parents=True)
    monkeypatch.setattr(config, "MEDIA_ROOT", root)
    return root


def _webp(root, mode, colour):
    Image.new(mode, (960, 540), colour).save(root / f"{STEM}.webp", "WEBP")
    return f"{config.MEDIA_URL}/{STEM}.webp"


def test_a_stored_cover_is_shared_as_a_jpeg(media_root):
    image = media.shareable(_webp(media_root, "RGB", (200, 40, 40)))

    assert image == f"{config.MEDIA_URL}/{STEM}.jpg"
    with Image.open(media_root / f"{STEM}.jpg") as written:
        assert written.format == "JPEG"
        assert written.size == (960, 540)

    # The private name it was encoded under is gone.
    assert sorted(path.name for path in (media_root / "2026" / "10").iterdir()) == [
        f"{NAME}.jpg",
        f"{NAME}.webp",
    ]


def test_transparency_is_kept_as_png(media_root):
    url = _webp(media_root, "RGBA", (200, 40, 40, 0))

    assert media.shareable(url) == f"{config.MEDIA_URL}/{STEM}.png"
    with Image.open(media_root / f"{STEM}.png") as written:
        assert written.mode == "RGBA"


def test_the_twin_is_written_once(media_root):
    url = _webp(media_root, "RGB", (200, 40, 40))
    media.shareable(url)
    written = (media_root / f"{STEM}.jpg").stat().st_mtime_ns

    assert media.shareable(url) == f"{config.MEDIA_URL}/{STEM}.jpg"
    assert (media_root / f"{STEM}.jpg").stat().st_mtime_ns == written


def test_a_foreign_cover_is_left_alone(media_root):
    assert media.shareable("https://example.com/cover.jpg") == "https://example.com/cover.jpg"


def test_no_cover_shares_nothing(media_root):
    assert media.shareable("") == ""


def test_a_missing_file_keeps_its_webp(media_root):
    """No twin can be written, and a WebP card is better than no card."""
    url = f"{config.MEDIA_URL}/{STEM}.webp"

    assert media.shareable(url) == url


def test_a_path_outside_the_media_tree_is_not_read(media_root):
    url = f"{config.MEDIA_URL}/../../etc/{NAME}.webp"

    assert media.shareable(url) == url
