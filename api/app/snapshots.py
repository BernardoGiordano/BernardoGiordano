"""The finished documents on disk, and how each one gets there.

A finished document is a page's HTML with the head for its URL written in. nginx
serves it as a file, with an ETag, and sends a URL that has none to this process.
Every document reaches the served tree through `put`, one rename each, so nginx
never reads an unfinished or half-written file.

Documents come from two places.

- A deploy. CI builds them with no database, so it pushes them beside the renderer
  and `put_build` finishes them here, before the restart.
- A write. The write names the routes it touched, and one worker thread runs
  `srl prerender` for them against this process, into a staging directory. Each
  document is finished and put in place. Without `RENDER_ROOT` there is no Chrome,
  so the worker writes the heads of the documents in place again and their bodies
  stay as old as the last deploy.

A document exists only for a route that is published now. `withdraw` removes the
others as soon as a post's write commits, because nginx would keep serving a post
its owner took down.

The poller asks for every route once per sweep. That covers what no write
announces: GitHub and registry counts, view counts, and "3 days ago". The first
sweep runs at startup, so an edit made while a deploy was building is caught up
there.
"""

import logging
import os
import re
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

# srl gives each route 30 seconds to settle, and Chrome needs some to start.
ROUTE_SECONDS = 30
START_SECONDS = 60

# What the pages read. The build forwards the same three. ADR-0149 in srl.
FORWARDED = ("/api/", "/auth/", "/media/")

# Chrome and Node get these and nothing else. The rest of the environment holds the
# database password.
ENVIRONMENT = ("PATH", "HOME", "LANG", "TZ", "CHROME_PATH", "XDG_CONFIG_HOME", "XDG_CACHE_HOME")

# A path segment srl's build writes a document under. ADR-0144.
SEGMENT = re.compile(r"[a-z0-9][a-z0-9._-]*")

# The build's fallback document, at the root of its public tree. srl renders only
# into a directory that holds the same bytes.
FALLBACK = "index.html"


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
    """The finished document that answers one URL, if there is one. `/` gets the
    document of the route the router sends it to."""
    if config.WEB_ROOT is None:
        return None
    file = _file(config.WEB_ROOT, seo.FRONT_ROUTE if path == "/" else path)
    return file if file is not None and file.is_file() else None


def put(route: str, html: str) -> None:
    """Write `route`'s document into the served tree. nginx reads the old file or
    the new one, never a part of either."""
    file = _file(config.WEB_ROOT, route)
    if file is None:
        raise ValueError(f"{route} has no document")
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
    """Finish the documents of the build whose public tree is `source` and put them
    in place, for a deploy. The served tree must already hold that build's other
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
            put(route, seo.finish(file.read_text("utf-8"), route))
            placed.append(route)
    _prune(set(placed) & _published())
    return placed


class Worker:
    """One thread and the routes waiting for it. One at a time, because each run
    starts a Chrome, and two runs would write the same files."""

    def __init__(self):
        self._changed = threading.Condition()
        self._routes: set[str] = set()
        self._everything = False
        self._stopping = threading.Event()
        self._running: subprocess.Popen | None = None
        self._thread = threading.Thread(target=self._loop, name="snapshots", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        """Ask a run in progress to end. srl closes its Chrome on SIGTERM, and
        writes no document it has not finished."""
        self._stopping.set()
        with self._changed:
            self._changed.notify()
            if self._running is not None:
                self._running.terminate()
        self._thread.join(timeout=10)

    def add(self, routes: tuple[str, ...], everything: bool = False) -> None:
        with self._changed:
            self._routes.update(routes)
            self._everything = self._everything or everything
            self._changed.notify()

    def _loop(self) -> None:
        while True:
            with self._changed:
                self._changed.wait_for(lambda: self._routes or self._everything or self._stopping.is_set())
            if self._stopping.wait(SETTLE_SECONDS):
                return
            with self._changed:
                routes, everything = self._routes, self._everything
                self._routes, self._everything = set(), False
            try:
                self._refresh(routes, everything)
            except Exception:
                log.exception("could not refresh %s", "every snapshot" if everything else sorted(routes))

    def _refresh(self, routes: set[str], everything: bool) -> None:
        # A draft, a deleted post and an old slug are not in this list, so they
        # get no document.
        published = [path for path, _ in seo.routes()]
        wanted = published if everything else [path for path in published if path in routes]
        if wanted and config.RENDER_ROOT is None:
            self._write_heads(wanted)
        elif wanted and not self._render(wanted) and len(wanted) > 1:
            # srl writes nothing when one route fails. Alone, the others still get theirs.
            for path in wanted:
                if self._stopping.is_set():
                    break
                self._render([path])
        # This also removes a post withdrawn while Chrome rendered it.
        withdraw()

    def _write_heads(self, routes: list[str]) -> None:
        for route in routes:
            file = document(route)
            if file is not None:
                put(route, seo.finish(file.read_text("utf-8"), route))
        log.info("heads rewritten: %s", " ".join(routes))

    def _render(self, routes: list[str]) -> bool:
        fallback = (config.RENDER_ROOT / "dist" / "web" / "public" / FALLBACK).read_bytes()
        with tempfile.TemporaryDirectory(prefix="santella-render-") as name:
            staging = Path(name)
            (staging / FALLBACK).write_bytes(fallback)
            if not self._run(routes, staging):
                return False
            # A deploy can land while Chrome renders, and a document names the
            # files of its own build.
            if (config.WEB_ROOT / FALLBACK).read_bytes() != fallback:
                log.warning("a deploy landed while %s rendered, so they were dropped", " ".join(routes))
                return True
            for route in routes:
                put(route, seo.finish(_file(staging, route).read_text("utf-8"), route))
        log.info("snapshots refreshed: %s", " ".join(routes))
        return True

    def _run(self, routes: list[str], out: Path) -> bool:
        with self._changed:
            if self._stopping.is_set():
                return False
            run = self._running = subprocess.Popen(
                command(routes, out),
                cwd=config.RENDER_ROOT,
                env={name: os.environ[name] for name in ENVIRONMENT if name in os.environ},
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
        try:
            output, _ = run.communicate(timeout=START_SECONDS + ROUTE_SECONDS * len(routes))
        except subprocess.TimeoutExpired:
            run.terminate()
            try:
                output, _ = run.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                run.kill()
                output, _ = run.communicate()
        finally:
            with self._changed:
                self._running = None
        if run.returncode != 0:
            if not self._stopping.is_set():
                log.error("srl prerender %s failed: %s", " ".join(routes), output.strip())
            return False
        return True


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


def changed(*routes: str) -> None:
    """These routes show something a committed write changed."""
    if _worker is not None:
        _worker.add(routes)


def everything_changed() -> None:
    """Every route does. The rail is on all of them."""
    if _worker is not None:
        _worker.add((), everything=True)


def follow(*routes: str):
    """A router dependency. A write under the router that succeeds refreshes
    `routes`, or every route when none is named. It runs after the endpoint
    returned, so the write is committed. An endpoint that raised skips it."""

    def after_write(request: Request):
        yield
        if request.method in ("GET", "HEAD"):
            return
        if routes:
            changed(*routes)
        else:
            everything_changed()

    return Depends(after_write)
