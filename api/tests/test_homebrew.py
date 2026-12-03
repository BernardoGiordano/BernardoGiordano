"""Homebrew's install count, read out of the public 365-day analytics feed.

The feed is the only source for a tap formula, and its shape has two traps worth
a test: counts are strings with thousands separators, and a formula with no
installs is absent rather than listed as zero.
"""

import httpx

from app import packages


FEED = {
    "category": "formula_install",
    "items": [
        {"number": 1, "formula": "wget", "count": "1,234,567", "percent": "1.2"},
        {"number": 2, "formula": "bernardogiordano/tap/vade", "count": "42", "percent": "0"},
    ],
}


def _client(status=200, body=None):
    def answer(request):
        assert str(request.url) == packages.HOMEBREW_INSTALLS
        return httpx.Response(status, json=body if body is not None else FEED)

    return httpx.Client(transport=httpx.MockTransport(answer))


def test_reads_a_tap_formula():
    assert packages._homebrew_installs(_client(), "bernardogiordano/tap/vade") == 42


def test_strips_thousands_separators():
    assert packages._homebrew_installs(_client(), "wget") == 1234567


def test_a_formula_missing_from_the_feed_had_no_installs():
    assert packages._homebrew_installs(_client(), "bernardogiordano/tap/other") == 0


def test_a_failed_request_is_unknown_not_zero():
    """None keeps yesterday's number in `package_stats`; zero would overwrite it."""
    assert packages._homebrew_installs(_client(status=503, body={}), "wget") is None


def test_links_a_core_formula_to_its_page():
    assert packages.url("homebrew", "wget") == "https://formulae.brew.sh/formula/wget"


def test_links_a_tap_formula_to_its_tap():
    assert (
        packages.url("homebrew", "bernardogiordano/tap/vade")
        == "https://github.com/bernardogiordano/homebrew-tap"
    )
