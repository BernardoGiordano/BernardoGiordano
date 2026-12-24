"""The prerendered documents on disk, and how each one gets there.

srl writes each document whole, its head included (srl ADR-0157). nginx serves it
as a file, with an ETag, and sends a URL that has none to this process. Every
document reaches the served tree through `put`, one rename each, so nginx never
reads a half-written file.

Documents come from two places.

- A deploy. CI builds them, so it pushes them beside the renderer and
  `put_build` puts the published ones in place, before the restart.
- A write. The write says something changed, and one worker thread runs `srl
  prerender` for every published route against this process, into a staging
  directory. srl keeps a render record of what each page read, and renders only
  the routes whose reads answer differently now. A head is written from what its
  page read, so a document srl leaves alone keeps a head that is still right. A
  route srl can't render keeps its document and its record entry, so the next
  run tries it again. srl renders in Node here, which writes the documents Chrome
  would in a third of the memory (ADR-0162 in srl). Without `RENDER_ROOT` nothing
  renders, so the documents stay as the last deploy left them.

A document exists only for a route that is published now. `withdraw` removes the
others as soon as a post's write commits, because nginx would keep serving a post
its owner took down.

The poller says something changed once per sweep. That covers what no write
announces: GitHub and registry counts, view counts, and "3 days ago". A page
that reads the clock renders on every sweep. The first sweep runs at startup,
so an edit made while a deploy was building is caught up there.
"""

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

from fastapi import Depends, Request

from . import config, seo

log = logging.getLogger("santella.snapshots")

# Edits come in bursts, because every field saves on its own.
SETTLE_SECONDS = 5

# srl gives each route 30 seconds to settle, and Node needs some to start.
ROUTE_SECONDS = 30
START_SECONDS = 60

# What the pages read. The build forwards the same three. ADR-0149 in srl.
FORWARDED = ("/api/", "/auth/", "/media/")

# srl gets these and nothing else. The rest of the environment holds the database
# password.
ENVIRONMENT = ("PATH", "HOME", "LANG", "TZ")

# A path segment srl's build writes a document under. ADR-0144.
SEGMENT = re.compile(r"[a-z0-9][a-z0-9._-]*")

# The build's fallback document, at the root of its public tree. It answers every URL
# that has no document of its own, and srl renders only into a directory that holds
# the same bytes. ADR-0158 in srl.
FALLBACK = "index.csr.html"

# srl's render record, under RENDER_ROOT. It names the build it describes, so a
# deploy makes every route render once.
RECORD = "render-record.json"


def _file(root: Path, route: str) -> Path | None:
    """Where `route`'s document sits under `root`, or None when srl writes none
    for it. srl writes a route where a static host's directory index finds it, so
    `/projects` is `projects/index.html`. A segment that breaks srl's rule has no
    document, which also keeps `..` and `/assets/` out."""
    segments = route.split("/")
    if (
        len(segments) > 1
        and segments[0] == ""
        and segments[1] != "assets"
        and all(SEGMENT.fullmatch(segment) for segment in segments[1:])
    ):
        return root.joinpath(*segments[1:], "index.html")
    return None


def _documents(root: Path) -> dict[str, Path]:
    """Every route document under `root`, by route."""
    found = {}
    for directory, _, names in os.walk(root):
        if "index.html" not in names:
            continue
        route = "/" + Path(directory).relative_to(root).as_posix()
        file = Path(directory, "index.html")
        if _file(root, route) == file:
            found[route] = file
    return found


def document(path: str) -> Path | None:
    """The document that answers one URL, if there is one. `/` gets the
    document of the route the router sends it to."""
    if config.WEB_ROOT is None:
        return None
    file = _file(config.WEB_ROOT, seo.FRONT_ROUTE if path == "/" else path)
    return file if file is not None and file.is_file() else None


def put(route: str, html: str) -> None:
    """Write `route`'s document into the served tree. nginx reads the old file or
    the new one, never a part of either. A document that already holds `html` is
    left alone, so its ETag stays."""
    file = _file(config.WEB_ROOT, route)
    if file is None:
        raise ValueError(f"{route} has no document")
    if file.is_file() and file.read_bytes() == html.encode("utf-8"):
        return
    if not file.parent.is_dir():
        file.parent.mkdir(parents=True)
        file.parent.chmod(0o755)
    temporary = file.with_name(f".index.html.{uuid.uuid4().hex}")
    try:
        temporary.write_text(html, "utf-8")
        temporary.chmod(0o644)
        os.replace(temporary, file)
    finally:
        temporary.unlink(missing_ok=True)


def _prune(keep: set[str]) -> None:
    """Remove every document whose route is not in `keep`, and the directories
    that leaves empty."""
    for route, file in _documents(config.WEB_ROOT).items():
        if route in keep:
            continue
        file.unlink(missing_ok=True)
        directory = file.parent
        while directory != config.WEB_ROOT:
            try:
                directory.rmdir()
            except OSError:
                break
            directory = directory.parent
        log.info("document withdrawn: %s", route)


def _published() -> set[str]:
    return {path for path, _ in seo.routes()}


def withdraw() -> None:
    """Remove the documents of routes that are not published now: a draft, a
    deleted post, a post's old slug. A failure is logged, and the worker's next
    run tries again."""
    if config.WEB_ROOT is None:
        return
    try:
        _prune(_published())
    except Exception:
        log.exception("could not withdraw the documents of unpublished routes")


def put_build(source: Path) -> list[str]:
    """Put the published documents of the build whose public tree is `source` in
    place, for a deploy. The served tree must already hold that build's other
    files. Every other document goes, because it names the previous build's files,
    which the deploy deletes next."""
    served = config.WEB_ROOT
    if served is None:
        raise RuntimeError("WEB_ROOT is not set, so there is nowhere to put a document")
    source = source.resolve()
    if source == served:
        raise RuntimeError(f"{source} is the served tree. Name the build's own copy.")
    if (source / FALLBACK).read_bytes() != (served / FALLBACK).read_bytes():
        raise RuntimeError(f"{served} holds another build than {source}. Push the static tree first.")

    published = _published()
    placed = []
    for route, file in sorted(_documents(source).items()):
        if route in published:
            put(route, file.read_text("utf-8"))
            placed.append(route)
    _prune(set(placed) & _published())
    return placed


class Worker:
    """One thread and whether something changed. One run at a time, because two runs
    would write the same files."""

    def __init__(self):
        self._changed = threading.Condition()
        self._pending = False
        self._stopping = threading.Event()
        self._running: subprocess.Popen | None = None
        self._thread = threading.Thread(target=self._loop, name="snapshots", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        """Ask a run in progress to end. srl writes no document it has not
        finished."""
        self._stopping.set()
        with self._changed:
            self._changed.notify()
            if self._running is not None:
                self._running.terminate()
        self._thread.join(timeout=10)

    def add(self) -> None:
        with self._changed:
            self._pending = True
            self._changed.notify()

    def _loop(self) -> None:
        while True:
            with self._changed:
                self._changed.wait_for(lambda: self._pending or self._stopping.is_set())
            if self._stopping.wait(SETTLE_SECONDS):
                return
            with self._changed:
                self._pending = False
            try:
                self._refresh()
            except Exception:
                log.exception("could not refresh the snapshots")

    def _refresh(self) -> None:
        # A draft, a deleted post and an old slug are not in this list, so they
        # get no document.
        routes = [path for path, _ in seo.routes()]
        if routes and config.RENDER_ROOT is not None:
            self._render(routes)
        # This also removes a post withdrawn while srl rendered it.
        withdraw()

    def _render(self, routes: list[str]) -> None:
        fallback = (config.RENDER_ROOT / "dist" / "web" / "public" / FALLBACK).read_bytes()
        with tempfile.TemporaryDirectory(prefix="santella-render-") as name:
            staging = Path(name)
            (staging / FALLBACK).write_bytes(fallback)
            # srl leaves a route alone only while its document is in place, so
            # staging holds what nginx serves.
            for route in routes:
                served = _file(config.WEB_ROOT, route)
                if served is not None and served.is_file():
                    copy = _file(staging, route)
                    copy.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(served, copy)
            outcome = self._run(routes, staging)
            if outcome is None:
                return
            # A deploy can land while srl renders, and a document names the
            # files of its own build.
            if (config.WEB_ROOT / FALLBACK).read_bytes() != fallback:
                log.warning("a deploy landed while %s rendered, so they were dropped", " ".join(routes))
                return
            rendered = {entry["route"]: entry["reason"] for entry in outcome if entry["rendered"]}
            for route in rendered:
                put(route, _file(staging, route).read_text("utf-8"))
        if rendered:
            log.info(
                "snapshots refreshed: %s",
                ", ".join(f"{route} ({reason})" for route, reason in rendered.items()),
            )

    def _run(self, routes: list[str], out: Path) -> list[dict] | None:
        """srl's account of each route, or None when the run failed before it
        rendered. srl exits non-zero when a route failed, and still prints the
        account."""
        with self._changed:
            if self._stopping.is_set():
                return None
            run = self._running = subprocess.Popen(
                command(routes, out),
                cwd=config.RENDER_ROOT,
                env={name: os.environ[name] for name in ENVIRONMENT if name in os.environ},
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
        try:
            output, errors = run.communicate(timeout=START_SECONDS + ROUTE_SECONDS * len(routes))
        except subprocess.TimeoutExpired:
            run.terminate()
            try:
                output, errors = run.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                run.kill()
                output, errors = run.communicate()
        finally:
            with self._changed:
                self._running = None
        if self._stopping.is_set():
            return None
        try:
            outcome = json.loads(output.strip().splitlines()[-1])
        except (IndexError, ValueError):
            log.error("srl prerender %s failed: %s", " ".join(routes), (errors or output).strip())
            return None
        for entry in outcome:
            if entry["error"] is not None:
                log.error("srl could not render %s: %s", entry["route"], entry["error"])
        return outcome


_worker: Worker | None = None


def command(routes: list[str], out: Path) -> list[str]:
    root = config.RENDER_ROOT
    return [
        str(root / "node_modules" / ".bin" / "srl"),
        "prerender",
        "--artifact", str(root / "dist" / "web"),
        "--out", str(out),
        *(part for route in routes for part in ("--route", route)),
        *(part for prefix in FORWARDED for part in ("--proxy", f"{prefix}={config.API_ORIGIN}")),
        "--record", str(root / RECORD),
        "--renderer", "node",
        "--json",
    ]


def start() -> None:
    global _worker
    if config.WEB_ROOT is None:
        if config.RENDER_ROOT is not None:
            log.error("RENDER_ROOT is set and WEB_ROOT is not, so there is nowhere to put a snapshot")
        return
    _worker = Worker()
    _worker.start()


def stop() -> None:
    global _worker
    if _worker is not None:
        _worker.stop()
        _worker = None


def changed() -> None:
    """Something a page may show has changed. srl finds the pages."""
    if _worker is not None:
        _worker.add()


def follow():
    """A router dependency. A write under the router that succeeds calls
    `changed`. It runs after the endpoint returned, so the write is committed. An
    endpoint that raised skips it."""

    def after_write(request: Request):
        yield
        if request.method not in ("GET", "HEAD"):
            changed()

    return Depends(after_write)
