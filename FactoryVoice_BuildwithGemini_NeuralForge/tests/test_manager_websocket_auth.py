"""WebSocket role selection must be checked against AIMS' verified JWT session."""

import importlib.util
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from FactoryVoice_BuildwithGemini_NeuralForge.backend.aims_adapter import AimsAdapter


@pytest.fixture()
def manager_websocket_app(monkeypatch):
    project = Path(__file__).resolve().parents[1]
    api_dir = project / "gemini-api"
    for key, value in {
        "CMMS_MODE": "aims",
        "AIMS_BASE_URL": "http://aims.test",
        "FACTORYVOICE_CONFIRMATION_SECRET": "test-confirmation-secret",
        "AIMS_PARENT_ORIGIN": "http://localhost:5173",
        "FACTORYVOICE_ORIGIN": "http://localhost:8000",
    }.items():
        monkeypatch.setenv(key, value)

    monkeypatch.syspath_prepend(str(api_dir))
    spec = importlib.util.spec_from_file_location(
        "factoryvoice_manager_websocket_test_main", api_dir / "main.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_viewer_jwt_cannot_open_manager_websocket_session(manager_websocket_app, monkeypatch):
    module = manager_websocket_app
    requests = []

    def aims_auth(request):
        requests.append(request)
        assert request.url.path == "/api/auth/me"
        assert request.headers["authorization"] == "Bearer viewer-jwt-for-test"
        return httpx.Response(200, json={"id": "viewer-1", "role": "VIEWER"})

    def adapter_for_mocked_aims(**kwargs):
        client = httpx.Client(
            base_url="http://aims.test",
            transport=httpx.MockTransport(aims_auth),
        )
        return AimsAdapter(client=client, **kwargs)

    monkeypatch.setattr(module, "CMMS_MODE", "aims")
    monkeypatch.setattr(module, "FACTORYVOICE_ORIGIN", "http://localhost:8000")
    monkeypatch.setattr(module, "AimsAdapter", adapter_for_mocked_aims)

    with TestClient(module.app) as client:
        with client.websocket_connect(
            "/ws", headers={"origin": "http://localhost:8000"}
        ) as websocket:
            websocket.send_json({
                "type": "auth",
                "token": "viewer-jwt-for-test",
                "language": "English",
                "flow": "manager",
            })
            message = websocket.receive_json()
            assert message == {
                "type": "error",
                "error": "AIMS authentication failed. Sign in again.",
            }
            with pytest.raises(WebSocketDisconnect) as disconnected:
                websocket.receive_json()
            assert disconnected.value.code == 1008

    # The client requested Manager mode, but the backend used the supplied JWT
    # against AIMS and rejected the verified Viewer role before tool/model setup.
    assert len(requests) == 1
    assert requests[0].url.path == "/api/auth/me"
