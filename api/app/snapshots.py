"""The prerendered documents, rendered again after the write that changed them.

The build ships one document per sitemap route, holding what the API answered at
build time. A visitor ends on live data either way, because the page reads the API
again. A crawler and the first paint see the document. So a write names the routes
it touched, and one worker thread runs `srl prerender` for them against this
process, which puts the new documents where `seo.shell` picks them up.

It needs Chrome, Node and the build on this machine. `RENDER_ROOT` names the
directory that holds them, and without it every call here does nothing and a
document is as old as the last deploy.

The poller renders everything once per sweep. That covers what no write announces:
GitHub and registry counts, view counts, and "3 days ago". The first sweep runs at
startup, so an edit made while a deploy was building is caught up there.
"""

import logging
import os
import subprocess
import threading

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
        # A draft, a deleted post and an old slug are not in this list. `seo.shell`
        # answers those with the fallback, so their documents are never served.
        published = [path for path, _ in seo.routes()]
        wanted = published if everything else [path for path in published if path in routes]
        if not wanted or self._render(wanted) or len(wanted) == 1:
            return
        # srl writes nothing when one route fails. Alone, the others still get theirs.
        for path in wanted:
            if self._stopping.is_set():
                return
            self._render([path])

    def _render(self, routes: list[str]) -> bool:
        with self._changed:
            if self._stopping.is_set():
                return False
            run = self._running = subprocess.Popen(
                command(routes),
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
        log.info("snapshots refreshed: %s", " ".join(routes))
        return True


_worker: Worker | None = None


def command(routes: list[str]) -> list[str]:
    root = config.RENDER_ROOT
    return [
        str(root / "node_modules" / ".bin" / "srl"),
        "prerender",
        "--artifact", str(root / "dist" / "web"),
        "--out", str(config.WEB_ROOT),
        *(part for route in routes for part in ("--route", route)),
        *(part for prefix in FORWARDED for part in ("--proxy", f"{prefix}={config.API_ORIGIN}")),
    ]


def start() -> None:
    global _worker
    if config.RENDER_ROOT is None:
        return
    if config.WEB_ROOT is None:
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
