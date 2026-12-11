import asyncio
import json
import logging
import threading
import time
import uuid

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from duoboard.protocol import (
    CURSOR_RATE_PER_SECOND,
    INCOMING_BYTES,
    JOIN_RATE_PER_MINUTE,
    UPDATE_RATE_PER_SECOND,
    BadPayload,
    EVENTS,
    validate_payload,
)
from duoboard.state import (
    disconnect,
    join_room,
    now_ms,
    process_event,
    release_disconnected,
)
from duoboard.observability import (
    ACTIVE_WEBSOCKETS,
    BOARD_OPERATIONS,
    OFFLINE_REPLAY_FAILURES,
    SYNC_LATENCY,
    SYNC_FAILURES,
    WS_DISCONNECTS,
    WS_FAILURES,
    WS_RECONNECTS,
    board_id_var,
    capture_exception,
    operation_id_var,
    request_id_var,
    trace_span,
)


logger = logging.getLogger(__name__)


class RateLimiter:
    def __init__(self):
        self.lock = threading.Lock()
        self.windows = {}

    def consume(self, key, maximum, duration):
        now = time.monotonic()
        with self.lock:
            if len(self.windows) > 10_000:
                self.windows = {
                    item: window for item, window in self.windows.items()
                    if now - window[0] < duration
                }
            started, count = self.windows.get(key, (now, 0))
            if now - started >= duration:
                self.windows[key] = (now, 1)
                return True
            if count >= maximum:
                return False
            self.windows[key] = (started, count + 1)
            return True


join_limiter = RateLimiter()


def _strict_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_value):
    raise ValueError("Invalid JSON number")


class RoomConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        self.room_id = self.scope["url_route"]["kwargs"]["room_id"]
        self.request_id = str(uuid.uuid4())
        request_id_var.set(self.request_id)
        board_id_var.set(self.room_id)
        self.participant_id = None
        self.joined = False
        self._metrics_connected = False
        self.join_timeout = asyncio.create_task(self._close_if_not_joined())
        with trace_span("websocket.connect", {"board.id": self.room_id}):
            await self.accept()
        ACTIVE_WEBSOCKETS.inc()
        self._metrics_connected = True

    async def _close_if_not_joined(self):
        await asyncio.sleep(10)
        if not self.joined:
            WS_FAILURES.inc()
            await self.close(code=4408)

    async def receive(self, text_data=None, bytes_data=None, **kwargs):
        if bytes_data is not None or text_data is None or len(text_data.encode("utf-8")) > INCOMING_BYTES:
            WS_FAILURES.inc()
            await self.close(code=4400 if bytes_data is not None else 4409)
            return
        try:
            frame = json.loads(
                text_data,
                object_pairs_hook=_strict_object,
                parse_constant=_reject_constant,
            )
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
            WS_FAILURES.inc()
            await self.close(code=4400)
            return
        request_id = frame.get("id") if isinstance(frame, dict) else None
        if not isinstance(request_id, str) or not request_id or len(request_id) > 128:
            WS_FAILURES.inc()
            await self.close(code=4400)
            return
        if not isinstance(frame, dict) or set(frame) != {"id", "event", "payload"}:
            await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})
            return
        event = frame["event"]
        payload = frame["payload"]
        if not isinstance(event, str) or not isinstance(payload, dict) or event not in EVENTS:
            await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})
            return

        if not self.joined:
            if event != "room:join":
                await self._ack(request_id, {"ok": False, "code": "NOT_JOINED"})
                await self.close(code=4401)
                return
            await self._join(request_id, payload)
            return
        if event == "room:join":
            await self._ack(request_id, {"ok": False, "code": "ROOM_FULL"})
            return
        if event == "room:leave":
            await self._leave(request_id, payload)
            return
        if event in {"drawing:begin", "drawing:update", "drawing:end", "drawing:cancel", "drawing:put",
                     "drawing:undo", "drawing:redo", "canvas:clear", "canvas:sync",
                     "cursor:move", "cursor:hide"}:
            await self._edit(request_id, event, payload)
            return
        await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})

    async def _join(self, request_id, payload):
        started = time.perf_counter()
        peer = self.scope.get("client", ["unknown"])[0]
        if not join_limiter.consume(peer, JOIN_RATE_PER_MINUTE, 60):
            await self._ack(request_id, {"ok": False, "code": "RATE_LIMITED"})
            return
        try:
            validate_payload("room:join", payload)
        except BadPayload:
            await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})
            return
        if payload["v"] != 1:
            await self._ack(request_id, {"ok": False, "code": "BAD_VERSION"})
            return
        if payload["roomId"] != self.room_id:
            await self._ack(request_id, {"ok": False, "code": "INVALID_ROOM"})
            return
        try:
            with trace_span("websocket.room.join", {"board.id": self.room_id}):
                result = await database_sync_to_async(join_room, thread_sensitive=True)(
                    self.room_id, payload.get("token"), self.channel_name
                )
        except Exception as error:
            capture_exception(error, {"request_id": self.request_id, "board_id": self.room_id})
            raise
        if isinstance(result, str):
            WS_FAILURES.inc()
            await self._ack(request_id, {"ok": False, "code": result})
            return
        if result["reconnected"]:
            WS_RECONNECTS.inc()

        self.joined = True
        self.participant_id = result["seat"]["participantId"]
        self.group_name = f"room_{self.room_id}"
        self.join_timeout.cancel()
        await self.channel_layer.group_add(self.group_name, self.channel_name)

        for op in result["committedOps"]:
            await self._broadcast("drawing:end", op, exclude=self.channel_name)
        if result["replacedChannel"]:
            await self.channel_layer.send(result["replacedChannel"], {"type": "session.replaced"})

        await self._ack(request_id, {
            "ok": True,
            "participantId": self.participant_id,
            "token": result["token"],
            "doc": self._doc_view(result["snapshot"]),
            "peerConnected": result["peerConnected"],
        })
        await self.send_json({"event": "canvas:sync", "payload": self._doc_view(result["snapshot"])})
        SYNC_LATENCY.observe(time.perf_counter() - started)
        await self._broadcast("room:peer", {"participantId": self.participant_id, "connected": True},
                              exclude=self.channel_name)

    @staticmethod
    def _doc_view(snapshot):
        doc = snapshot["doc"]
        return {"seq": doc["seq"], "ops": sorted(doc["ops"], key=lambda op: op["seq"]), "redo": doc["redo"]}

    async def _edit(self, request_id, event, payload):
        started = time.perf_counter()
        operation_id_var.set(payload.get("opId") if isinstance(payload.get("opId"), str) else None)
        try:
            validate_payload(event, payload)
        except BadPayload:
            BOARD_OPERATIONS.labels(event, "rejected").inc()
            if event == "drawing:put" and payload.get("offlineReplay") is True:
                OFFLINE_REPLAY_FAILURES.inc()
            await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})
            return
        if event == "cursor:move":
            allowed = self._rate_limit(CURSOR_RATE_PER_SECOND, "cursor")
        elif event in {"drawing:begin", "drawing:update", "drawing:end", "drawing:cancel",
                       "drawing:put", "drawing:undo", "drawing:redo", "canvas:clear"}:
            allowed = self._rate_limit(UPDATE_RATE_PER_SECOND, "update")
        else:
            allowed = True
        if not allowed:
            BOARD_OPERATIONS.labels(event, "rejected").inc()
            if event == "drawing:put" and payload.get("offlineReplay") is True:
                OFFLINE_REPLAY_FAILURES.inc()
            await self._ack(request_id, {"ok": False, "code": "RATE_LIMITED"})
            return
        try:
            with trace_span("websocket.board.operation", {"board.id": self.room_id, "operation.type": event}):
                ack, broadcasts = await database_sync_to_async(process_event, thread_sensitive=True)(
                    self.room_id, self.participant_id, self.channel_name, event, payload
                )
        except Exception as error:
            logger.exception("Room event processing failed")
            capture_exception(error, {"request_id": self.request_id, "board_id": self.room_id, "event": event})
            if event == "canvas:sync":
                SYNC_FAILURES.inc()
            await self._ack(request_id, {"ok": False, "code": "SERVER_ERROR"})
            await self.close(code=1011)
            return
        if not ack.get("ok"):
            BOARD_OPERATIONS.labels(event, "rejected").inc()
            if event == "drawing:put" and payload.get("offlineReplay") is True:
                OFFLINE_REPLAY_FAILURES.inc()
        if event == "canvas:sync":
            SYNC_LATENCY.observe(time.perf_counter() - started)
        logger.info("WebSocket event processed", extra={
            "request_id": self.request_id,
            "board_id": self.room_id,
            "operation_id": operation_id_var.get(),
            "event": "websocket.event",
            "operation": event,
            "status_code": "accepted" if ack.get("ok") else ack.get("code", "rejected"),
            "duration_ms": round((time.perf_counter() - started) * 1000, 3),
        })
        await self._ack(request_id, ack)
        if event == "canvas:sync" and ack.get("ok"):
            await self.send_json({"event": "canvas:sync", "payload": ack["doc"]})
        for broadcast_event, broadcast_payload in broadcasts:
            await self._broadcast(
                broadcast_event, broadcast_payload,
                exclude=self.channel_name if event in {"cursor:move", "cursor:hide"} else None,
            )

    def _rate_limit(self, maximum, category):
        if not hasattr(self, "_event_windows"):
            self._event_windows = {}
        now = time.monotonic()
        started, count = self._event_windows.get(category, (now, 0))
        if now - started >= 1:
            self._event_windows[category] = (now, 1)
            return True
        if count >= maximum:
            return False
        self._event_windows[category] = (started, count + 1)
        return True

    async def _leave(self, request_id, payload):
        try:
            validate_payload("room:leave", payload)
        except BadPayload:
            await self._ack(request_id, {"ok": False, "code": "BAD_PAYLOAD"})
            return
        disconnected_at = now_ms()
        committed = await database_sync_to_async(disconnect, thread_sensitive=True)(
            self.room_id, self.participant_id, self.channel_name, disconnected_at
        )
        await self.channel_layer.group_discard(self.group_name, self.channel_name)
        if committed is None:
            await self._ack(request_id, {"ok": True})
            return
        for op in committed:
            await self._broadcast("drawing:end", op)
        await self._broadcast("room:peer", {"participantId": self.participant_id, "connected": False})
        await self._schedule_seat_release(disconnected_at)
        self.joined = False
        self.participant_id = None
        await self._ack(request_id, {"ok": True})

    async def _schedule_seat_release(self, disconnected_at):
        room_id, participant_id = self.room_id, self.participant_id

        async def release():
            await asyncio.sleep(90)
            await database_sync_to_async(release_disconnected, thread_sensitive=True)(
                room_id, participant_id, disconnected_at
            )

        asyncio.create_task(release())

    async def _broadcast(self, event, payload, exclude=None):
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.broadcast", "frame": {"event": event, "payload": payload}, "exclude": exclude},
        )

    async def _ack(self, request_id, ack):
        await self.send_json({"id": request_id, "ack": ack})

    async def room_broadcast(self, message):
        if message.get("exclude") != self.channel_name:
            await self.send_json(message["frame"])

    async def session_replaced(self, _message):
        await self.send_json({"event": "session:replaced", "payload": {}})
        await self.close(code=4409)

    async def disconnect(self, close_code):
        WS_DISCONNECTS.labels(str(close_code)).inc()
        if getattr(self, "_metrics_connected", False):
            ACTIVE_WEBSOCKETS.dec()
            self._metrics_connected = False
        logger.info("WebSocket disconnected", extra={
            "request_id": getattr(self, "request_id", ""),
            "board_id": getattr(self, "room_id", ""),
            "event": "websocket.disconnect",
            "close_code": close_code,
        })
        request_id_var.set(None)
        board_id_var.set(None)
        operation_id_var.set(None)
        if hasattr(self, "join_timeout"):
            self.join_timeout.cancel()
        group_name = getattr(self, "group_name", None)
        committed = None
        participant_id = self.participant_id if self.joined else None
        disconnected_at = now_ms()
        try:
            if participant_id:
                committed = await database_sync_to_async(disconnect, thread_sensitive=True)(
                    self.room_id, participant_id, self.channel_name, disconnected_at
                )
        finally:
            if group_name:
                await self.channel_layer.group_discard(group_name, self.channel_name)
        if committed is None:
            return
        for op in committed:
            await self._broadcast("drawing:end", op)
        await self._broadcast("room:peer", {"participantId": participant_id, "connected": False})
        async def release():
            await asyncio.sleep(90)
            await database_sync_to_async(release_disconnected, thread_sensitive=True)(
                self.room_id, participant_id, disconnected_at
            )

        asyncio.create_task(release())
