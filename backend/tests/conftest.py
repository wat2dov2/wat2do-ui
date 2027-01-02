import base64
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from core.auth import get_current_user
from core.config import settings
from core.constants import ROLE_ADMIN, ROLE_USER
from core.prompts import DIR_VARIABLE
from main import app
from schemas.user import UserResponse
from services import claude_code, user_service
from services.instagram_emulator import device as emulator_device
from services.instagram_sessions import hand_post, notification, sitting

# One throwaway P-256 key signs and verifies every access token in the suite.
settings.auth_signing_key = base64.b64encode(
    ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.DER,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
).decode("ascii")


# The agent prompts live only on the Mac (core/prompts.py); tests read stand-ins
# with the same placeholders.
FIXTURE_PROMPTS = Path(__file__).parent / "fixtures/prompts"


@pytest.fixture(autouse=True)
def test_environment_settings(monkeypatch):
    """Isolate test cookies, redirects, email and prompts from developer settings."""
    monkeypatch.setenv(DIR_VARIABLE, str(FIXTURE_PROMPTS))
    monkeypatch.setattr(settings, "email_delivery_enabled", False)
    monkeypatch.setattr(settings, "cookie_domain", "")
    monkeypatch.setattr(settings, "frontend_url", "http://localhost:3000")
    monkeypatch.setattr(settings, "cors_origins", ["http://localhost:3000"])
    monkeypatch.setattr(settings, "cors_origin_regex", "")


@pytest.fixture(autouse=True)
def claude_runs_directory(monkeypatch, tmp_path):
    """Keep the Claude run log of mocked runs out of the real one in the home folder."""
    directory = tmp_path / "claude-runs"
    monkeypatch.setattr(claude_code, "RUNS_DIR", directory)
    # Kept emulator-agent runs too, which a mocked sitting would otherwise copy home.
    monkeypatch.setattr(claude_code, "KEPT_RUNS", tmp_path / "agent-runs")
    # And which logins are limited, which mocked 429s would otherwise write home.
    monkeypatch.setattr(claude_code, "LOGINS_FILE", tmp_path / "claude-logins.json")
    return directory


@pytest.fixture(autouse=True)
def no_real_phone(monkeypatch):
    """Keep every test off the Mac's emulator: one that forgot its stand-in opened a page on
    it while the worker was reading a school's account (2027-01-01)."""
    monkeypatch.setattr(emulator_device, "adb_path", lambda: "/nonexistent/adb")


@pytest.fixture(autouse=True)
def no_real_state(monkeypatch, tmp_path):
    """Keep what the sittings remember of the day, and the drafts they prepared, out of the
    real files in the home folder (2027-01-01: a test wrote a GIF into them)."""
    monkeypatch.setattr(sitting, "STATE_PATH", tmp_path / "sittings" / "sat.json")
    monkeypatch.setattr(hand_post, "PREPARED_DIR", tmp_path / "sittings" / "prepared")


@pytest.fixture(autouse=True)
def account_rests(monkeypatch, tmp_path):
    """Keep the accounts' challenge rests (``notification.pause``) out of the real file in
    the home folder, both what a test reads and what it writes."""
    path = tmp_path / "notification-agent" / "paused.json"
    monkeypatch.setattr(notification, "_PAUSED", path)
    monkeypatch.setattr(notification, "STATE_DIR", path.parent)
    return path


# In tests we make the auth id (JWT ``sub``) and the internal
# ``users.id`` the **same** UUID per actor. In production they're
# different columns with different values, but making them equal in
# tests means a mock event whose ``created_by`` is set to
# ``FAKE_USER["id"]`` also passes the post-migration ownership check
# (``db_user.id == resource.created_by``). One value to remember per
# actor rather than two.
FAKE_USER = {
    "id": "11111111-1111-1111-1111-111111111111",
    "email": "test@example.com",
    "aud": "authenticated",
    "role": "authenticated",
}

OTHER_USER = {
    "id": "22222222-2222-2222-2222-222222222222",
    "email": "other@example.com",
    "aud": "authenticated",
    "role": "authenticated",
}

ADMIN_USER = {
    "id": "33333333-3333-3333-3333-333333333333",
    "email": "admin@example.com",
    "aud": "authenticated",
    "role": "authenticated",
}


def make_db_user(
    auth_user: dict = FAKE_USER, *, role: str = ROLE_USER, **overrides
) -> UserResponse:
    """Build a ``UserResponse`` whose ``.id`` matches ``auth_user["id"]``.

    Default role is ``user``. Pass ``role=ROLE_ADMIN`` for admin tests.
    ``**overrides`` lets individual tests override any field (e.g. a
    different UUID for cross-user ownership scenarios).
    """
    now = datetime.now(timezone.utc)
    defaults = {
        "id": auth_user["id"],
        "email": auth_user["email"],
        "full_name": None,
        "avatar_url": None,
        "faculty": None,
        "school": None,
        "interests": None,
        "is_first_year": False,
        "role": role,
        "created_at": now,
        "updated_at": now,
    }
    defaults.update(overrides)
    return UserResponse.model_validate(defaults)


def _install_db_user_mock(monkeypatch, db_user: UserResponse) -> MagicMock:
    """Make ``user_service.get_user_by_auth_id`` return *db_user*.

    Returned as a ``MagicMock`` so tests can inspect call args if they
    want; most tests just need the lookup to succeed.
    """
    mock = MagicMock(return_value=db_user)
    monkeypatch.setattr(user_service, "get_user_by_auth_id", mock)
    return mock


@pytest.fixture
def client():
    return TestClient(app)


@pytest.fixture
def authenticated_client(monkeypatch):
    """Client authenticated as a regular (non-admin) user.

    Installs both the JWT dependency override AND a matching
    ``user_service.get_user_by_auth_id`` mock, so routes that reach
    for ``get_db_user`` / ``get_admin_user`` / ownership helpers resolve
    to a consistent ``UserResponse`` (``role=user``). Tests that need a
    different role or id can re-install their own mock with
    ``monkeypatch.setattr(...)`` — that will take precedence.
    """
    app.dependency_overrides[get_current_user] = lambda: FAKE_USER
    _install_db_user_mock(monkeypatch, make_db_user(FAKE_USER))
    client = TestClient(app)
    yield client
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def other_user_client(monkeypatch):
    """Client authenticated as a different (non-owner, non-admin) user."""
    app.dependency_overrides[get_current_user] = lambda: OTHER_USER
    _install_db_user_mock(monkeypatch, make_db_user(OTHER_USER))
    client = TestClient(app)
    yield client
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def admin_client(monkeypatch):
    """Client authenticated as an admin user."""
    app.dependency_overrides[get_current_user] = lambda: ADMIN_USER
    _install_db_user_mock(monkeypatch, make_db_user(ADMIN_USER, role=ROLE_ADMIN))
    client = TestClient(app)
    yield client
    app.dependency_overrides.pop(get_current_user, None)
