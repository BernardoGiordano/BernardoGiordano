import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response

from .. import auth, db, media, pixels, snapshots
from ..auth import require_writer
from ..models import PostBody, PostPatch, TranslationBody, post_json, version_json

router = APIRouter(prefix="/api/posts", tags=["posts"])

COLUMNS = {
    "slug": "slug",
    "title": "title",
    "summary": "summary",
    "body": "body",
    "coverUrl": "cover_url",
    "language": "language",
    "publishedOn": "published_on",
    "draft": "draft",
    # Derived, not accepted: PostPatch has no such field, so it can only be set
    # by the recount below.
    "readingMinutes": "reading_minutes",
}

WORDS_PER_MINUTE = 220

LANGUAGE = r"^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,4})?$"

# A post's views are the sum over its languages. Each language has a counter of its
# own, keyed by its slug.
VIEWS = """(SELECT COALESCE(SUM(v.views), 0) FROM visits v
             WHERE v.scope = 'post'
               AND (v.ref = p.slug
                    OR v.ref IN (SELECT s.slug FROM post_translations s WHERE s.post_id = p.id)))"""


def reading_minutes(body: str) -> int:
    return max(1, round(len(re.findall(r"\w+", body, flags=re.UNICODE)) / WORDS_PER_MINUTE))


def _tags_for(connection, post_ids):
    if not post_ids:
        return {}
    marks = ", ".join(["%s"] * len(post_ids))
    grouped = {}
    for row in db.rows(connection, f"SELECT post_id, tag FROM post_tags WHERE post_id IN ({marks}) ORDER BY tag", tuple(post_ids)):
        grouped.setdefault(row["post_id"], []).append(row["tag"])
    return grouped


def _versions_for(connection, posts, include_drafts: bool):
    """Every language each post can be read in, by post id, the original first. A
    translation of a draft is a draft too, whatever its own flag says."""
    versions = {post["id"]: [version_json(post, bool(post["draft"]))] for post in posts}
    if not versions:
        return versions
    drafts = {post["id"]: bool(post["draft"]) for post in posts}
    marks = ", ".join(["%s"] * len(versions))
    for row in db.rows(
        connection,
        f"""SELECT post_id, language, slug, title, summary, draft, reading_minutes
            FROM post_translations WHERE post_id IN ({marks}) ORDER BY language""",
        tuple(versions),
    ):
        draft = drafts[row["post_id"]] or bool(row["draft"])
        if include_drafts or not draft:
            versions[row["post_id"]].append(version_json(row, draft))
    return versions


def _slug_taken(connection, slug: str, post_id: int = 0, language: str = "") -> bool:
    """Whether another post or translation answers at `slug`. The version being
    written is named by its post and, for a translation, its language."""
    post = db.one(connection, "SELECT id FROM posts WHERE slug = %s", (slug,))
    if post is not None and (post["id"] != post_id or language != ""):
        return True
    translation = db.one(connection, "SELECT post_id, language FROM post_translations WHERE slug = %s", (slug,))
    return translation is not None and (translation["post_id"], translation["language"]) != (post_id, language)


def _signed_in(connection, request: Request, response: Response) -> bool:
    """Drafts are visible only to the owner. Checked without a dependency because
    the list endpoint is public and a dependency raising 401 would close it.

    The owner's answer is not cached, unlike a reader's. A write to one language
    changes what every other one says about it, and the owner looks right after."""
    signed_in = auth.current(connection, request) is not None
    if signed_in:
        response.headers["Cache-Control"] = "no-store"
    return signed_in


@router.get("")
def list_posts(
    request: Request,
    response: Response,
    tag: str | None = None,
    limit: int = Query(default=12, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
):
    with db.connect() as connection:
        include_drafts = _signed_in(connection, request, response)
        where = ["1 = 1"] if include_drafts else ["p.draft = 0"]
        params = []

        if tag:
            where.append("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag = %s)")
            params.append(tag)

        clause = " AND ".join(where)
        total = db.one(connection, f"SELECT COUNT(*) AS n FROM posts p WHERE {clause}", tuple(params))
        # The view counter is a table of its own, keyed by slug rather than by
        # id: it is written by an endpoint that is given a URL and never an
        # internal number, and a post that is deleted and rewritten under the
        # same address keeps the count that address earned.
        rows = db.rows(
            connection,
            f"""SELECT p.*, {VIEWS} AS views FROM posts p
                WHERE {clause}
                ORDER BY p.published_on DESC, p.id DESC LIMIT %s OFFSET %s""",
            (*params, limit, offset),
        )
        grouped = _tags_for(connection, [row["id"] for row in rows])
        versions = _versions_for(connection, rows, include_drafts)
        covers = media.srcsets(connection, [row["cover_url"] for row in rows])

        visible = "" if include_drafts else "WHERE p.draft = 0"
        tags = db.rows(
            connection,
            f"""SELECT t.tag, COUNT(*) AS n FROM post_tags t JOIN posts p ON p.id = t.post_id
                {visible} GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT 40""",
        )

        return {
            "rows": [
                post_json(
                    row,
                    grouped.get(row["id"], []),
                    versions[row["id"]],
                    include_body=False,
                    srcset=covers.get(row["cover_url"], ""),
                    pixels=pixels.dissolve(row["cover_url"], pixels.POST),
                )
                for row in rows
            ],
            "total": total["n"],
            "tags": [row["tag"] for row in tags],
        }


@router.get("/{slug}")
def read_post(slug: str, request: Request, response: Response):
    """The post in the language `slug` names."""
    with db.connect() as connection:
        named = db.one(
            connection,
            """SELECT id AS post_id, NULL AS language FROM posts WHERE slug = %s
               UNION ALL SELECT post_id, language FROM post_translations WHERE slug = %s""",
            (slug, slug),
        )
        signed_in = _signed_in(connection, request, response)
        post = None if named is None else _read(connection, named["post_id"], named["language"], signed_in)
        if post is None:
            raise HTTPException(status_code=404, detail="no_such_post")
        return post


def _read(connection, post_id: int, language: str | None = None, include_drafts: bool = True) -> dict | None:
    """One whole post, in the language it was written in or in the translation
    `language` names. None when there is no such version, or it is a draft and
    drafts were not asked for. A link preview reads its cover from the head."""
    row = db.one(connection, f"SELECT p.*, {VIEWS} AS views FROM posts p WHERE p.id = %s", (post_id,))
    if row is None or (row["draft"] and not include_drafts):
        return None
    versions = _versions_for(connection, [row], include_drafts)[post_id]
    if language is not None:
        translation = db.one(
            connection,
            """SELECT language, slug, title, summary, body, draft, reading_minutes
               FROM post_translations WHERE post_id = %s AND language = %s""",
            (post_id, language),
        )
        if translation is None or (translation["draft"] and not include_drafts):
            return None
        row = {**row, **translation}

    cover = row["cover_url"] or ""
    return post_json(
        row,
        _tags_for(connection, [post_id]).get(post_id, []),
        versions,
        include_body=True,
        srcset=media.srcset(connection, cover),
        share=media.shareable(cover),
        pixels=pixels.dissolve(cover, pixels.POST),
    )


def _write_tags(connection, post_id: int, tags):
    db.execute(connection, "DELETE FROM post_tags WHERE post_id = %s", (post_id,))
    cleaned = sorted({tag.strip().lower()[:64] for tag in tags if tag.strip()})
    if cleaned:
        db.many(connection, "INSERT INTO post_tags (post_id, tag) VALUES (%s, %s)", [(post_id, tag) for tag in cleaned])


# A post made a draft, deleted or given a new slug leaves a document nginx would
# keep serving, so it goes before the write answers. This runs after the commit,
# so the published routes are the ones the write left.
def _after_write() -> None:
    snapshots.withdraw()
    snapshots.changed()


@router.post("", status_code=201)
def create_post(body: PostBody, request: Request, _=Depends(require_writer)):
    with db.connect() as connection:
        if _slug_taken(connection, body.slug):
            raise HTTPException(status_code=409, detail="slug_taken")
        post_id = db.execute(
            connection,
            """INSERT INTO posts (slug, title, summary, body, cover_url, language, published_on, draft, reading_minutes)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (
                body.slug, body.title, body.summary, body.body, body.coverUrl, body.language,
                body.publishedOn, body.draft, reading_minutes(body.body),
            ),
        )
        _write_tags(connection, post_id, body.tags)
        answer = _read(connection, post_id)

    _after_write()
    return answer


@router.put("/{post_id}")
def update_post(post_id: int, patch: PostPatch, _=Depends(require_writer)):
    fields = {k: v for k, v in patch.model_dump(exclude_unset=True).items() if k in COLUMNS}
    with db.connect() as connection:
        if db.one(connection, "SELECT id FROM posts WHERE id = %s", (post_id,)) is None:
            raise HTTPException(status_code=404, detail="no_such_post")

        if "slug" in fields and _slug_taken(connection, fields["slug"], post_id):
            raise HTTPException(status_code=409, detail="slug_taken")

        if "language" in fields and _translated(connection, post_id, fields["language"]):
            raise HTTPException(status_code=409, detail="language_taken")

        if "body" in fields:
            fields["readingMinutes"] = reading_minutes(fields["body"])

        if fields:
            assignments = ", ".join(f"{COLUMNS[key]} = %s" for key in fields)
            db.execute(connection, f"UPDATE posts SET {assignments} WHERE id = %s", [*fields.values(), post_id])

        if patch.tags is not None:
            _write_tags(connection, post_id, patch.tags)

        answer = _read(connection, post_id)

    _after_write()
    return answer


@router.delete("/{post_id}", status_code=204)
def delete_post(post_id: int, _=Depends(require_writer)):
    with db.connect() as connection:
        db.execute(connection, "DELETE FROM posts WHERE id = %s", (post_id,))

    _after_write()


def _translated(connection, post_id: int, language: str) -> bool:
    return (
        db.one(
            connection,
            "SELECT post_id FROM post_translations WHERE post_id = %s AND language = %s",
            (post_id, language),
        )
        is not None
    )


TranslationLanguage = Annotated[str, Path(max_length=8, pattern=LANGUAGE)]


@router.post("/{post_id}/translations/{language}", status_code=201)
def create_translation(
    post_id: int, language: TranslationLanguage, body: TranslationBody, _=Depends(require_writer)
):
    """Refuses a language the post already has, so a page that was opened before a
    translation was written cannot write over it."""
    with db.connect() as connection:
        post = db.one(connection, "SELECT language FROM posts WHERE id = %s", (post_id,))
        if post is None:
            raise HTTPException(status_code=404, detail="no_such_post")
        if post["language"] == language or _translated(connection, post_id, language):
            raise HTTPException(status_code=409, detail="language_taken")
        if _slug_taken(connection, body.slug):
            raise HTTPException(status_code=409, detail="slug_taken")

        db.execute(
            connection,
            """INSERT INTO post_translations (slug, title, summary, body, draft, reading_minutes, post_id, language)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
            (*_translation_values(body), post_id, language),
        )
        answer = _read(connection, post_id, language)

    _after_write()
    return answer


@router.put("/{post_id}/translations/{language}")
def update_translation(
    post_id: int, language: TranslationLanguage, body: TranslationBody, _=Depends(require_writer)
):
    with db.connect() as connection:
        if not _translated(connection, post_id, language):
            raise HTTPException(status_code=404, detail="no_such_translation")
        if _slug_taken(connection, body.slug, post_id, language):
            raise HTTPException(status_code=409, detail="slug_taken")

        db.execute(
            connection,
            """UPDATE post_translations
               SET slug = %s, title = %s, summary = %s, body = %s, draft = %s, reading_minutes = %s
               WHERE post_id = %s AND language = %s""",
            (*_translation_values(body), post_id, language),
        )
        answer = _read(connection, post_id, language)

    _after_write()
    return answer


def _translation_values(body: TranslationBody) -> tuple:
    return (body.slug, body.title, body.summary, body.body, body.draft, reading_minutes(body.body))


@router.delete("/{post_id}/translations/{language}", status_code=204)
def delete_translation(post_id: int, language: str, _=Depends(require_writer)):
    with db.connect() as connection:
        db.execute(
            connection,
            "DELETE FROM post_translations WHERE post_id = %s AND language = %s",
            (post_id, language),
        )

    _after_write()
