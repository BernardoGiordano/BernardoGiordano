import asyncio
import contextlib
import logging

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from . import auth, config, db, packages, seo, snapshots
from .routers import art, cv, newsletter, posts, projects, session, site, upload, visits

log = logging.getLogger("santella")


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    await asyncio.to_thread(_warm_the_pool)
    snapshots.start()
    poller = asyncio.create_task(_poll_forever())
    try:
        yield
    finally:
        poller.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await poller
        await asyncio.to_thread(snapshots.stop)


def _warm_the_pool():
    """Build the pool here rather than leaving it to whoever asks first. It opens
    `mincached` connections when it is built, and building it on the first request
    means that request waits for them — which is the handshake this is meant to
    keep out of the first visitor's page. A database that is not up yet is not
    fatal: `db.pool()` is still lazy, so the first request builds it as before."""
    try:
        db.pool()
    except Exception:
        log.exception("could not open the connection pool at startup")


def _purge():
    """Delete what the privacy notice says is not kept: old sign-in attempts, ended
    sessions and the visitor digests."""
    with db.connect() as connection:
        auth.purge_expired(connection)
        visits.purge(connection)


async def _poll_forever():
    """GitHub and registry stats, in this process rather than in cron: one
    deployment unit, and every half of `refresh_everything` already refuses to
    poll something it polled recently, so the loop interval is a floor and not a schedule anything depends
    on. That guard is what keeps a run of deploys — supervisor restarts the
    process, and the first thing it does is come through here — from spending the
    hour's whole GitHub allowance on sweeps nobody asked for."""
    while True:
        try:
            result = await asyncio.to_thread(packages.refresh_everything)
            noisy = result["written"] or result["packages"]["written"]
            if noisy or any(not owner["skipped"] for owner in result["owners"]):
                log.info("stats refreshed: %s", result)
        except Exception:
            log.exception("stats refresh failed")
        try:
            await asyncio.to_thread(_purge)
        except Exception:
            log.exception("purge failed")
        # Whether or not a count moved: view counts and relative dates may have.
        snapshots.changed()
        await asyncio.sleep(config.GITHUB_REFRESH_HOURS * 3600)


app = FastAPI(title="santella.dev", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

app.include_router(session.router)
app.include_router(site.router)
app.include_router(projects.router)
app.include_router(art.router)
app.include_router(cv.router)
app.include_router(posts.router)
app.include_router(upload.router)
app.include_router(visits.router)
app.include_router(newsletter.router)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    return response


# The build declares a Cache-Control for every file it emits and nginx is generated
# from that declaration. These are the responses no artifact describes — /api,
# /auth, the three SEO files and, in development, the shell and the upload tree —
# and until now they declared nothing at all, which left every one of them to a
# browser heuristic. They are stated here rather than in nginx because in
# development this process is the whole stack with no nginx in front of it, and
# because a policy belongs with the response it describes. The edge hides the
# upstream's copy on the one path where it states its own.
#
# /api reads are cached for a minute, not `no-store`: the numbers behind them come
# from a poller that refreshes on the order of hours, so a read that is one minute
# behind is already the shape of the data. `private` and `Vary: Cookie` because the
# same URL answers differently for the signed-in owner — GET /api/posts includes
# drafts and GET /api/visits is owner-only — so signing in or out must miss the
# cache rather than reuse the other answer.
#
# `Vary: Cookie` also lets srl's documents start a read early. A prerendered page
# preloads the reads whose answer depends on the cookie alone, GET /auth/session among
# them, and this header is how the build learns that. ADR-0153 in srl.
API_READ = "private, max-age=60"
NO_STORE = "no-store"
FEED = "public, max-age=3600"
ROBOTS = "public, max-age=86400"
DOCUMENT = "private, no-cache"
IMMUTABLE = "public, max-age=31536000, immutable"


def cache_control(path: str, method: str) -> tuple[str, bool]:
    """The header for one response, and whether it varies by cookie."""
    if path.startswith("/auth/"):
        return NO_STORE, method in ("GET", "HEAD")
    if path.startswith("/api/"):
        if method in ("GET", "HEAD"):
            return API_READ, True
        return NO_STORE, False
    if path in ("/feed.xml", "/sitemap.xml"):
        return FEED, False
    if path == "/robots.txt":
        return ROBOTS, False
    if path.startswith(f"{config.MEDIA_URL}/"):
        return IMMUTABLE, False
    return DOCUMENT, False


@app.middleware("http")
async def cache_headers(request: Request, call_next):
    response = await call_next(request)
    value, by_cookie = cache_control(request.url.path, request.method)
    response.headers.setdefault("Cache-Control", value)
    if by_cookie:
        response.headers.setdefault("Vary", "Cookie")
    return response


@app.get("/feed.xml")
def rss():
    return Response(seo.feed(), media_type="application/rss+xml; charset=utf-8")


@app.get("/sitemap.xml")
def sitemap():
    return Response(seo.sitemap(), media_type="application/xml; charset=utf-8")


@app.get("/robots.txt")
def robots():
    return PlainTextResponse(f"User-agent: *\nAllow: /\nSitemap: {config.SITE_ORIGIN}/sitemap.xml\n")


if config.MEDIA_ROOT.exists():
    app.mount(config.MEDIA_URL, StaticFiles(directory=config.MEDIA_ROOT), name="media")


# With WEB_ROOT set this process answers every navigation. In production nginx
# serves the files and the prerendered documents, and sends here each URL that has
# neither. In development this process is the whole stack and serves them too.
if config.WEB_ROOT is not None:

    @app.api_route("/{path:path}", methods=["GET", "HEAD"])
    def page(path: str, request: Request):
        candidate = (config.WEB_ROOT / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(config.WEB_ROOT):
            return FileResponse(candidate)

        finished = snapshots.document(request.url.path)
        if finished is not None:
            return FileResponse(finished, media_type="text/html; charset=utf-8")

        # A URL with no document of its own: a tag, a post not rendered yet, a
        # page that does not exist. The page writes its own head once it runs.
        return FileResponse(config.WEB_ROOT / snapshots.FALLBACK, media_type="text/html; charset=utf-8")
