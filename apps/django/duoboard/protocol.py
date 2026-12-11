import math
import re
import uuid


PARTICIPANTS_PER_ROOM = 2
POINTS_PER_OP = 5_000
POINTS_PER_UPDATE = 64
OPS_PER_ROOM = 5_000
TOTAL_POINTS_PER_ROOM = 200_000
COORDINATE_RANGE = 100_000
INCOMING_BYTES = 256 * 1024
UPDATE_RATE_PER_SECOND = 60
CURSOR_RATE_PER_SECOND = 30
CREATE_RATE_PER_MINUTE = 10
JOIN_RATE_PER_MINUTE = 30
DISCONNECT_SEAT_HOLD_MS = 90_000
IDLE_ROOM_EXPIRY_MS = 24 * 60 * 60 * 1000
NEVER_JOINED_EXPIRY_MS = 60 * 60 * 1000
TOMBSTONE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000
LIVE_ROOMS_PER_SERVER = 5_000

EVENTS = {
    "room:join",
    "room:leave",
    "drawing:begin",
    "drawing:update",
    "drawing:end",
    "drawing:cancel",
    "drawing:put",
    "drawing:undo",
    "drawing:redo",
    "canvas:clear",
    "canvas:sync",
    "cursor:move",
    "cursor:hide",
}
TOOLS = {"pencil", "eraser", "line", "rect", "circle"}
ROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{22}$")
COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,64}$")


class BadPayload(ValueError):
    pass


def _object(value, required=(), optional=()):
    if not isinstance(value, dict) or set(value) - set(required) - set(optional) or set(required) - set(value):
        raise BadPayload


def _integer(value, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or value < low or value > high:
        raise BadPayload


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise BadPayload
    if not math.isfinite(value) or abs(value) > COORDINATE_RANGE:
        raise BadPayload


def _uuid(value):
    if not isinstance(value, str):
        raise BadPayload
    try:
        if str(uuid.UUID(value)) != value.lower():
            raise BadPayload
    except (ValueError, AttributeError):
        raise BadPayload from None


def _tool(value):
    if not isinstance(value, str) or value not in TOOLS:
        raise BadPayload


def _validate_op_id_payload(payload):
    _object(payload, ("opId",))
    _uuid(payload["opId"])


def validate_payload(event, payload):
    if event == "room:join":
        _object(payload, ("v", "roomId"), ("token",))
        _integer(payload["v"], 1, 65_535)
        if not isinstance(payload["roomId"], str) or not ROOM_ID_RE.fullmatch(payload["roomId"]):
            raise BadPayload
        token = payload.get("token")
        if token is not None and (not isinstance(token, str) or not TOKEN_RE.fullmatch(token)):
            raise BadPayload
    elif event in {"room:leave", "canvas:sync", "cursor:hide"}:
        _object(payload)
    elif event in {"drawing:cancel", "drawing:undo", "drawing:redo", "canvas:clear"}:
        _validate_op_id_payload(payload)
    elif event == "drawing:begin":
        _object(payload, ("opId", "tool", "color", "width", "x", "y"))
        _uuid(payload["opId"])
        _tool(payload["tool"])
        if not isinstance(payload["color"], str) or not COLOR_RE.fullmatch(payload["color"]):
            raise BadPayload
        _integer(payload["width"], 1, 64)
        _number(payload["x"])
        _number(payload["y"])
    elif event == "drawing:update":
        _object(payload, ("opId",), ("from", "points", "end"))
        _uuid(payload["opId"])
        if ("points" in payload) == ("end" in payload):
            raise BadPayload
        if "points" in payload:
            _integer(payload.get("from"), 0, POINTS_PER_OP - 1)
            points = payload["points"]
            if not isinstance(points, list) or not 1 <= len(points) <= POINTS_PER_UPDATE * 2 or len(points) % 2:
                raise BadPayload
            for point in points:
                _number(point)
        else:
            end = payload["end"]
            if not isinstance(end, list) or len(end) != 2:
                raise BadPayload
            for point in end:
                _number(point)
    elif event == "drawing:end":
        _object(payload, ("opId", "total"))
        _uuid(payload["opId"])
        _integer(payload["total"], 1, POINTS_PER_OP)
    elif event == "drawing:put":
        _object(payload, ("opId", "tool", "color", "width", "points"), ("offlineReplay",))
        _uuid(payload["opId"])
        if "offlineReplay" in payload and not isinstance(payload["offlineReplay"], bool):
            raise BadPayload
        _tool(payload["tool"])
        if not isinstance(payload["color"], str) or not COLOR_RE.fullmatch(payload["color"]):
            raise BadPayload
        _integer(payload["width"], 1, 64)
        points = payload["points"]
        if not isinstance(points, list) or not 2 <= len(points) <= POINTS_PER_OP * 2 or len(points) % 2:
            raise BadPayload
        if payload["tool"] not in {"pencil", "eraser"} and len(points) != 4:
            raise BadPayload
        for point in points:
            _number(point)
    elif event == "cursor:move":
        _object(payload, ("x", "y", "drawing"))
        _number(payload["x"])
        _number(payload["y"])
        if not isinstance(payload["drawing"], bool):
            raise BadPayload
    else:
        raise BadPayload


def validate_snapshot(room_id, snapshot):
    if not isinstance(room_id, str) or not ROOM_ID_RE.fullmatch(room_id):
        raise ValueError("Invalid persisted room id")
    _object(snapshot, ("createdAt", "lastActivityAt", "everJoined", "seats", "doc"))
    for key in ("createdAt", "lastActivityAt"):
        value = snapshot[key]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"Invalid persisted {key}")
    if not isinstance(snapshot["everJoined"], bool):
        raise ValueError("Invalid persisted everJoined")
    seats = snapshot["seats"]
    if not isinstance(seats, list) or len(seats) != PARTICIPANTS_PER_ROOM:
        raise ValueError("Invalid persisted seats")
    for seat in seats:
        if seat is None:
            continue
        _object(seat, ("participantId", "tokenHash"), ("disconnectedAt", "everJoined"))
        _uuid(seat["participantId"])
        if not isinstance(seat["tokenHash"], str) or not re.fullmatch(r"[a-f0-9]{64}", seat["tokenHash"]):
            raise ValueError("Invalid persisted token hash")
        if "everJoined" in seat and not isinstance(seat["everJoined"], bool):
            raise ValueError("Invalid persisted seat join marker")
        disconnected_at = seat.get("disconnectedAt")
        if disconnected_at is not None and (
            isinstance(disconnected_at, bool)
            or not isinstance(disconnected_at, (int, float))
            or not math.isfinite(disconnected_at)
        ):
            raise ValueError("Invalid persisted disconnect timestamp")
    doc = snapshot["doc"]
    _object(doc, ("seq", "ops", "redo"))
    try:
        _integer(doc["seq"], 0, 2**53 - 1)
    except BadPayload as error:
        raise ValueError("Invalid persisted sequence") from error
    if not isinstance(doc["ops"], list) or len(doc["ops"]) > OPS_PER_ROOM:
        raise ValueError("Invalid persisted operations")
    seen = set()
    for op in doc["ops"]:
        _validate_op(op)
        if op["id"] in seen:
            raise ValueError("Duplicate persisted operation id")
        seen.add(op["id"])
    if not isinstance(doc["redo"], dict):
        raise ValueError("Invalid persisted redo")
    for participant_id, ids in doc["redo"].items():
        _uuid(participant_id)
        if not isinstance(ids, list):
            raise ValueError("Invalid persisted redo stack")
        for op_id in ids:
            _uuid(op_id)
    return snapshot


def _validate_op(op):
    if not isinstance(op, dict):
        raise ValueError("Invalid persisted operation")
    common = {"id", "participantId", "seq", "endSeq", "createdAt", "status", "kind"}
    kind = op.get("kind")
    if not isinstance(kind, str) or kind not in {"draw", "clear"}:
        raise ValueError("Invalid persisted operation kind")
    expected = common | ({"tool", "color", "width", "points"} if kind == "draw" else set())
    if set(op) != expected:
        raise ValueError("Invalid persisted operation keys")
    try:
        _uuid(op["id"])
        _uuid(op["participantId"])
        _integer(op["seq"], 0, 2**53 - 1)
        if op["endSeq"] is not None:
            _integer(op["endSeq"], 0, 2**53 - 1)
    except BadPayload as error:
        raise ValueError("Invalid persisted operation metadata") from error
    if not isinstance(op["status"], str) or op["status"] not in {"active", "committed", "undone"}:
        raise ValueError("Invalid persisted operation status")
    if isinstance(op["createdAt"], bool) or not isinstance(op["createdAt"], (int, float)) or not math.isfinite(op["createdAt"]):
        raise ValueError("Invalid persisted operation timestamp")
    if kind == "draw":
        if not isinstance(op["tool"], str) or op["tool"] not in TOOLS:
            raise ValueError("Invalid persisted drawing tool")
        if not isinstance(op["color"], str) or not COLOR_RE.fullmatch(op["color"]):
            raise ValueError("Invalid persisted drawing properties")
        try:
            _integer(op["width"], 1, 64)
        except BadPayload as error:
            raise ValueError("Invalid persisted drawing width") from error
        points = op["points"]
        if not isinstance(points, list) or len(points) % 2 or len(points) > POINTS_PER_OP * 2:
            raise ValueError("Invalid persisted points")
        if op["tool"] not in {"pencil", "eraser"} and len(points) != 4 and not (
            op["status"] == "active" and len(points) == 2
        ):
            raise ValueError("Invalid persisted shape points")
        for point in points:
            if isinstance(point, bool) or not isinstance(point, (int, float)) or not math.isfinite(point):
                raise ValueError("Invalid persisted coordinate")
