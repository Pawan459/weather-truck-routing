import pytest

from tests import replay


@pytest.fixture
def recorded(monkeypatch):
    """Answer upstream calls from a recording, with the clock set to when it was made."""

    def use(name: str) -> replay.Recording:
        return replay.install(name, monkeypatch.setattr)

    return use


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    """No test may reach the network or see another test's cache."""
    from django.core.cache import cache

    from planner.services import http

    cache.clear()
    monkeypatch.setattr(http, "RETRY_PAUSES", (0, 0))
    monkeypatch.setattr(http, "_client", replay.offline_client())
    yield
    cache.clear()
