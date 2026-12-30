"""POST /api/newsletter, against a stand-in for Buttondown.

The list is Buttondown's, so what is worth a test is what this side decides: what
each state of an address asks for, what a reader is told, and how many signups one
address may send.
"""

import json

import httpx
import pytest

from app import config, seo
from app.routers import newsletter
from conftest import TEST_IP

EMAIL = "ulisse+blog@example.com"
PATH = "/v1/subscribers/ulisse%2Bblog%40example.com"


@pytest.fixture
def buttondown(monkeypatch):
    """Answers from a list, in order, and keeps the requests it was sent."""

    class Stand:
        answers: list[httpx.Response | Exception] = []
        requests: list[httpx.Request] = []

    stand = Stand()
    stand.answers, stand.requests = [], []

    def answer(request):
        stand.requests.append(request)
        reply = stand.answers.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    real = newsletter._client

    def client():
        with real() as made:
            return httpx.Client(base_url=made.base_url, headers=made.headers, transport=httpx.MockTransport(answer))

    monkeypatch.setattr(config, "BUTTONDOWN_API_KEY", "a-key")
    monkeypatch.setattr(newsletter, "_client", client)
    monkeypatch.setattr(newsletter, "_recent", {})
    return stand


def _refused(code, status=400):
    return httpx.Response(status, json={"code": code, "detail": "said no"})


def _sent(stand):
    return [(request.method, request.url.raw_path.decode()) for request in stand.requests]


def _sign_up(client, email=EMAIL):
    return client.post("/api/newsletter", json={"email": email})


def test_a_new_address_is_passed_on_unconfirmed(client, buttondown):
    """No `type`, because naming one is how Buttondown is told to skip the
    confirmation email."""
    buttondown.answers = [httpx.Response(201, json={"type": "unactivated"})]

    response = _sign_up(client)

    assert response.status_code == 202
    assert response.headers["cache-control"] == "no-store"
    assert _sent(buttondown) == [("POST", "/v1/subscribers")]
    assert json.loads(buttondown.requests[0].content) == {"email_address": EMAIL, "ip_address": TEST_IP}
    assert buttondown.requests[0].headers["authorization"] == "Token a-key"


def test_an_active_subscriber_is_left_alone_and_not_revealed(client, buttondown):
    buttondown.answers = [httpx.Response(201, json={})]
    new = _sign_up(client)

    buttondown.answers = [_refused("email_already_exists"), httpx.Response(200, json={"type": "regular"})]
    listed = _sign_up(client)

    assert (listed.status_code, listed.json()) == (new.status_code, new.json())
    assert _sent(buttondown)[1:] == [("POST", "/v1/subscribers"), ("GET", PATH)]


def test_an_unconfirmed_address_gets_its_confirmation_again(client, buttondown):
    buttondown.answers = [
        _refused("email_already_exists"),
        httpx.Response(200, json={"type": "unactivated"}),
        httpx.Response(200),
    ]

    assert _sign_up(client).status_code == 202
    assert _sent(buttondown)[-1] == ("POST", f"{PATH}/send-reminder")


def test_an_unsubscribed_address_has_to_confirm_to_come_back(client, buttondown):
    buttondown.answers = [
        _refused("email_already_exists"),
        httpx.Response(200, json={"type": "unsubscribed"}),
        httpx.Response(201, json={}),
    ]

    assert _sign_up(client).status_code == 202
    again = buttondown.requests[-1]
    assert again.headers["x-buttondown-collision-behavior"] == "add"
    assert json.loads(again.content)["type"] == "unactivated"


@pytest.mark.parametrize("email", ["", "ulisse", "ulisse@example", "a b@example.com", f"{'a' * 250}@example.com"])
def test_what_is_not_an_address_is_not_sent(client, buttondown, email):
    assert _sign_up(client, email).status_code == 422
    assert buttondown.requests == []


def test_an_address_buttondown_cannot_read_is_the_readers_to_fix(client, buttondown):
    buttondown.answers = [_refused("email_invalid")]

    response = _sign_up(client)

    assert (response.status_code, response.json()["detail"]) == (422, "email_invalid")


@pytest.mark.parametrize(
    "answer",
    [
        _refused("ip_address_spammy"),
        httpx.Response(500, text="<html>"),
        httpx.Response(409),
        httpx.ConnectError(f"no route to {EMAIL}"),
    ],
)
def test_any_other_failure_is_one_answer_and_logs_no_address(client, buttondown, caplog, answer):
    buttondown.answers = [answer]

    with caplog.at_level("WARNING"):
        response = _sign_up(client)

    assert (response.status_code, response.json()["detail"]) == (502, "newsletter_unavailable")
    assert "santella.newsletter" in {record.name for record in caplog.records}
    assert EMAIL not in caplog.text


def test_one_address_may_send_so_many_signups_per_window(client, buttondown, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(newsletter.time, "monotonic", lambda: clock[0])
    limit = config.NEWSLETTER_MAX_SIGNUPS
    buttondown.answers = [httpx.Response(201, json={}) for _ in range(limit + 1)]

    assert [_sign_up(client).status_code for _ in range(limit)] == [202] * limit
    refused = _sign_up(client)
    assert (refused.status_code, refused.json()["detail"]) == (429, "too_many_signups")
    assert len(buttondown.requests) == limit

    clock[0] += config.NEWSLETTER_WINDOW_MINUTES * 60
    assert _sign_up(client).status_code == 202
    assert list(newsletter._recent) == [TEST_IP]


def test_without_a_key_there_is_no_newsletter(client, buttondown, monkeypatch):
    monkeypatch.setattr(config, "BUTTONDOWN_API_KEY", "")

    assert _sign_up(client).status_code == 503
    assert client.get("/api/site").json()["newsletter"] is False
    assert "/privacy" not in [path for path, _ in seo.routes()]


def test_with_a_key_the_site_offers_it(client, buttondown):
    assert client.get("/api/site").json()["newsletter"] is True
    assert "/privacy" in [path for path, _ in seo.routes()]
