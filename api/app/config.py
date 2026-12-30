import os
import secrets
from pathlib import Path

DB = {
    "host": os.environ.get("DB_HOST", "127.0.0.1"),
    "port": int(os.environ.get("DB_PORT", "3306")),
    "user": os.environ.get("DB_USER", "santella"),
    "password": os.environ.get("DB_PASSWORD", ""),
    "database": os.environ.get("DB_NAME", "santella"),
}

MEDIA_ROOT = Path(os.environ.get("MEDIA_ROOT", "./media")).resolve()
MEDIA_URL = os.environ.get("MEDIA_URL", "/media")

SITE_ORIGIN = os.environ.get("SITE_ORIGIN", "http://localhost:8000")
SITE_TITLE = os.environ.get("SITE_TITLE", "Bernardo Giordano")

# Off only for http://localhost: a Secure cookie is never stored over plain HTTP,
# which looks exactly like a broken login. Anything else must set it.
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "0") == "1"
COOKIE_NAME = "sid"
SESSION_TTL_HOURS = int(os.environ.get("SESSION_TTL_HOURS", "168"))

# The window the browser is told the session is good for. Shorter than the real
# TTL so srl's AuthSession refreshes and the cookie's last_seen_at keeps moving.
SESSION_WINDOW_MINUTES = int(os.environ.get("SESSION_WINDOW_MINUTES", "30"))

LOGIN_MAX_ATTEMPTS = int(os.environ.get("LOGIN_MAX_ATTEMPTS", "10"))
LOGIN_WINDOW_MINUTES = int(os.environ.get("LOGIN_WINDOW_MINUTES", "15"))

GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
GITHUB_REFRESH_HOURS = int(os.environ.get("GITHUB_REFRESH_HOURS", "6"))

# The accounts the site's two totals add up. Not the project list: that is a
# curation of five or six things worth a paragraph each, and the numbers over
# the list are meant to be the whole of the work — which is currently 38
# repositories across a personal account and an organisation.
#
# A sweep of these costs one listing request per account plus one per non-fork
# repository, so it is the expensive half of the poller and the reason a
# GITHUB_TOKEN stops being optional: the unauthenticated allowance is 60 requests
# an hour and a sweep is most of it.
GITHUB_OWNERS = tuple(
    owner.strip()
    for owner in os.environ.get("GITHUB_OWNERS", "BernardoGiordano,FlagBrew").split(",")
    if owner.strip()
)

# The registries are cheap: one request per package against services with no
# published rate limit worth planning around, and a handful of packages. Kept
# separate from GITHUB_REFRESH_HOURS so that tightening one does not tighten the
# sweep that costs forty GitHub requests.
PACKAGE_REFRESH_HOURS = int(os.environ.get("PACKAGE_REFRESH_HOURS", "12"))

# How long one reader counts as the same reader. A refresh, the back button and
# the second tab they opened are one visit; coming back tomorrow is another.
VISIT_WINDOW_HOURS = int(os.environ.get("VISIT_WINDOW_HOURS", "6"))

# Salts the digest that stands in for a visitor in visit_marks. No address is
# stored anywhere -- the digest is the whole record -- and a salt nobody else
# knows is what stops that digest from being a lookup table anyone with a dump
# could walk back to an address. Unset means one made up at startup: deduplication
# then restarts with the process, which costs a handful of double counts per
# deploy and nothing else.
VISIT_SALT = os.environ.get("VISIT_SALT") or secrets.token_hex(32)

# Buttondown holds the newsletter's list and sends its mail. Without a key the site
# shows no signup form and no link to the privacy notice.
BUTTONDOWN_API_KEY = os.environ.get("BUTTONDOWN_API_KEY", "")

# How many signups one address may send per window.
NEWSLETTER_MAX_SIGNUPS = int(os.environ.get("NEWSLETTER_MAX_SIGNUPS", "5"))
NEWSLETTER_WINDOW_MINUTES = int(os.environ.get("NEWSLETTER_WINDOW_MINUTES", "60"))

UPLOAD_MAX_BYTES = int(os.environ.get("UPLOAD_MAX_BYTES", str(20 * 1024 * 1024)))
# The ladder every upload is re-encoded down. 240 is here because the smallest
# box the site renders a picture in is the 60px avatar on a phone, and 480 --
# which was the floor -- is a desktop asset on that screen. The upper end is the
# post banner at 2x. Which of these a given upload actually has is recorded per
# row in `media.widths`, so changing this tuple affects new uploads only.
IMAGE_WIDTHS = (240, 480, 960, 1600)
IMAGE_QUALITY = int(os.environ.get("IMAGE_QUALITY", "82"))

# The served public tree. Set, this process keeps a finished document per
# published route there, and answers a navigation nginx sends it with that
# document, or with the fallback.
WEB_ROOT = Path(os.environ["WEB_ROOT"]).resolve() if os.environ.get("WEB_ROOT") else None

# Where the site's package.json, its node_modules and its build, dist/web, sit on
# this machine. srl keeps its render record here too. Set, a write renders again
# the documents whose reads changed, which needs Node here. Unset, a document is as
# old as the last deploy.
RENDER_ROOT = Path(os.environ["RENDER_ROOT"]).resolve() if os.environ.get("RENDER_ROOT") else None

# This process, as the renderer of those documents reaches it.
API_ORIGIN = os.environ.get("API_ORIGIN", "http://127.0.0.1:8001")
