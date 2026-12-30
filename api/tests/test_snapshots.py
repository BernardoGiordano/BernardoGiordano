"""The documents, rendered again after a write.

`srl prerender` is replaced by a script that records what it was asked for,
writes a document for each route it renders, and leaves alone the routes listed
in `unchanged`. So this is about how a burst of writes becomes one run, what
lands in the served tree, and what happens when a run fails. Which routes a
write touched is srl's to find. `seo.routes` is stubbed, since no database is
read.
"""

import importlib
import json
import os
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
def document(route):
    return os.path.join(out, *route.split("/")[1:], "index.html")
present = [route for route in routes if os.path.exists(document(route))]
with open("runs.jsonl", "a") as runs:
    runs.write(json.dumps({{"argv": sys.argv[1:], "routes": routes, "present": present, "env": sorted(os.environ)}}) + "\\n")
print("a warning", file=sys.stderr)
if "/slow" in routes:
    time.sleep(60)
if os.path.exists("srl-refuses"):
    print("served holds another build.", file=sys.stderr)
    sys.exit(1)
if os.path.exists("deploy-lands"):
    with open(os.path.join("served", "index.csr.html"), "w") as fallback:
        fallback.write("the next build")
unchanged = open("unchanged").read().split() if os.path.exists("unchanged") else []
failing = ["/art"] if os.path.exists("art-fails") else []
outcome = []
for route in routes:
    if route in unchanged and route in present:
        outcome.append({{"route": route, "file": document(route), "rendered": False, "reason": None, "error": None}})
        continue
    if route in failing:
        outcome.append({{"route": route, "file": document(route), "rendered": False, "reason": "a read changed", "error": "its navigation failed."}})
        continue
    os.makedirs(os.path.dirname(document(route)), exist_ok=True)
    with open(document(route), "w") as file:
        file.write("<html><head><title>x</title></head><body>rendered " + route + "</body></html>")
    outcome.append({{"route": route, "file": document(route), "rendered": True, "reason": "a read changed", "error": None}})
print(json.dumps(outcome))
sys.exit(1 if any(route in failing for route in routes) else 0)
"""


@pytest.fixture
def render_root(tmp_path, monkeypatch):
    srl = tmp_path / "node_modules" / ".bin" / "srl"
    srl.parent.mkdir(parents=True)
    srl.write_text(FAKE_SRL.format(python=sys.executable), "utf-8")
    srl.chmod(0o755)
    public = tmp_path / "dist" / "web" / "public"
    public.mkdir(parents=True)
    (public / "index.csr.html").write_text(FALLBACK, "utf-8")
    served = tmp_path / "served"
    served.mkdir()
    (served / "index.csr.html").write_text(FALLBACK, "utf-8")
    monkeypatch.setattr(config, "RENDER_ROOT", tmp_path)
    monkeypatch.setattr(config, "WEB_ROOT", served)
    monkeypatch.setattr(config, "API_ORIGIN", "http://127.0.0.1:8001")
    monkeypatch.setattr(snapshots, "SETTLE_SECONDS", 0.2)
    monkeypatch.setattr(seo, "routes", lambda: [(path, None) for path in PUBLISHED])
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


def test_a_burst_of_writes_is_one_run_over_every_published_route(render_root):
    snapshots.changed()
    snapshots.changed()
    snapshots.changed()

    (run,) = _runs(render_root, 1)

    assert run["routes"] == PUBLISHED
    time.sleep(0.5)
    assert len(_runs(render_root, 1)) == 1


def test_the_command_names_the_build_a_staging_directory_this_process_and_the_record(render_root):
    snapshots.changed()

    (run,) = _runs(render_root, 1)

    staging = run["argv"][4]
    assert run["argv"] == [
        "prerender",
        "--artifact", str(render_root / "dist" / "web"),
        "--out", staging,
        *(part for route in PUBLISHED for part in ("--route", route)),
        "--proxy", "/api/=http://127.0.0.1:8001",
        "--proxy", "/auth/=http://127.0.0.1:8001",
        "--proxy", "/media/=http://127.0.0.1:8001",
        "--record", str(render_root / "render-record.json"),
        "--renderer", "node",
        "--json",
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


def test_a_rendered_document_is_put_in_place_as_srl_wrote_it(render_root):
    snapshots.changed()

    document = _settled(render_root / "served" / "blog" / "a-post" / "index.html", "rendered")

    assert document == "<html><head><title>x</title></head><body>rendered /blog/a-post</body></html>"


def test_a_route_srl_leaves_alone_keeps_its_document(render_root):
    cv = render_root / "served" / "cv" / "index.html"
    cv.parent.mkdir()
    kept = FALLBACK.replace("<app-root></app-root>", "kept")
    cv.write_text(kept, "utf-8")
    (render_root / "unchanged").write_text("/cv", "utf-8")

    snapshots.changed()

    (run,) = _runs(render_root, 1)
    assert run["present"] == ["/cv"], "staging holds the documents nginx serves"
    _settled(render_root / "served" / "art" / "index.html", "rendered /art")
    assert cv.read_text("utf-8") == kept


def test_a_document_that_would_not_change_is_not_written(render_root):
    snapshots.put("/cv", "<html>same</html>")
    file = render_root / "served" / "cv" / "index.html"
    os.utime(file, ns=(0, 0))

    snapshots.put("/cv", "<html>same</html>")
    assert file.stat().st_mtime_ns == 0

    snapshots.put("/cv", "<html>new</html>")
    assert file.read_text("utf-8") == "<html>new</html>"


def test_a_deploy_during_a_render_drops_its_documents(render_root):
    (render_root / "deploy-lands").touch()
    snapshots.changed()

    _runs(render_root, 1)
    time.sleep(0.5)

    assert not (render_root / "served" / "cv").exists()


def test_a_post_withdrawn_during_a_render_gets_no_document(render_root, monkeypatch):
    snapshots.changed()
    _runs(render_root, 1)
    monkeypatch.setattr(seo, "routes", lambda: [(path, None) for path in PUBLISHED if path != "/blog/a-post"])
    snapshots.changed()

    _runs(render_root, 2)
    time.sleep(0.5)

    assert not (render_root / "served" / "blog" / "a-post").exists()
    assert (render_root / "served" / "blog" / "index.html").exists()


def test_srl_never_sees_the_database_password(render_root, monkeypatch):
    monkeypatch.setenv("DB_PASSWORD", "secret")
    snapshots.changed()

    (run,) = _runs(render_root, 1)

    assert "DB_PASSWORD" not in run["env"]
    assert "PATH" in run["env"]


def test_a_failing_route_keeps_its_document_and_the_others_are_put(render_root, caplog):
    art = render_root / "served" / "art" / "index.html"
    art.parent.mkdir()
    kept = FALLBACK.replace("<app-root></app-root>", "kept")
    art.write_text(kept, "utf-8")
    (render_root / "art-fails").touch()
    snapshots.changed()

    _settled(render_root / "served" / "cv" / "index.html", "rendered /cv")

    assert len(_runs(render_root, 1)) == 1, "one run"
    assert art.read_text("utf-8") == kept
    assert "srl could not render /art: its navigation failed." in caplog.text


def test_a_run_that_fails_before_rendering_puts_nothing(render_root, caplog):
    (render_root / "srl-refuses").touch()
    snapshots.changed()

    _runs(render_root, 1)
    time.sleep(0.5)

    assert not (render_root / "served" / "cv").exists()
    assert "served holds another build." in caplog.text


def test_stopping_ends_a_run_in_progress(render_root, monkeypatch):
    monkeypatch.setattr(seo, "routes", lambda: [("/slow", None)])
    snapshots.changed()
    _runs(render_root, 1)

    started = time.monotonic()
    snapshots.stop()

    assert time.monotonic() - started < 5


def test_without_a_web_root_nothing_runs(monkeypatch):
    monkeypatch.setattr(config, "WEB_ROOT", None)
    snapshots.start()
    snapshots.changed()

    assert snapshots._worker is None


def test_without_a_renderer_documents_stay_as_they_are(render_root, monkeypatch):
    snapshots.stop()
    monkeypatch.setattr(config, "RENDER_ROOT", None)
    cv = render_root / "served" / "cv" / "index.html"
    cv.parent.mkdir()
    cv.write_text(FALLBACK, "utf-8")
    snapshots.start()

    snapshots.changed()
    time.sleep(0.6)

    assert cv.read_text("utf-8") == FALLBACK
    assert not (render_root / "runs.jsonl").exists()


@pytest.fixture
def followed(monkeypatch):
    """What `follow` asked for, without a worker."""
    seen = []
    monkeypatch.setattr(snapshots, "changed", lambda: seen.append("changed"))
    return seen


def test_only_a_write_that_succeeded_is_followed(followed):
    art = APIRouter(prefix="/art", dependencies=[snapshots.follow()])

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

    app = FastAPI()
    app.include_router(art)
    client = TestClient(app)

    client.get("/art")
    assert client.delete("/art").status_code == 404
    assert followed == []
    client.put("/art")
    assert followed == ["changed"]


def test_an_unauthenticated_write_is_not_followed(followed):
    client = TestClient(main.app)

    assert client.put("/api/art/1", json={"title": "x"}).status_code in (401, 403)
    assert followed == []


def test_every_content_router_is_followed():
    """A router added later has to say that its writes change pages. Posts say
    it themselves, after withdrawing a document. An upload shows nowhere until a
    row refers to it, a visit is caught by the sweep, and a session or a signup
    shows nowhere."""
    apart = {"newsletter", "posts", "session", "upload", "visits"}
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
