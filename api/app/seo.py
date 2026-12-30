import re
from datetime import datetime, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape

from . import config, db

# The feed and the sitemap. Each page's head comes from its route in
# web/src/head.js, which srl writes on every navigation and into every
# prerendered document.

# Where the router sends `/`. The front door is answered with this route's
# document, so it paints as early as the page it becomes.
FRONT_ROUTE = "/projects"

# The language a reader gets when the browser asks for none the post is in.
# web/src/services/language.js has the same rule.
DEFAULT_LANGUAGE = "en"

# How a language calls itself, in the feed's line about a translation.
LANGUAGE_NAMES = {"en": "English", "it": "Italiano"}


def _absolute(url: str) -> str:
    """A path the site serves, as an address a reader can fetch. A feed is read
    away from this site, so a bare `/media/…` in it resolves against the reader's
    host."""
    if url == "" or url.startswith(("http://", "https://")):
        return url
    return f"{config.SITE_ORIGIN}{url}"


def _first_paragraph(markdown: str, limit: int = 200) -> str:
    """The opening paragraph as plain text. web/src/head.js has the same rule for
    a post's description."""
    for block in markdown.split("\n\n"):
        text = re.sub(r"[#*_>`\[\]!]|\(https?://[^)]*\)", "", block).strip()
        if text:
            return text[:limit].rstrip() + ("…" if len(text) > limit else "")
    return ""


def _element(name: str, value) -> str:
    return f"      <{name}>{escape(str(value))}</{name}>\n"


def _translations(connection) -> dict[int, list[dict]]:
    """The published translations of the published posts, by post id."""
    found = {}
    for row in db.rows(
        connection,
        """SELECT t.post_id, t.language, t.slug, t.updated_at
           FROM post_translations t JOIN posts p ON p.id = t.post_id
           WHERE t.draft = 0 AND p.draft = 0 ORDER BY t.language""",
    ):
        found.setdefault(row["post_id"], []).append(row)
    return found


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

    One item per post, in the language it was written in. A translation is a line
    at the end of the description, so a subscriber gets the post once.
    """
    with db.connect() as connection:
        profile = db.one(connection, "SELECT name, headline, bio, avatar_url FROM profile WHERE id = 1")
        posts = db.rows(
            connection,
            """SELECT id, slug, title, summary, body, language, cover_url, published_on, updated_at
               FROM posts WHERE draft = 0 ORDER BY published_on DESC, id DESC LIMIT 40""",
        )
        translated = _translations(connection)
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
        for translation in translated.get(post["id"], []):
            name = LANGUAGE_NAMES.get(translation["language"], translation["language"])
            summary += f"\n\n{name}: {config.SITE_ORIGIN}/blog/{translation['slug']}"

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


def _pages() -> list[tuple[str, datetime | None, dict[str, str]]]:
    """Every public page, when it last changed, where that is known, and its path in
    each language, for a post that has more than one."""
    with db.connect() as connection:
        posts = db.rows(
            connection,
            "SELECT id, slug, language, updated_at FROM posts WHERE draft = 0 ORDER BY published_on DESC",
        )
        translated = _translations(connection)
    paths = ["/projects", "/art", "/cv", "/blog"]
    if config.BUTTONDOWN_API_KEY != "":
        paths.append("/privacy")
    pages = [(path, None, {}) for path in paths]
    for post in posts:
        versions = [post, *translated.get(post["id"], [])]
        languages = {row["language"]: f"/blog/{row['slug']}" for row in versions} if len(versions) > 1 else {}
        pages += [(f"/blog/{row['slug']}", row["updated_at"], languages) for row in versions]
    return pages


def routes() -> list[tuple[str, datetime | None]]:
    """Every public page and when it last changed. The sitemap lists them, and they
    are the routes that have a prerendered document."""
    return [(path, updated) for path, updated, _ in _pages()]


def sitemap() -> str:
    """The languages of a post are named here and not in its head, because srl's
    route head writes a title and meta tags and no links. Each version lists every
    version, itself included, which is what a search engine asks for."""
    entries = []
    for path, updated, languages in _pages():
        lastmod = "" if updated is None else f"<lastmod>{updated.date().isoformat()}</lastmod>"
        alternates = dict(languages)
        if DEFAULT_LANGUAGE in languages:
            alternates["x-default"] = languages[DEFAULT_LANGUAGE]
        links = "".join(
            f'<xhtml:link rel="alternate" hreflang="{escape(language)}" href="{escape(config.SITE_ORIGIN + other)}" />'
            for language, other in alternates.items()
        )
        entries.append(f"  <url><loc>{escape(config.SITE_ORIGIN + path)}</loc>{lastmod}{links}</url>")
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n'
        '        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
        + "\n".join(entries)
        + "\n</urlset>\n"
    )
