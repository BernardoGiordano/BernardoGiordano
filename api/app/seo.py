import html
import re
import threading
from collections import OrderedDict
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path
from typing import NamedTuple
from xml.sax.saxutils import escape

from . import config, db, media

# Every document leaves the build with the same <head>, so no page has a <title>
# a crawler can read for its URL or a description a social card can quote. This
# injects the four tags that matter into each document's head per URL, and
# serves the two documents a blog is expected to have. The body is the build's:
# a prerendered route's own document, or the empty fallback.

TITLE = re.compile(r"<title>.*?</title>", re.S)
DESCRIPTION = re.compile(r'<meta name="description" content=".*?"\s*/?>', re.S)

# Where the router sends `/`. The front door is answered with this route's
# document and title, so it paints as early as the page it becomes.
FRONT_ROUTE = "/projects"


class Head(NamedTuple):
    title: str
    description: str
    image: str | None

    # The URL names a post that is not published now. Its prerendered document
    # may still hold the post, so the URL gets the fallback instead.
    unpublished: bool = False


def _absolute(url: str) -> str:
    """A path the site serves, as an address a reader can fetch. A feed and a
    social card are both read away from this site, so a bare `/media/…` in either
    resolves against the reader's host, or against nothing for a scraper."""
    if url == "" or url.startswith(("http://", "https://")):
        return url
    return f"{config.SITE_ORIGIN}{url}"


def _meta(title: str, description: str, url: str, image: str | None) -> str:
    tags = [
        f'<meta property="og:title" content="{html.escape(title, quote=True)}" />',
        f'<meta property="og:description" content="{html.escape(description, quote=True)}" />',
        f'<meta property="og:url" content="{html.escape(url, quote=True)}" />',
        '<meta property="og:type" content="website" />',
        '<meta name="twitter:card" content="summary_large_image" />',
    ]
    if image:
        tags.append(f'<meta property="og:image" content="{html.escape(image, quote=True)}" />')
    return "\n    ".join(tags)


def _first_paragraph(markdown: str, limit: int = 200) -> str:
    for block in markdown.split("\n\n"):
        text = re.sub(r"[#*_>`\[\]!]|\(https?://[^)]*\)", "", block).strip()
        if text:
            return text[:limit].rstrip() + ("…" if len(text) > limit else "")
    return ""


def describe(path: str) -> Head:
    """Title, description and image for one URL. One query at most, and a miss
    falls back to the site's own description rather than failing the page."""
    with db.connect() as connection:
        profile = db.one(connection, "SELECT name, headline, bio, avatar_url FROM profile WHERE id = 1")
        site_title = profile["name"] or config.SITE_TITLE
        site_description = profile["headline"] or profile["bio"][:200]
        avatar = profile["avatar_url"] or None

        match = re.fullmatch(r"/blog/([A-Za-z0-9-]+)/?", path)
        if match is not None:
            post = db.one(
                connection,
                "SELECT title, summary, body, cover_url FROM posts WHERE slug = %s AND draft = 0",
                (match.group(1),),
            )
            if post is None:
                return Head(site_title, site_description, avatar, unpublished=True)
            summary = post["summary"] or _first_paragraph(post["body"])
            return Head(f"{post['title']} — {site_title}", summary, post["cover_url"] or avatar)

        # A tagged list is titled as the blog. The tag stays out of the head
        # because it comes from the URL, and anybody can write one.
        if re.fullmatch(r"/blog/tag/[^/]+/?", path):
            path = "/blog"

        section = {
            "/projects": "Projects",
            "/art": "Art",
            "/cv": "CV",
            "/blog": "Blog",
        }.get(path.rstrip("/") or FRONT_ROUTE)

        if section is not None:
            return Head(f"{section} — {site_title}", site_description, avatar)
        return Head(site_title, site_description, avatar)


def render_shell(document: str, path: str, head: Head) -> str:
    url = f"{config.SITE_ORIGIN}{path}"
    image = _absolute(media.shareable(head.image)) if head.image else None

    # Only the head is rewritten. A prerendered body can hold a <title> of its
    # own, inside an inline SVG.
    top, end, body = document.partition("</head>")
    top = TITLE.sub(f"<title>{html.escape(head.title)}</title>", top, count=1)
    top = DESCRIPTION.sub(
        f'<meta name="description" content="{html.escape(head.description, quote=True)}" />',
        top,
        count=1,
    )
    return f"{top}  {_meta(head.title, head.description, url, image)}\n  {end}{body}"


# The rendered document, kept rather than rebuilt.
#
# It is a pure function of three things: the bytes of the document the URL
# picks, the URL, and the rows `describe` reads. The first changes on deploy, the
# third when the owner edits their profile or a post, and the second is a small
# set — four sections plus one path per published post. Every navigation used to
# pay a disk read and a profile query for a document that had not changed since
# the last one, at the head of a chain everything else on the page waits behind.
#
# Bounded and LRU because the catch-all answers every URL that is not a file, so
# the key set is whatever anyone asks for and not only what the site links to. A
# sweep of invented paths evicts, it does not grow.
_SHELL_LIMIT = 256

# Guards the two below together. Endpoints are sync `def`, so FastAPI runs them
# in a worker thread and two readers really are concurrent here.
_lock = threading.Lock()

# Bumped by `forget_shells`. A render that started before a write must not store
# what it read before it, so a result is kept only if the generation it began in
# is still current.
_generation = 0

# URL -> (document, stamp, rendered). The stamp is the (mtime, size) of the
# document the URL picked. A deploy rsyncs new documents and restarts this
# process, so the stamp is not what makes production correct — development,
# where the files change under a running server, is.
_shells = OrderedDict()

# A path segment srl's build will write a document under. ADR-0144.
SEGMENT = re.compile(r"[a-z0-9][a-z0-9._-]*")


def _stamp(document: Path) -> tuple[int, int]:
    info = document.stat()
    return info.st_mtime_ns, info.st_size


def _document(web_root: Path, path: str) -> tuple[Path, tuple[int, int]]:
    """The document that answers one URL, and its stamp. srl writes a prerendered
    route where a static host's directory index finds it, so `/projects` is
    `projects/index.html`. `/` gets the document of the route it redirects to.
    Every other URL gets the fallback, `index.html`. A segment that breaks srl's
    rule has no document, which also keeps `..` and `/assets/` out."""
    segments = (FRONT_ROUTE if path == "/" else path).split("/")
    if (
        len(segments) > 1
        and segments[0] == ""
        and segments[1] != "assets"
        and all(SEGMENT.fullmatch(segment) for segment in segments[1:])
    ):
        prerendered = web_root.joinpath(*segments[1:], "index.html")
        try:
            return prerendered, _stamp(prerendered)
        except (FileNotFoundError, NotADirectoryError):
            pass
    fallback = web_root / "index.html"
    return fallback, _stamp(fallback)


def forget_shells() -> None:
    """Drop every rendered document. Called by the endpoints that write the rows
    `describe` reads — the profile and the posts — because a title the owner just
    changed must not keep being served from before they did."""
    global _generation
    with _lock:
        _generation += 1
        _shells.clear()


def shell(web_root: Path, path: str) -> str:
    """The document one URL is answered with: `render_shell` at most once per
    (build, edit, URL), and a dict lookup for every request after that."""
    document, stamp = _document(web_root, path)

    with _lock:
        generation = _generation
        kept = _shells.get(path)
        if kept is not None and kept[0] == document and kept[1] == stamp:
            _shells.move_to_end(path)
            return kept[2]

    # Outside the lock: this is the query, and two readers racing the same cold
    # path is one wasted render rather than one blocking the other.
    head = describe(path)
    served = web_root / "index.html" if head.unpublished else document
    rendered = render_shell(served.read_text("utf-8"), path, head)

    with _lock:
        if generation == _generation:
            _shells[path] = (document, stamp, rendered)
            _shells.move_to_end(path)
            while len(_shells) > _SHELL_LIMIT:
                _shells.popitem(last=False)
    return rendered


def _element(name: str, value) -> str:
    return f"      <{name}>{escape(str(value))}</{name}>\n"


def feed() -> str:
    """RSS 2.0, with the two extensions every reader understands: `dc:creator`
    for the byline and Media RSS for the cover.

    Media RSS and not `<enclosure>`, which is the older spelling of the same
    idea: `enclosure` requires a byte length, and the length that is stored is
    the source image's rather than the WebP the site actually serves. A number
    that is wrong is worse than an element that is absent, and `media:content`
    asks for a type and a URL, both of which are known.

    Summaries and not full posts. `description` carries the summary the post
    already has, or its opening paragraph, because rendering the body would mean
    a Markdown implementation in this process that agrees with the one in the
    browser — and two renderers that disagree is a feed that quietly publishes
    something the site does not show.
    """
    with db.connect() as connection:
        profile = db.one(connection, "SELECT name, headline, bio, avatar_url FROM profile WHERE id = 1")
        posts = db.rows(
            connection,
            """SELECT id, slug, title, summary, body, language, cover_url, published_on, updated_at
               FROM posts WHERE draft = 0 ORDER BY published_on DESC, id DESC LIMIT 40""",
        )
        # One query for every tag in the feed rather than one per item: a
        # category list is the cheapest thing here and should not be forty round
        # trips.
        tagged = {}
        if posts:
            placeholders = ", ".join(["%s"] * len(posts))
            for row in db.rows(
                connection,
                f"SELECT post_id, tag FROM post_tags WHERE post_id IN ({placeholders}) ORDER BY tag",
                tuple(post["id"] for post in posts),
            ):
                tagged.setdefault(row["post_id"], []).append(row["tag"])

    title = profile["name"] or config.SITE_TITLE
    description = profile["headline"] or profile["bio"][:200] or title
    avatar = _absolute(profile["avatar_url"] or "")

    items = []
    for post in posts:
        link = f"{config.SITE_ORIGIN}/blog/{post['slug']}"
        stamp = datetime.combine(post["published_on"], datetime.min.time()).replace(tzinfo=timezone.utc)
        summary = post["summary"] or _first_paragraph(post["body"], 400)

        item = "    <item>\n"
        item += _element("title", post["title"])
        item += _element("link", link)
        item += f'      <guid isPermaLink="true">{escape(link)}</guid>\n'
        item += f"      <pubDate>{format_datetime(stamp)}</pubDate>\n"
        item += _element("dc:creator", title)
        # The tags the post carries, which on this blog are what a reader would
        # subscribe to a part of: a review, four stars, Ernst Jünger.
        for tag in tagged.get(post["id"], []):
            item += _element("category", tag)
        item += _element("description", summary)
        cover = _absolute(post["cover_url"])
        if cover:
            # Every cover is a WebP: media.store re-encodes whatever was uploaded,
            # so the type is known without reading the file.
            item += f'      <media:content url="{escape(cover)}" type="image/webp" medium="image" />\n'
        item += "    </item>"
        items.append(item)

    # The language of the writing, not of the interface. All fifty posts are in
    # Italian and an `en` here would tell a reader's language filter to hide
    # them; taking it from the posts means the day one is written in English the
    # channel stops claiming otherwise on its own.
    languages = [post["language"] for post in posts if post["language"]]
    language = max(set(languages), key=languages.count) if languages else "it"

    built = max((post["updated_at"] for post in posts), default=None)

    channel = "  <channel>\n"
    channel += f"    <title>{escape(title)}</title>\n"
    channel += f"    <link>{escape(config.SITE_ORIGIN)}</link>\n"
    channel += f"    <description>{escape(description)}</description>\n"
    channel += f"    <language>{escape(language)}</language>\n"
    channel += f'    <atom:link href="{escape(config.SITE_ORIGIN)}/feed.xml" rel="self" type="application/rss+xml" />\n'
    if built is not None:
        channel += f"    <lastBuildDate>{format_datetime(built.replace(tzinfo=timezone.utc))}</lastBuildDate>\n"
    # Six hours, matching nothing in particular except the rate at which this
    # site changes: a reader that honours it stops asking forty times a day.
    channel += "    <ttl>360</ttl>\n"
    channel += f"    <generator>{escape(config.SITE_TITLE)}</generator>\n"
    channel += "    <docs>https://www.rssboard.org/rss-specification</docs>\n"
    if avatar:
        channel += (
            "    <image>\n"
            f"      <url>{escape(avatar)}</url>\n"
            f"      <title>{escape(title)}</title>\n"
            f"      <link>{escape(config.SITE_ORIGIN)}</link>\n"
            "    </image>\n"
        )
    channel += "\n".join(items)
    channel += "\n  </channel>\n"

    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"\n'
        '     xmlns:dc="http://purl.org/dc/elements/1.1/"\n'
        '     xmlns:media="http://search.yahoo.com/mrss/">\n'
        + channel
        + "</rss>\n"
    )


def routes() -> list[tuple[str, datetime | None]]:
    """Every public page and when it last changed, where that is known. The sitemap
    lists them, and they are the routes that have a prerendered document."""
    with db.connect() as connection:
        posts = db.rows(
            connection,
            "SELECT slug, updated_at FROM posts WHERE draft = 0 ORDER BY published_on DESC",
        )
    sections = [(path, None) for path in ("/projects", "/art", "/cv", "/blog")]
    return sections + [(f"/blog/{row['slug']}", row["updated_at"]) for row in posts]


def sitemap() -> str:
    entries = []
    for path, updated in routes():
        lastmod = "" if updated is None else f"<lastmod>{updated.date().isoformat()}</lastmod>"
        entries.append(f"  <url><loc>{escape(config.SITE_ORIGIN + path)}</loc>{lastmod}</url>")
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(entries)
        + "\n</urlset>\n"
    )
