"""What the public profile says about its owner."""

from fastapi.testclient import TestClient

from app.main import app


def test_the_email_stays_in_the_database():
    """Anybody can read /api/site, so an address in it is a published one."""
    profile = TestClient(app).get("/api/site").json()["profile"]
    assert "name" in profile
    assert "email" not in profile
