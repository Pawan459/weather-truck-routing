import pytest

from tests import replay


@pytest.fixture
def recording(monkeypatch):
    """Answer upstream calls from the recording, with the clock set to when it was made."""
    return replay.install("cheyenne-laramie", monkeypatch.setattr)


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    """No test may reach the network or see another test's cache."""
    from django.core.cache import caches

    from planner.services import http

    for name in caches:
        caches[name].clear()
    monkeypatch.setattr(http, "RETRY_PAUSES", (0, 0))
    monkeypatch.setattr(http, "_client", replay.offline_client())
    yield
