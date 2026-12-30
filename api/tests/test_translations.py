"""A post in more than one language.

A translation is a row of its own beside the post, so what is worth a test is where
the two have to act as one thing: one entry in the list and the feed, one count of
views, one namespace of slugs. All of it is decided by SQL, so it runs against a real
MySQL.
"""

import re

import pytest

from app import auth, config, db, main, seo

ORIGINAL = "pytest-tradotto"
ENGLISH = "pytest-translated"
OTHER = "pytest-altro"
SLUGS = (ORIGINAL, ENGLISH, OTHER)

READER = {"user-agent": "Mozilla/5.0 (pytest) Gecko/20100101 Firefox/141.0"}
SECOND_READER = {"user-agent": "Mozilla/5.0 (pytest) AppleWebKit/605 Safari/605"}


def _clear():
    with db.connect() as connection:
        marks = ", ".join(["%s"] * len(SLUGS))
        db.execute(connection, f"DELETE FROM visits WHERE scope = 'post' AND ref IN ({marks})", SLUGS)
        db.execute(connection, f"DELETE FROM posts WHERE slug IN ({marks})", SLUGS)
        db.execute(connection, "DELETE FROM visit_marks WHERE created_at > NOW() - INTERVAL 1 DAY")


@pytest.fixture
def writer(client, monkeypatch):
    """A client whose writes are the owner's and whose reads are a visitor's."""
    monkeypatch.setattr(config, "WEB_ROOT", None)
    main.app.dependency_overrides[auth.require_writer] = lambda: {}
    _clear()
    yield client
    main.app.dependency_overrides.pop(auth.require_writer)
    _clear()


@pytest.fixture
def post(writer):
    """A published Italian post, dated so that the list has it on the first page."""
    body = {
        "slug": ORIGINAL, "title": "Tradotto", "summary": "In italiano", "body": "Uno due tre",
        "language": "it", "publishedOn": "2999-01-01", "tags": ["pytest"], "coverUrl": "",
    }
    return writer.post("/api/posts", json=body).json()


def _translate(client, post, language="en", method="POST", **changes):
    body = {"slug": ENGLISH, "title": "Translated", "summary": "In English", "body": "One two three", "draft": False}
    return client.request(method, f"/api/posts/{post['id']}/translations/{language}", json={**body, **changes})


def _row(client):
    rows = client.get("/api/posts").json()["rows"]
    return [row for row in rows if row["slug"] in SLUGS]


def _versions(answer):
    return [(version["language"], version["slug"]) for version in answer["versions"]]


def test_a_post_in_one_language_is_its_only_version(client, post):
    assert _versions(client.get(f"/api/posts/{ORIGINAL}").json()) == [("it", ORIGINAL)]


def test_each_slug_answers_in_its_own_language(client, post):
    assert _translate(client, post).status_code == 201

    italian = client.get(f"/api/posts/{ORIGINAL}").json()
    english = client.get(f"/api/posts/{ENGLISH}").json()

    assert (italian["title"], italian["language"], italian["body"]) == ("Tradotto", "it", "Uno due tre")
    assert (english["title"], english["language"], english["body"]) == ("Translated", "en", "One two three")
    # What the translation has no say in.
    for shared in ("id", "tags", "publishedOn", "coverUrl"):
        assert english[shared] == italian[shared]
    assert _versions(italian) == _versions(english) == [("it", ORIGINAL), ("en", ENGLISH)]


def test_the_list_has_one_entry_for_all_the_languages(client, post):
    before = client.get("/api/posts").json()["total"]
    _translate(client, post)
    after = client.get("/api/posts").json()["total"]

    rows = _row(client)
    assert before == after
    assert [row["slug"] for row in rows] == [ORIGINAL]
    assert _versions(rows[0]) == [("it", ORIGINAL), ("en", ENGLISH)]


def test_a_draft_translation_is_the_owners_alone(client, post, monkeypatch):
    _translate(client, post, draft=True)

    assert client.get(f"/api/posts/{ENGLISH}").status_code == 404
    assert _versions(client.get(f"/api/posts/{ORIGINAL}").json()) == [("it", ORIGINAL)]
    assert f"/blog/{ENGLISH}" not in [path for path, _ in seo.routes()]

    monkeypatch.setattr(auth, "current", lambda connection, request: {})
    assert client.get(f"/api/posts/{ENGLISH}").json()["draft"] is True
    assert _versions(_row(client)[0]) == [("it", ORIGINAL), ("en", ENGLISH)]


def test_a_draft_post_takes_its_translation_with_it(client, post, monkeypatch):
    _translate(client, post)
    client.put(f"/api/posts/{post['id']}", json={"draft": True})

    assert client.get(f"/api/posts/{ENGLISH}").status_code == 404
    assert f"/blog/{ENGLISH}" not in [path for path, _ in seo.routes()]
    assert client.post("/api/visits", json={"scope": "post", "ref": ENGLISH}, headers=READER).status_code == 404

    monkeypatch.setattr(auth, "current", lambda connection, request: {})
    english = client.get(f"/api/posts/{ENGLISH}").json()
    assert english["draft"] is False
    assert [version["draft"] for version in english["versions"]] == [True, True]


def test_no_two_versions_share_a_slug(client, post):
    other = client.post("/api/posts", json={"slug": OTHER, "title": "Altro", "publishedOn": "2999-01-01"}).json()

    assert _translate(client, post, slug=OTHER).json() == {"detail": "slug_taken"}
    assert _translate(client, post, slug=ORIGINAL).json() == {"detail": "slug_taken"}

    assert _translate(client, post).status_code == 201
    assert _translate(client, post, method="PUT", title="Again").json()["title"] == "Again"
    assert _translate(client, post, method="PUT", slug=ORIGINAL).json() == {"detail": "slug_taken"}
    assert _translate(client, other).json() == {"detail": "slug_taken"}
    for write in (
        client.post("/api/posts", json={"slug": ENGLISH, "title": "x", "publishedOn": "2999-01-01"}),
        client.put(f"/api/posts/{other['id']}", json={"slug": ENGLISH}),
        client.put(f"/api/posts/{post['id']}", json={"slug": ENGLISH}),
    ):
        assert write.status_code == 409


def test_no_two_versions_share_a_language(client, post):
    assert _translate(client, post, language="it").json() == {"detail": "language_taken"}

    _translate(client, post)
    refused = client.put(f"/api/posts/{post['id']}", json={"language": "en"})
    assert (refused.status_code, refused.json()) == (409, {"detail": "language_taken"})


def test_a_page_opened_before_the_translation_cannot_write_over_it(client, post):
    assert _translate(client, post, method="PUT").status_code == 404
    _translate(client, post)

    assert _translate(client, post, slug=OTHER, title="From a stale page").json() == {"detail": "language_taken"}
    assert client.get(f"/api/posts/{ENGLISH}").json()["title"] == "Translated"


def test_the_owner_reads_what_was_just_written(client, post, monkeypatch):
    for path in ("/api/posts", f"/api/posts/{ORIGINAL}"):
        assert client.get(path).headers["cache-control"] == "private, max-age=60"

    monkeypatch.setattr(auth, "current", lambda connection, request: {})
    for path in ("/api/posts", f"/api/posts/{ORIGINAL}"):
        assert client.get(path).headers["cache-control"] == "no-store"


def test_the_views_are_the_sum_wherever_they_are_shown(client, post):
    _translate(client, post)

    def visit(slug, reader):
        return client.post("/api/visits", json={"scope": "post", "ref": slug}, headers=reader).json()["views"]

    assert visit(ORIGINAL, READER) == 1
    assert visit(ENGLISH, SECOND_READER) == 2

    assert client.get(f"/api/posts/{ORIGINAL}").json()["views"] == 2
    assert client.get(f"/api/posts/{ENGLISH}").json()["views"] == 2
    assert _row(client)[0]["views"] == 2


def test_a_reader_who_swaps_language_is_one_view(client, post):
    _translate(client, post)

    for slug in (ENGLISH, ORIGINAL, ENGLISH):
        answer = client.post("/api/visits", json={"scope": "post", "ref": slug}, headers=READER)
        assert answer.json() == {"views": 1}


def test_deleting_a_translation_leaves_the_post(client, post):
    _translate(client, post)

    assert client.delete(f"/api/posts/{post['id']}/translations/en").status_code == 204
    assert client.get(f"/api/posts/{ENGLISH}").status_code == 404
    assert _versions(client.get(f"/api/posts/{ORIGINAL}").json()) == [("it", ORIGINAL)]


def test_deleting_the_post_deletes_its_translations(client, post):
    _translate(client, post)
    client.delete(f"/api/posts/{post['id']}")

    assert client.get(f"/api/posts/{ENGLISH}").status_code == 404


def test_the_sitemap_names_every_language_on_every_version(client, post):
    _translate(client, post)

    entries = re.findall(r"<url>.*?</url>", seo.sitemap())
    pair = [entry for entry in entries if any(f"/blog/{slug}</loc>" in entry for slug in SLUGS)]

    assert len(pair) == 2
    for entry in pair:
        links = dict(re.findall(r'hreflang="([^"]+)" href="([^"]+)"', entry))
        assert links == {
            "it": f"{config.SITE_ORIGIN}/blog/{ORIGINAL}",
            "en": f"{config.SITE_ORIGIN}/blog/{ENGLISH}",
            "x-default": f"{config.SITE_ORIGIN}/blog/{ENGLISH}",
        }
    assert all("hreflang" not in entry for entry in entries if "/blog/" not in entry)


def test_a_post_in_one_language_has_no_alternates(client, post):
    entry = next(entry for entry in re.findall(r"<url>.*?</url>", seo.sitemap()) if ORIGINAL in entry)

    assert "hreflang" not in entry


def test_the_feed_has_the_post_once_and_names_the_translation(client, post):
    _translate(client, post)

    items = [item for item in re.findall(r"<item>.*?</item>", seo.feed(), re.S) if "pytest-" in item]

    assert len(items) == 1
    assert f"<link>{config.SITE_ORIGIN}/blog/{ORIGINAL}</link>" in items[0]
    assert f"English: {config.SITE_ORIGIN}/blog/{ENGLISH}</description>" in items[0]
