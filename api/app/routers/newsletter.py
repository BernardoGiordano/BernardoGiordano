import logging
import threading
import time
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import config
from ..models import NewsletterBody

log = logging.getLogger("santella.newsletter")

router = APIRouter(prefix="/api/newsletter", tags=["newsletter"])

BUTTONDOWN = "https://api.buttondown.com/v1"

# Buttondown's codes for an address it already holds, and for one it can't read.
ALREADY_LISTED = {"email_already_exists", "subscriber_already_exists"}
UNREADABLE = {"email_empty", "email_invalid"}

# When each address signed up, inside the window. It stays in memory, so that no
# visitor's address reaches the disk.
_recent: dict[str, list[float]] = {}
_lock = threading.Lock()


def _throttled(host: str) -> bool:
    now = time.monotonic()
    since = now - config.NEWSLETTER_WINDOW_MINUTES * 60
    with _lock:
        for idle in [key for key, times in _recent.items() if times[-1] <= since]:
            del _recent[idle]
        times = [at for at in _recent.get(host, []) if at > since]
        if len(times) >= config.NEWSLETTER_MAX_SIGNUPS:
            return True
        _recent[host] = [*times, now]
        return False


def _client() -> httpx.Client:
    return httpx.Client(
        base_url=BUTTONDOWN,
        timeout=10.0,
        headers={"Authorization": f"Token {config.BUTTONDOWN_API_KEY}"},
    )


def _refusal(response: httpx.Response) -> str:
    """The code Buttondown refused with, or '' when it did not refuse."""
    if response.is_success:
        return ""
    try:
        code = response.json().get("code")
    except (ValueError, AttributeError):
        code = None
    return code or f"http_{response.status_code}"


def _sign_up(client: httpx.Client, email: str, host: str) -> str:
    """Ask Buttondown to send `email` a confirmation. Returns its refusal, or ''.

    An address already on the list gets what its state calls for. One that never
    confirmed gets the confirmation again, and one that unsubscribed may come back
    by confirming. An active one is left alone, because `add` would make it confirm
    again, and anybody can type somebody else's address."""
    subscriber = {"email_address": email, "ip_address": host}
    refusal = _refusal(client.post("/subscribers", json=subscriber))
    if refusal not in ALREADY_LISTED:
        return refusal

    path = f"/subscribers/{quote(email, safe='')}"
    found = client.get(path)
    if not found.is_success:
        return _refusal(found)

    state = found.json().get("type")
    if state == "unactivated":
        return _refusal(client.post(f"{path}/send-reminder"))
    if state == "unsubscribed":
        return _refusal(
            client.post(
                "/subscribers",
                json={**subscriber, "type": "unactivated"},
                headers={"X-Buttondown-Collision-Behavior": "add"},
            )
        )
    return ""


@router.post("", status_code=202)
def subscribe(body: NewsletterBody, request: Request):
    """Pass one address to Buttondown and keep nothing.

    An address already on the list is answered like a new one, so the form can't be
    used to ask who subscribes."""
    if config.BUTTONDOWN_API_KEY == "":
        raise HTTPException(status_code=503, detail="newsletter_off")

    host = request.client.host if request.client else ""
    if _throttled(host):
        raise HTTPException(status_code=429, detail="too_many_signups")

    try:
        with _client() as client:
            refusal = _sign_up(client, body.email, host)
    except (httpx.HTTPError, ValueError) as cause:
        # The type alone, because the message can hold a URL with the address in it.
        log.warning("Buttondown did not answer a signup: %s", type(cause).__name__)
        raise HTTPException(status_code=502, detail="newsletter_unavailable") from cause

    if refusal in UNREADABLE:
        raise HTTPException(status_code=422, detail="email_invalid")
    if refusal:
        log.warning("Buttondown refused a signup: %s", refusal)
        raise HTTPException(status_code=502, detail="newsletter_unavailable")
    return {"accepted": True}
