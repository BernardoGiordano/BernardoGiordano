"""The prerendered documents: where they sit, and how they get there.

nginx serves a document as a file, so what matters is what is on disk. srl writes
each document whole, its head included. A route that is not published has no
document, and a deploy puts a whole build's documents in place or none.

`seo.routes` is stubbed with the published routes.
"""

import os
import stat

import pytest
from fastapi.testclient import TestClient

from app import config, main, seo, snapshots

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
def web_root(tmp_path, monkeypatch, published):
    root = (tmp_path / "served").resolve()
    root.mkdir()
    (root / "index.csr.html").write_text(FALLBACK, "utf-8")
    monkeypatch.setattr(config, "WEB_ROOT", root)
    return root


@pytest.fixture
def build(tmp_path, web_root):
    """A build's public tree, holding the same fallback as the served one."""
    root = (tmp_path / "build").resolve()
    root.mkdir()
    (root / "index.csr.html").write_text(FALLBACK, "utf-8")
    return root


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


def test_a_document_is_served_as_it_is(client, web_root):
    _write(web_root, "/projects", "<html>finished</html>")

    response = client.get("/projects")

    assert response.text == "<html>finished</html>"
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert response.headers["etag"]


def test_a_url_without_a_document_gets_the_fallback_as_it_is(client):
    """The page writes its own head once it runs."""
    response = client.get("/blog/tag/review")

    assert response.text == FALLBACK
    assert response.headers["content-type"] == "text/html; charset=utf-8"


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
    assert (web_root / "index.csr.html").exists()
    assert (web_root / "assets" / "entry.js").exists()


# A deploy


def test_a_deploy_puts_the_published_documents_of_its_build_in_place(build, web_root):
    _write(build, "/projects", _page("<p>the rows</p>"))
    _write(build, "/blog/a-post", _page("<h1>A post</h1>"))
    _write(build, "/blog/unpublished-since", _page("<h1>Gone</h1>"))

    placed = snapshots.put_build(build)

    assert placed == ["/blog/a-post", "/projects"]
    assert (web_root / "projects" / "index.html").read_text("utf-8") == _page("<p>the rows</p>")
    assert not (web_root / "blog" / "unpublished-since").exists()


def test_a_deploy_removes_the_documents_its_build_does_not_have(build, web_root):
    _write(web_root, "/art", "the previous build's")
    _write(build, "/projects", _page(""))

    snapshots.put_build(build)

    assert not (web_root / "art").exists()


def test_a_deploy_needs_the_static_tree_pushed_first(build, web_root):
    (build / "index.csr.html").write_text(FALLBACK.replace("santella.dev", "next build"), "utf-8")
    _write(build, "/projects", _page(""))

    with pytest.raises(RuntimeError, match="another build"):
        snapshots.put_build(build)

    assert not (web_root / "projects").exists()


def test_a_deploy_refuses_the_served_tree_as_its_build(web_root):
    with pytest.raises(RuntimeError, match="served tree"):
        snapshots.put_build(web_root)
