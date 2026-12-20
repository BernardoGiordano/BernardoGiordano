"""The document a URL is answered with, picked, rendered once and kept.

Every navigation used to re-read index.html from disk and run a profile query so
render_shell could rewrite the title and append five meta tags — at the head of a
chain the whole page waits behind. What matters now is that the second request
for a URL does neither, that a write the document quotes still shows up, and that
answering arbitrary URLs cannot grow the cache without bound.

The build also writes a document per prerendered route, at <route>/index.html.
A URL gets that document when it exists and the fallback otherwise, and a post
that is no longer published never gets its own.

`describe` is the thing being counted, so it is stubbed: this is about how often
it is called and what it decided, not about what it reads.
"""

import pytest

from app import db, seo

HEAD = '<head><title>santella.dev</title><meta name="description" content="" /></head>'
FALLBACK = f"<html>{HEAD}<body><app-root></app-root></body></html>"


def _prerender(web_root, route, body):
    document = web_root.joinpath(*route.split("/")[1:], "index.html")
    document.parent.mkdir(parents=True, exist_ok=True)
    document.write_text(f"<html>{HEAD}<body><app-root>{body}</app-root></body></html>", "utf-8")
    return document


@pytest.fixture
def web_root(tmp_path):
    (tmp_path / "index.html").write_text(FALLBACK, "utf-8")
    return tmp_path


@pytest.fixture
def unpublished():
    """The post paths `describe` reports as not published."""
    return set()


@pytest.fixture
def described(monkeypatch, unpublished):
    """`describe`, stubbed, with the paths it was asked about."""
    seen = []

    def describe(path):
        seen.append(path)
        return seo.Head(f"title {path}", f"description {path}", None, unpublished=path in unpublished)

    monkeypatch.setattr(seo, "describe", describe)
    seo.forget_shells()
    yield seen
    seo.forget_shells()


def test_second_request_for_a_path_renders_nothing(web_root, described):
    first = seo.shell(web_root, "/projects")
    second = seo.shell(web_root, "/projects")

    assert first == second
    assert described == ["/projects"]
    assert "title /projects" in first


def test_each_url_gets_its_own_document(web_root, described):
    projects = seo.shell(web_root, "/projects")
    art = seo.shell(web_root, "/art")

    assert projects != art
    assert described == ["/projects", "/art"]
    assert seo.shell(web_root, "/art") == art
    assert described == ["/projects", "/art"]


def test_a_write_is_visible_on_the_next_request(web_root, described):
    seo.shell(web_root, "/blog/a-post")
    seo.forget_shells()
    seo.shell(web_root, "/blog/a-post")

    assert described == ["/blog/a-post", "/blog/a-post"]


def test_an_edited_document_is_reread(web_root, described):
    before = seo.shell(web_root, "/cv")
    (web_root / "index.html").write_text(
        '<html><head><title>santella.dev</title>'
        '<meta name="description" content="" /><meta name="build" content="2" /></head>'
        "<body></body></html>",
        "utf-8",
    )
    after = seo.shell(web_root, "/cv")

    assert 'name="build"' not in before
    assert 'name="build"' in after


def test_invented_urls_cannot_grow_it(web_root, described):
    for number in range(seo._SHELL_LIMIT + 50):
        seo.shell(web_root, f"/nothing-here-{number}")

    assert len(seo._shells) == seo._SHELL_LIMIT
    # The oldest went first, and the most recent is still there.
    assert "/nothing-here-0" not in seo._shells
    assert f"/nothing-here-{seo._SHELL_LIMIT + 49}" in seo._shells


def test_a_prerendered_route_gets_its_own_document(web_root, described):
    _prerender(web_root, "/projects", "<p>the rows</p>")

    projects = seo.shell(web_root, "/projects")
    art = seo.shell(web_root, "/art")

    assert "<p>the rows</p>" in projects
    assert "<title>title /projects</title>" in projects
    assert 'property="og:url"' in projects
    assert "<app-root></app-root>" in art


def test_the_front_door_gets_the_document_it_redirects_to(web_root, described):
    _prerender(web_root, "/projects", "<p>the rows</p>")

    front = seo.shell(web_root, "/")

    assert "<p>the rows</p>" in front
    assert "<title>title /</title>" in front


def test_the_front_door_gets_the_fallback_without_one(web_root, described):
    assert "<app-root></app-root>" in seo.shell(web_root, "/")


def test_a_nested_route_gets_its_own_document(web_root, described):
    _prerender(web_root, "/blog/a-post", "<h1>A post</h1>")

    assert "<h1>A post</h1>" in seo.shell(web_root, "/blog/a-post")
    assert "<app-root></app-root>" in seo.shell(web_root, "/blog")


@pytest.mark.parametrize(
    "path",
    ["/projects/", "/Projects", "/projects/index.html", "/a/../projects", "/assets/projects", "//projects"],
)
def test_only_the_exact_route_gets_the_document(web_root, described, path):
    """Each of these names a document by some other spelling, or would reach
    outside the documents srl writes. All of them get the fallback."""
    _prerender(web_root, "/projects", "<p>the rows</p>")
    _prerender(web_root, "/assets/projects", "<p>not a document</p>")

    assert "<app-root></app-root>" in seo.shell(web_root, path)


def test_an_unpublished_post_gets_the_fallback(web_root, described, unpublished):
    _prerender(web_root, "/blog/withdrawn", "<h1>Withdrawn</h1>")
    unpublished.add("/blog/withdrawn")

    document = seo.shell(web_root, "/blog/withdrawn")

    assert "Withdrawn" not in document
    assert "<app-root></app-root>" in document
    assert seo.shell(web_root, "/blog/withdrawn") == document
    assert described == ["/blog/withdrawn"]


def test_a_document_written_under_a_running_server_is_picked_up(web_root, described):
    before = seo.shell(web_root, "/cv")
    _prerender(web_root, "/cv", "<p>the cv</p>")
    after = seo.shell(web_root, "/cv")

    assert "<app-root></app-root>" in before
    assert "<p>the cv</p>" in after
    assert described == ["/cv", "/cv"]


def test_only_the_head_is_rewritten(web_root, described):
    _prerender(web_root, "/art", '<svg><title>icon</title></svg><meta name="description" content="body" />')

    document = seo.shell(web_root, "/art")

    assert "<svg><title>icon</title></svg>" in document
    assert '<meta name="description" content="body" />' in document
    assert "<title>title /art</title>" in document
    assert document.index('property="og:title"') < document.index("</head>")


POST = "pytest-shell-post"


@pytest.fixture
def draft():
    """A draft post in the real database, gone again afterwards."""

    def clear():
        with db.connect() as connection:
            db.execute(connection, "DELETE FROM posts WHERE slug = %s", (POST,))

    clear()
    with db.connect() as connection:
        db.execute(
            connection,
            """INSERT INTO posts (slug, title, summary, body, published_on, draft, reading_minutes)
               VALUES (%s, 'Pytest', '', '', CURRENT_DATE, 1, 1)""",
            (POST,),
        )
    yield POST
    clear()


def test_describe_marks_a_post_that_is_not_published(draft):
    assert seo.describe(f"/blog/{draft}").unpublished
    assert seo.describe("/blog/no-such-post-here").unpublished

    with db.connect() as connection:
        db.execute(connection, "UPDATE posts SET draft = 0 WHERE slug = %s", (draft,))

    assert not seo.describe(f"/blog/{draft}").unpublished
    assert not seo.describe("/blog").unpublished
    assert not seo.describe("/blog/tag/review").unpublished
