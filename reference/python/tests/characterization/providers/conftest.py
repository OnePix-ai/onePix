import socket

import pytest
import requests
import urllib3


@pytest.fixture(autouse=True)
def deny_provider_suite_network(monkeypatch):
    def deny_network(*args, **kwargs):
        raise AssertionError(
            "provider suite network leak: patch the provider boundary with an explicit fake"
        )

    monkeypatch.setattr(socket.socket, "connect", deny_network)
    monkeypatch.setattr(requests.sessions.Session, "request", deny_network)
    monkeypatch.setattr(urllib3.PoolManager, "request", deny_network)
    monkeypatch.setattr(urllib3.connectionpool.HTTPConnectionPool, "urlopen", deny_network)
