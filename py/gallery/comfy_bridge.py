from __future__ import annotations

import asyncio
import time
from typing import Any, Callable

from aiohttp import web

BRIDGE_EVENT_NAME = "universal_extractor:bridge_command"
BRIDGE_PROTOCOL_VERSION = 2
MAX_PENDING_REQUESTS = 32
DEFAULT_DISPATCH_TIMEOUT_SECONDS = 6.0


class ComfyBridgeRelay:
    """In-memory request/ack relay for ComfyUI Desktop <-> external browser bridge."""

    def __init__(self, ws_sender: Callable[[str, dict[str, Any]], Any] | None = None) -> None:
        self._ws_sender = ws_sender
        self._pending: dict[str, tuple[asyncio.Future[dict[str, Any]], float]] = {}

    def set_ws_sender(self, ws_sender: Callable[[str, dict[str, Any]], Any] | None) -> None:
        self._ws_sender = ws_sender

    def _prune_expired(self) -> None:
        now = time.monotonic()
        expired = [req_id for req_id, (fut, deadline) in self._pending.items() if fut.done() or deadline < now]
        for req_id in expired:
            self._pending.pop(req_id, None)

    async def dispatch(self, request_id: str, kind: str, payload: dict[str, Any], timeout: float = DEFAULT_DISPATCH_TIMEOUT_SECONDS) -> dict[str, Any]:
        if self._ws_sender is None:
            return {"delivered": False, "ok": False, "error": "ComfyUI WebSocket bridge unavailable."}

        self._prune_expired()
        if len(self._pending) >= MAX_PENDING_REQUESTS:
            return {"delivered": False, "ok": False, "error": "Too many pending bridge requests."}

        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[request_id] = (future, time.monotonic() + timeout + 2.0)

        try:
            self._ws_sender(
                BRIDGE_EVENT_NAME,
                {
                    "id": request_id,
                    "kind": kind,
                    "payload": payload,
                },
            )
            result = await asyncio.wait_for(future, timeout=timeout)
            return result
        except asyncio.TimeoutError:
            return {"delivered": False, "ok": False}
        except Exception as exc:
            return {"delivered": False, "ok": False, "error": str(exc)}
        finally:
            self._pending.pop(request_id, None)

    def acknowledge(self, request_id: str, result: dict[str, Any]) -> bool:
        entry = self._pending.get(request_id)
        if not entry:
            return False
        future, _deadline = entry
        if future.done():
            return False
        future.set_result(result)
        return True


def create_bridge_handlers(
    relay: ComfyBridgeRelay,
    *,
    ensure_same_origin: Callable[[web.Request], web.Response | None],
):
    async def api_bridge_dispatch(request: web.Request) -> web.Response:
        guard = ensure_same_origin(request)
        if guard is not None:
            return guard
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"delivered": False, "ok": False, "error": "Invalid JSON body."}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"delivered": False, "ok": False, "error": "Object payload required."}, status=400)

        request_id = str(body.get("id") or "").strip()
        kind = str(body.get("kind") or "").strip()
        payload = body.get("payload")
        if not request_id or len(request_id) > 200 or kind not in {"lora_stack", "workflow"} or not isinstance(payload, dict):
            return web.json_response({"delivered": False, "ok": False, "error": "Invalid bridge dispatch parameters."}, status=400)

        result = await relay.dispatch(request_id, kind, payload)
        return web.json_response(result)

    async def api_bridge_ack(request: web.Request) -> web.Response:
        guard = ensure_same_origin(request)
        if guard is not None:
            return guard
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "Invalid JSON body."}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"ok": False, "error": "Object payload required."}, status=400)

        request_id = str(body.get("id") or "").strip()
        if not request_id or len(request_id) > 200:
            return web.json_response({"ok": False, "error": "Invalid request id."}, status=400)

        normalized: dict[str, Any] = {
            "delivered": True,
            "ok": body.get("ok") is not False,
            "loraStackProtocol": body.get("loraStackProtocol"),
        }
        if isinstance(body.get("error"), str) and body["error"]:
            normalized["error"] = body["error"]
        if isinstance(body.get("summary"), dict):
            normalized["summary"] = body["summary"]

        matched = relay.acknowledge(request_id, normalized)
        return web.json_response({"ok": True, "matched": matched})

    return api_bridge_dispatch, api_bridge_ack
