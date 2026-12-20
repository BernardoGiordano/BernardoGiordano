"""The documents, rendered again after a write.

`srl prerender` is replaced by a script that records what it was asked for and
writes a document per route, so this is about which routes a write names, how a
burst of writes becomes one run, what lands in the served tree, and what happens
when a run fails. `seo.routes` and `seo.describe` are stubbed, since no database
is read.
"""

import importlib
import json
import pkgutil
import sys
import time

import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import config, main, routers, seo, snapshots

PUBLISHED = ["/projects", "/art", "/cv", "/blog", "/blog/a-post"]

FALLBACK = "<html><head><title>x</title></head><body><app-root></app-root></body></html>"

FAKE_SRL = """#!{python}
import json, os, sys, time
routes = [value for flag, value in zip(sys.argv, sys.argv[1:]) if flag == "--route"]
out = sys.argv[sys.argv.index("--out") + 1]
with open("runs.jsonl", "a") as runs:
    runs.write(json.dumps({{"argv": sys.argv[1:], "routes": routes, "env": sorted(os.environ)}}) + "\\n")
if "/slow" in routes:
    time.sleep(60)
if "/art" in routes and os.path.exists("art-fails"):
    sys.exit(1)
if os.path.exists("deploy-lands"):
    with open(os.path.join("served", "index.html"), "w") as fallback:
        fallback.write("the next build")
for route in routes:
    folder = os.path.join(out, *route.split("/")[1:])
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "index.html"), "w") as document:
        document.write("<html><head><title>x</title></head><body>rendered " + route + "</body></html>")
"""


@pytest.fixture
def render_root(tmp_path, monkeypatch):
    srl = tmp_path / "node_modules" / ".bin" / "srl"
    srl.parent.mkdir(parents=True)
    srl.write_text(FAKE_SRL.format(python=sys.executable), "utf-8")
    srl.chmod(0o755)
    public = tmp_path / "dist" / "web" / "public"
    public.mkdir(parents=True)
    (public / "index.html").write_text(FALLBACK, "utf-8")
    served = tmp_path / "served"
    served.mkdir()
    (served / "index.html").write_text(FALLBACK, "utf-8")
    monkeypatch.setattr(config, "RENDER_ROOT", tmp_path)
    monkeypatch.setattr(config, "WEB_ROOT", served)
    monkeypatch.setattr(config, "API_ORIGIN", "http://127.0.0.1:8001")
    monkeypatch.setattr(snapshots, "SETTLE_SECONDS", 0.2)
    monkeypatch.setattr(seo, "routes", lambda: [(path, None) for path in PUBLISHED])
    monkeypatch.setattr(seo, "describe", lambda path: seo.Head(f"title {path}", "", None))
    snapshots.start()
    yield tmp_path
    snapshots.stop()


def _runs(root, count):
    """The runs so far, once there are `count` of them."""
    file = root / "runs.jsonl"
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        runs = [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []
        if len(runs) >= count:
            return runs
        time.sleep(0.02)
    raise AssertionError(f"waited for {count} runs, saw {runs}")


def test_a_burst_of_writes_is_one_run(render_root):
    snapshots.changed("/blog", "/blog/a-post")
    snapshots.changed("/art")
    snapshots.changed("/blog")

    (run,) = _runs(render_root, 1)

    assert run["routes"] == ["/art", "/blog", "/blog/a-post"]
    time.sleep(0.5)
    assert len(_runs(render_root, 1)) == 1


def test_the_command_names_the_build_a_staging_directory_and_this_process(render_root):
    snapshots.changed("/cv")

    (run,) = _runs(render_root, 1)

    staging = run["argv"][4]
    assert run["argv"] == [
        "prerender",
        "--artifact", str(render_root / "dist" / "web"),
        "--out", staging,
        "--route", "/cv",
        "--proxy", "/api/=http://127.0.0.1:8001",
        "--proxy", "/auth/=http://127.0.0.1:8001",
        "--proxy", "/media/=http://127.0.0.1:8001",
    ]
    assert staging != str(render_root / "served")


def _settled(file, text):
    """`file`'s content, once it holds `text`."""
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if file.exists() and text in (content := file.read_text("utf-8")):
            return content
        time.sleep(0.02)
    raise AssertionError(f"{file} never held {text!r}")


def test_a_rendered_document_is_finished_and_put_in_place(render_root):
    snapshots.changed("/blog/a-post")

    document = _settled(render_root / "served" / "blog" / "a-post" / "index.html", "rendered")

    assert "rendered /blog/a-post" in document
    assert "<title>title /blog/a-post</title>" in document
    assert 'property="og:title"' in document


def test_a_deploy_during_a_render_drops_its_documents(render_root):
    (render_root / "deploy-lands").touch()
    snapshots.changed("/cv")

    _runs(render_root, 1)
    time.sleep(0.5)

    assert not (render_root / "served" / "cv").exists()


def test_a_post_withdrawn_during_a_render_gets_no_document(render_root, monkeypatch):
    snapshots.changed("/blog/a-post")
    _runs(render_root, 1)
    monkeypatch.setattr(seo, "routes", lambda: [(path, None) for path in PUBLISHED if path != "/blog/a-post"])
    snapshots.changed("/blog")

    _runs(render_root, 2)
    time.sleep(0.5)

    assert not (render_root / "served" / "blog" / "a-post").exists()
    assert (render_root / "served" / "blog" / "index.html").exists()


def test_chrome_never_sees_the_database_password(render_root, monkeypatch):
    monkeypatch.setenv("DB_PASSWORD", "secret")
    snapshots.changed("/cv")

    (run,) = _runs(render_root, 1)

    assert "DB_PASSWORD" not in run["env"]
    assert "PATH" in run["env"]


def test_everything_is_every_published_route(render_root):
    snapshots.everything_changed()

    assert _runs(render_root, 1)[0]["routes"] == PUBLISHED


def test_a_draft_is_not_rendered(render_root):
    snapshots.changed("/blog/a-draft")
    time.sleep(0.5)
    snapshots.changed("/blog", "/blog/a-draft")

    (run,) = _runs(render_root, 1)

    assert run["routes"] == ["/blog"]


def test_one_failing_route_does_not_hold_the_others_back(render_root):
    (render_root / "art-fails").touch()
    snapshots.changed("/art", "/cv")

    runs = _runs(render_root, 3)

    assert [run["routes"] for run in runs] == [["/art", "/cv"], ["/art"], ["/cv"]]


def test_stopping_ends_a_run_in_progress(render_root, monkeypatch):
    monkeypatch.setattr(seo, "routes", lambda: [("/slow", None)])
    snapshots.changed("/slow")
    _runs(render_root, 1)

    started = time.monotonic()
    snapshots.stop()

    assert time.monotonic() - started < 5


def test_without_a_web_root_nothing_runs(monkeypatch):
    monkeypatch.setattr(config, "WEB_ROOT", None)
    snapshots.start()
    snapshots.changed("/cv")
    snapshots.everything_changed()

    assert snapshots._worker is None


def test_without_a_renderer_heads_are_written_again(render_root, monkeypatch):
    snapshots.stop()
    monkeypatch.setattr(config, "RENDER_ROOT", None)
    cv = render_root / "served" / "cv" / "index.html"
    cv.parent.mkdir()
    cv.write_text(seo.write_head(FALLBACK, "/cv", seo.Head("Old", "", None)), "utf-8")
    snapshots.start()

    snapshots.everything_changed()

    document = _settled(cv, "title /cv")
    assert "Old" not in document
    assert not (render_root / "runs.jsonl").exists()


@pytest.fixture
def followed(monkeypatch):
    """What `follow` asked for, without a worker."""
    seen = []
    monkeypatch.setattr(snapshots, "changed", lambda *routes: seen.append(routes))
    monkeypatch.setattr(snapshots, "everything_changed", lambda: seen.append("everything"))
    return seen


def test_only_a_write_that_succeeded_is_followed(followed):
    art = APIRouter(prefix="/art", dependencies=[snapshots.follow("/art")])
    rail = APIRouter(prefix="/rail", dependencies=[snapshots.follow()])

    @art.get("")
    def read():
        return {}

    @art.put("")
    def write():
        assert followed == [], "the endpoint ran first"
        return {}

    @art.delete("")
    def refuse():
        raise HTTPException(status_code=404)

    @rail.post("")
    def rail_write():
        return {}

    app = FastAPI()
    app.include_router(art)
    app.include_router(rail)
    client = TestClient(app)

    client.get("/art")
    assert client.delete("/art").status_code == 404
    assert followed == []
    client.put("/art")
    assert followed == [("/art",)]
    client.post("/rail")
    assert followed == [("/art",), "everything"]


def test_an_unauthenticated_write_is_not_followed(followed):
    client = TestClient(main.app)

    assert client.put("/api/art/1", json={"title": "x"}).status_code in (401, 403)
    assert followed == []


def test_every_content_router_is_followed():
    """A router added later has to say which pages it shows up on. Posts name their
    own routes, because those depend on the slug. An upload shows nowhere until a
    row refers to it, a visit is caught by the sweep, and a session shows nowhere."""
    apart = {"posts", "session", "upload", "visits"}
    names = {module.name for module in pkgutil.iter_modules(routers.__path__)}

    unfollowed = [
        name
        for name in sorted(names - apart)
        if not any(
            dependency.dependency.__module__ == snapshots.__name__
            for dependency in importlib.import_module(f"app.routers.{name}").router.dependencies
        )
    ]

    assert apart < names
    assert unfollowed == []
