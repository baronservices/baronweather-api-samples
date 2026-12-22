"""Test configuration and fixtures.

Tests must not read a developer's real .env file. The load_dotenv(...,
override=False) call in baron.load_credentials() only declines to overwrite
environment variables that are ALREADY SET. Once clear_credentials deletes
them, load_dotenv repopulates them from the .env file on disk. This makes
tests non-hermetic: the result depends on whether the developer has created
that file. The fix is to neutralise load_dotenv for the entire test session,
so tests see only the environment they set explicitly via monkeypatch.
"""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import baron
import main


@pytest.fixture(scope="session", autouse=True)
def disable_load_dotenv_for_tests():
    """Patch baron.load_dotenv to a no-op for all tests in this session."""
    with patch("baron.load_dotenv"):
        yield


@pytest.fixture
def client(monkeypatch):
    """A TestClient with credentials present and the network unavailable."""
    monkeypatch.setenv("BARON_API_KEY", "demo_key")
    monkeypatch.setenv("BARON_API_SECRET", "demo_secret")
    baron.load_credentials()
    main.tile_cache._items.clear()
    # The server answers only its own address, so the default host,
    # "testserver", would get 403.
    with TestClient(main.app, base_url="http://localhost:8000") as test_client:
        yield test_client
