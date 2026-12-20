"""The finished documents: their heads, where they sit, and how they get there.

nginx serves a finished document as a file, so what matters is what is on disk.
Every document carries the head for its URL, a route that is not published has no
document, and a deploy puts a whole build's documents in place or none.

`describe` is stubbed except in the last test, because what it reads is not the
subject here. `seo.routes` is stubbed with the published routes.
"""

import os
import stat

import pytest
from fastapi.testclient import TestClient

from app import config, db, main, seo, snapshots

HEAD = '<head>\n    <title>santella.dev</title>\n    <meta name="description" content="" />\n  </head>'
FALLBACK = f"<html>{HEAD}<body><app-root></app-root></body></html>"


def _page(body):
    return f"<html>{HEAD}<body><app-root>{body}</app-root></body></html>"


def _write(root, route, html):
    file = root.joinpath(*route.split("/")[1:], "index.html")
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(html, "utf-8")
    return file


@pytest.fixture
def published(monkeypatch):
    """The routes `seo.routes` reports as published."""
    routes = {"/projects", "/art", "/cv", "/blog", "/blog/a-post"}
    monkeypatch.setattr(seo, "routes", lambda: [(path, None) for path in sorted(routes)])
    return routes


@pytest.fixture
def described(monkeypatch):
    """`describe`, stubbed, with the paths it was asked about."""
    seen = []

    def describe(path):
        seen.append(path)
        return seo.Head(f"title {path}", f"description {path}", None)

    monkeypatch.setattr(seo, "describe", describe)
    return seen


@pytest.fixture
def web_root(tmp_path, monkeypatch, published, described):
    root = (tmp_path / "served").resolve()
    root.mkdir()
    (root / "index.html").write_text(FALLBACK, "utf-8")
    monkeypatch.setattr(config, "WEB_ROOT", root)
    return root


@pytest.fixture
def build(tmp_path, web_root):
    """A build's public tree, holding the same fallback as the served one."""
    root = (tmp_path / "build").resolve()
    root.mkdir()
    (root / "index.html").write_text(FALLBACK, "utf-8")
    return root


# The head


def test_only_the_head_is_rewritten():
    document = seo.write_head(
        _page('<svg><title>icon</title></svg><meta name="description" content="body" />'),
        "/art",
        seo.Head("Art", "The art", None),
    )

    assert "<svg><title>icon</title></svg>" in document
    assert '<meta name="description" content="body" />' in document
    assert "<title>Art</title>" in document
    assert document.index('property="og:title"') < document.index("</head>")


def test_writing_a_head_twice_gives_the_same_document():
    head = seo.Head("Art", "The art", None)
    once = seo.write_head(_page("<p>art</p>"), "/art", head)

    assert seo.write_head(once, "/art", head) == once
    assert once.count('property="og:title"') == 1


def test_a_new_head_replaces_the_old_one():
    before = seo.write_head(_page(""), "/art", seo.Head("Old", "old", None))
    after = seo.write_head(before, "/art", seo.Head("New", "new", None))

    assert "Old" not in after
    assert after.count('property="og:title"') == 1


# Which document answers a URL


def test_a_route_gets_its_own_document(web_root):
    file = _write(web_root, "/projects", "finished")

    assert snapshots.document("/projects") == file
    assert snapshots.document("/art") is None


def test_the_front_door_gets_the_document_it_redirects_to(web_root):
    assert snapshots.document("/") is None

    file = _write(web_root, "/projects", "finished")

    assert snapshots.document("/") == file


def test_a_nested_route_gets_its_own_document(web_root):
    file = _write(web_root, "/blog/a-post", "finished")

    assert snapshots.document("/blog/a-post") == file
    assert snapshots.document("/blog") is None


@pytest.mark.parametrize(
    "path",
    ["/projects/", "/Projects", "/projects/index.html", "/a/../projects", "/assets/projects", "//projects"],
)
def test_only_the_exact_route_gets_the_document(web_root, path):
    """Each of these names a document by some other spelling, or would reach
    outside the documents srl writes."""
    _write(web_root, "/projects", "finished")
    _write(web_root, "/assets/projects", "not a document")

    assert snapshots.document(path) is None


# Answering a URL, as nginx would without a document


@pytest.fixture
def client(web_root):
    return TestClient(main.app)


def test_a_finished_document_is_served_as_it_is(client, web_root, described):
    _write(web_root, "/projects", "<html>finished</html>")

    response = client.get("/projects")

    assert response.text == "<html>finished</html>"
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert response.headers["etag"]
    assert described == []


def test_a_url_without_a_document_gets_the_fallback_and_its_head(client, described):
    response = client.get("/blog/tag/review")

    assert "<app-root></app-root>" in response.text
    assert "<title>title /blog/tag/review</title>" in response.text
    assert described == ["/blog/tag/review"]


def test_a_head_request_is_answered(client, web_root):
    _write(web_root, "/projects", "<html>finished</html>")

    for path in ("/projects", "/blog/tag/review"):
        response = client.head(path)
        assert response.status_code == 200
        assert response.content == b""


# Putting a document in place


def test_a_document_is_put_in_place_readable_by_nginx(web_root):
    snapshots.put("/blog/new-post", "<html>new</html>")

    file = web_root / "blog" / "new-post" / "index.html"
    assert file.read_text("utf-8") == "<html>new</html>"
    assert stat.S_IMODE(file.stat().st_mode) == 0o644
    assert stat.S_IMODE(file.parent.stat().st_mode) == 0o755
    assert os.listdir(file.parent) == ["index.html"]


def test_a_route_without_a_document_is_refused(web_root):
    with pytest.raises(ValueError):
        snapshots.put("/assets/x", "<html></html>")


def test_withdrawing_removes_what_is_not_published(web_root, published):
    _write(web_root, "/blog/a-post", "a post")
    _write(web_root, "/blog/withdrawn", "withdrawn")
    _write(web_root, "/blog", "the list")
    (web_root / "assets").mkdir()
    (web_root / "assets" / "entry.js").write_text("", "utf-8")

    snapshots.withdraw()

    assert not (web_root / "blog" / "withdrawn").exists()
    assert (web_root / "blog" / "a-post" / "index.html").exists()
    assert (web_root / "blog" / "index.html").exists()
    assert (web_root / "index.html").exists()
    assert (web_root / "assets" / "entry.js").exists()


# A deploy


def test_a_deploy_finishes_the_published_documents_of_its_build(build, web_root):
    _write(build, "/projects", _page("<p>the rows</p>"))
    _write(build, "/blog/a-post", _page("<h1>A post</h1>"))
    _write(build, "/blog/unpublished-since", _page("<h1>Gone</h1>"))

    placed = snapshots.put_build(build)

    assert placed == ["/blog/a-post", "/projects"]
    projects = (web_root / "projects" / "index.html").read_text("utf-8")
    assert "<p>the rows</p>" in projects
    assert "<title>title /projects</title>" in projects
    assert not (web_root / "blog" / "unpublished-since").exists()
    # The build's own copy stays unfinished.
    assert "title /projects" not in (build / "projects" / "index.html").read_text("utf-8")


def test_a_deploy_removes_the_documents_its_build_does_not_have(build, web_root):
    _write(web_root, "/art", "the previous build's")
    _write(build, "/projects", _page(""))

    snapshots.put_build(build)

    assert not (web_root / "art").exists()


def test_a_deploy_needs_the_static_tree_pushed_first(build, web_root):
    (build / "index.html").write_text(FALLBACK.replace("santella.dev", "next build"), "utf-8")
    _write(build, "/projects", _page(""))

    with pytest.raises(RuntimeError, match="another build"):
        snapshots.put_build(build)

    assert not (web_root / "projects").exists()


def test_a_deploy_does_not_finish_the_served_tree_in_place(web_root):
    with pytest.raises(RuntimeError, match="served tree"):
        snapshots.put_build(web_root)


# What `describe` reads

POST = "pytest-head-post"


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


def test_a_post_that_is_not_published_gets_the_sites_head(draft):
    site = seo.describe("/no-such-page")

    assert seo.describe(f"/blog/{draft}") == site
    assert seo.describe("/blog/no-such-post-here") == site

    with db.connect() as connection:
        db.execute(connection, "UPDATE posts SET draft = 0 WHERE slug = %s", (draft,))

    assert seo.describe(f"/blog/{draft}").title.startswith("Pytest — ")
