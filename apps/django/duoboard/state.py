import hashlib
import hmac
import copy
import logging
import secrets
import threading
import time
import uuid
from datetime import datetime, timezone

from django.conf import settings
from django.db import transaction
from django.db.models import F
from django.db.models.fields.json import KeyTransform

from duoboard.cache import invalidate_room_cache, load_room_snapshot, store_room_snapshot
from duoboard.models import BoardOperation, BoardSnapshot, RoomRecord, RoomTombstone
from duoboard.observability import (
    BOARD_OPERATIONS,
    SNAPSHOT_FAILURES,
    board_id_var,
    instrument_database_queries,
    operation_id_var,
)
from duoboard.protocol import (
    DISCONNECT_SEAT_HOLD_MS,
    IDLE_ROOM_EXPIRY_MS,
    LIVE_ROOMS_PER_SERVER,
    NEVER_JOINED_EXPIRY_MS,
    OPS_PER_ROOM,
    POINTS_PER_OP,
    ROOM_ID_RE,
    TOMBSTONE_EXPIRY_MS,
    TOTAL_POINTS_PER_ROOM,
    BadPayload,
    validate_payload,
    validate_snapshot,
)


_lock = threading.RLock()
_connections = {}
_disconnected_at = {}
logger = logging.getLogger("duoboard.state")


def now_ms():
    return int(time.time() * 1000)


def _new_id():
    return secrets.token_urlsafe(16)


def _new_token():
    return secrets.token_urlsafe(32)


def _new_snapshot(token_hash, at):
    return {
        "createdAt": at,
        "lastActivityAt": at,
        "everJoined": False,
        "seats": [{
            "participantId": str(uuid.uuid4()),
            "tokenHash": token_hash,
            "disconnectedAt": None,
            "everJoined": False,
        }, None],
        "doc": {"seq": 0, "ops": [], "redo": {}},
    }


def _room_hash(room_id):
    return hashlib.sha256(room_id.encode()).hexdigest()


def _save(room_id, snapshot):
    validate_snapshot(room_id, snapshot)
    board_id_var.set(room_id)
    updated = RoomRecord.objects.filter(room_id=room_id).update(
        snapshot=snapshot,
        version=F("version") + 1,
    )
    if updated:
        version = RoomRecord.objects.values_list("version", flat=True).get(room_id=room_id)
    else:
        RoomRecord.objects.create(room_id=room_id, snapshot=snapshot, version=1)
        version = 1
    transaction.on_commit(lambda: invalidate_room_cache(room_id))
    return version


def _seat_expired(seat, at):
    return (
        seat is not None
        and seat["disconnectedAt"] is not None
        and at - seat["disconnectedAt"] >= DISCONNECT_SEAT_HOLD_MS
    )


def _restore_disconnect_times(room_id, snapshot):
    changed = False
    for index, seat in enumerate(snapshot["seats"]):
        if seat is None:
            continue
        if "everJoined" not in seat:
            seat["everJoined"] = snapshot["everJoined"] if index == 0 else True
            changed = True
        if "disconnectedAt" not in seat:
            seat["disconnectedAt"] = None
            changed = True
        key = (room_id, seat["participantId"])
        connected = _connections.get(room_id, {}).get(seat["participantId"]) is not None
        if seat["everJoined"] and seat["disconnectedAt"] is None and not connected:
            seat["disconnectedAt"] = snapshot["lastActivityAt"]
            changed = True
        if seat["disconnectedAt"] is None:
            _disconnected_at.pop(key, None)
        else:
            _disconnected_at[key] = seat["disconnectedAt"]
    return changed


def _release_expired_seats(room_id, snapshot, at):
    changed = False
    for index, seat in enumerate(snapshot["seats"]):
        if _seat_expired(seat, at):
            _disconnected_at.pop((room_id, seat["participantId"]), None)
            snapshot["seats"][index] = None
            changed = True
    return changed


def _get_snapshot(room_id, at=None, sweep_seats=True):
    if not ROOM_ID_RE.fullmatch(room_id):
        return None, "INVALID_ROOM"
    try:
        metadata = (
            RoomRecord.objects
            .annotate(seats_data=KeyTransform("seats", "snapshot"))
            .values("version", "seats_data")
            .get(room_id=room_id)
        )
    except RoomRecord.DoesNotExist:
        if at is None:
            at = now_ms()
        tombstone = RoomTombstone.objects.filter(
            room_hash=_room_hash(room_id), expires_at__gt=at
        ).exists()
        return None, "EXPIRED_ROOM" if tombstone else "INVALID_ROOM"
    snapshot = load_room_snapshot(room_id, metadata["version"])
    if snapshot is not None:
        snapshot = {**snapshot, "seats": metadata["seats_data"]}
    else:
        record = RoomRecord.objects.get(room_id=room_id)
        snapshot = record.snapshot
        store_room_snapshot(room_id, metadata["version"], snapshot)
    try:
        snapshot = validate_snapshot(room_id, snapshot)
    except (TypeError, ValueError):
        SNAPSHOT_FAILURES.inc()
        logger.exception("Persisted board snapshot is invalid", extra={"board_id": room_id})
        raise
    restored = _restore_disconnect_times(room_id, snapshot)
    if _expired(room_id, snapshot, at or now_ms()):
        _expire(room_id, at or now_ms())
        return None, "EXPIRED_ROOM"
    if sweep_seats and _release_expired_seats(room_id, snapshot, at or now_ms()):
        restored = True
    if restored:
        _save(room_id, snapshot)
    return snapshot, None


def _expired(room_id, snapshot, at):
    connected = bool(_connections.get(room_id))
    return not connected and (
        at - snapshot["lastActivityAt"] >= IDLE_ROOM_EXPIRY_MS
        or (not snapshot["everJoined"] and at - snapshot["createdAt"] >= NEVER_JOINED_EXPIRY_MS)
    )


def _expire(room_id, at):
    RoomRecord.objects.filter(room_id=room_id).delete()
    transaction.on_commit(lambda: invalidate_room_cache(room_id))
    RoomTombstone.objects.update_or_create(
        room_hash=_room_hash(room_id),
        defaults={"expires_at": at + TOMBSTONE_EXPIRY_MS},
    )
    _connections.pop(room_id, None)
    for key in [key for key in _disconnected_at if key[0] == room_id]:
        _disconnected_at.pop(key, None)


def _cleanup(at):
    for record in list(RoomRecord.objects.all().iterator()):
        snapshot = validate_snapshot(record.room_id, record.snapshot)
        changed = _restore_disconnect_times(record.room_id, snapshot)
        if _expired(record.room_id, snapshot, at):
            _expire(record.room_id, at)
        elif _release_expired_seats(record.room_id, snapshot, at):
            changed = True
        if changed and RoomRecord.objects.filter(room_id=record.room_id).exists():
            _save(record.room_id, snapshot)
    RoomTombstone.objects.filter(expires_at__lte=at).delete()


@instrument_database_queries("database.room.create")
def create_room(at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        _cleanup(at)
        if RoomRecord.objects.count() >= LIVE_ROOMS_PER_SERVER:
            return None
        room_id = _new_id()
        token = _new_token()
        snapshot = _new_snapshot(hashlib.sha256(token.encode()).hexdigest(), at)
        _save(room_id, snapshot)
        _snapshot_document(room_id, 0, snapshot["doc"], at)
        return {"roomId": room_id, "token": token}


def _doc_view(snapshot):
    doc = snapshot["doc"]
    return {"seq": doc["seq"], "ops": sorted(doc["ops"], key=lambda op: op["seq"]), "redo": doc["redo"]}


def _snapshot_document(room_id, sequence, document, at):
    record = RoomRecord.objects.get(room_id=room_id)
    candidate = {**record.snapshot, "doc": document}
    try:
        validate_snapshot(room_id, candidate)
    except ValueError:
        SNAPSHOT_FAILURES.inc()
        raise
    BoardSnapshot.objects.get_or_create(
        room_id=room_id,
        sequence=sequence,
        defaults={
            "document": document,
            "created_at": datetime.fromtimestamp(at / 1000, tz=timezone.utc),
        },
    )


def append_operation(room_id, participant_id, operation_type, payload, at=None, operation_id=None, document=None):
    at = now_ms() if at is None else at
    board_id_var.set(room_id)
    operation_id = uuid.UUID(str(operation_id)) if operation_id else uuid.uuid4()
    operation_id_var.set(str(operation_id))
    sequence = (BoardOperation.objects.filter(room_id=room_id).order_by("-sequence")
                .values_list("sequence", flat=True).first() or 0) + 1
    BoardOperation.objects.create(
        operation_id=operation_id,
        room_id=room_id,
        sequence=sequence,
        participant_id=participant_id,
        operation_type=operation_type,
        payload=payload,
        created_at=datetime.fromtimestamp(at / 1000, tz=timezone.utc),
    )
    BOARD_OPERATIONS.labels(operation_type, "accepted").inc()
    if sequence % settings.BOARD_SNAPSHOT_INTERVAL == 0 and document is not None:
        _snapshot_document(room_id, sequence, document, at)
    return sequence


def _point_count(snapshot):
    return sum(len(op["points"]) // 2 for op in snapshot["doc"]["ops"] if op["kind"] == "draw")


def _op(snapshot, op_id):
    return next((op for op in snapshot["doc"]["ops"] if op["id"] == op_id), None)


def _is_visible(snapshot, op):
    if op["status"] == "undone":
        return False
    if op["endSeq"] is None:
        return op["status"] == "active"
    return not any(
        candidate["kind"] == "clear"
        and candidate["status"] == "committed"
        and candidate["seq"] > op["endSeq"]
        for candidate in snapshot["doc"]["ops"]
    )


def _visible_ops(snapshot):
    return sorted(
        (op for op in snapshot["doc"]["ops"] if _is_visible(snapshot, op)),
        key=lambda op: op["seq"],
    )


def _upsert(snapshot, op):
    doc = snapshot["doc"]
    current = _op(snapshot, op["id"])
    if current and (
        current["status"] == "undone"
        or current["participantId"] != op["participantId"]
        or current["kind"] != op["kind"]
    ):
        return
    if current:
        if current["kind"] == "draw":
            op = {
                **op,
                "seq": max(current["seq"], op["seq"]),
                "endSeq": max(current["endSeq"] or 0, op["endSeq"] or 0) or None,
                "createdAt": current["createdAt"] or op["createdAt"],
                "points": op["points"] if len(op["points"]) >= len(current["points"]) else current["points"],
                "status": "committed" if current["status"] == "committed" and op["status"] == "active" else op["status"],
            }
        else:
            op = {
                **op,
                "seq": max(current["seq"], op["seq"]),
                "endSeq": max(current["endSeq"] or 0, op["endSeq"] or 0) or None,
                "createdAt": current["createdAt"] or op["createdAt"],
                "status": "committed" if current["status"] == "committed" and op["status"] == "active" else op["status"],
            }
        doc["ops"][doc["ops"].index(current)] = op
    else:
        doc["ops"].append(op)
        doc["redo"].pop(op["participantId"], None)
    doc["seq"] = max(doc["seq"], op["seq"], op["endSeq"] or 0)


def _commit_active(room_id, snapshot, participant_id, at):
    committed = []
    for current in list(snapshot["doc"]["ops"]):
        if current["kind"] == "draw" and current["participantId"] == participant_id and current["status"] == "active":
            op = {**current, "endSeq": snapshot["doc"]["seq"] + 1, "status": "committed"}
            _upsert(snapshot, op)
            committed.append(op)
            append_operation(room_id, participant_id, "draw", op, at, operation_id=op["id"], document=snapshot["doc"])
    return committed


@instrument_database_queries("database.room.join")
def join_room(room_id, token, channel_name, at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        snapshot, error = _get_snapshot(room_id, at, sweep_seats=False)
        if error:
            return error
        seats = snapshot["seats"]
        seat = None
        new_token = None
        replaced_channel = None
        committed = []
        if token is not None:
            token_hash = hashlib.sha256(token.encode()).digest()
            for candidate in seats:
                if candidate is not None and hmac.compare_digest(bytes.fromhex(candidate["tokenHash"]), token_hash):
                    seat = candidate
                    break
            if seat is None:
                return "INVALID_ROOM"
        else:
            if _release_expired_seats(room_id, snapshot, at):
                _save(room_id, snapshot)
            index = next((i for i, candidate in enumerate(seats) if candidate is None), None)
            if index is None:
                return "ROOM_FULL"
            new_token = _new_token()
            seat = {
                "participantId": str(uuid.uuid4()),
                "tokenHash": hashlib.sha256(new_token.encode()).hexdigest(),
                "disconnectedAt": None,
                "everJoined": True,
            }
            seats[index] = seat

        participant_id = seat["participantId"]
        previous = _connections.get(room_id, {}).get(participant_id)
        reconnected = token is not None and (previous is not None or seat["disconnectedAt"] is not None)
        if previous is not None:
            if token is None:
                return "ROOM_FULL"
            replaced_channel = previous
            committed = _commit_active(room_id, snapshot, participant_id, at)
        disconnected_at = seat["disconnectedAt"]
        if disconnected_at is not None and at - disconnected_at >= DISCONNECT_SEAT_HOLD_MS:
            index = seats.index(seat)
            seats[index] = None
            _disconnected_at.pop((room_id, participant_id), None)
            _save(room_id, snapshot)
            return "ROOM_FULL"

        seat["disconnectedAt"] = None
        seat["everJoined"] = True
        _connections.setdefault(room_id, {})[participant_id] = channel_name
        _disconnected_at.pop((room_id, participant_id), None)
        snapshot["everJoined"] = True
        snapshot["lastActivityAt"] = at
        _save(room_id, snapshot)
        return {
            "snapshot": snapshot,
            "seat": seat,
            "token": new_token,
            "replacedChannel": replaced_channel,
            "committedOps": committed,
            "reconnected": reconnected,
            "peerConnected": any(
                other is not None and other is not seat
                and _connections.get(room_id, {}).get(other["participantId"]) is not None
                for other in seats
            ),
        }


@instrument_database_queries("database.room.disconnect")
def disconnect(room_id, participant_id, channel_name, at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        current = _connections.get(room_id, {}).get(participant_id)
        if current != channel_name:
            return None
        snapshot, error = _get_snapshot(room_id, at)
        _connections.get(room_id, {}).pop(participant_id, None)
        if error:
            return None
        _disconnected_at[(room_id, participant_id)] = at
        seat = next(
            seat for seat in snapshot["seats"]
            if seat and seat["participantId"] == participant_id
        )
        seat["disconnectedAt"] = at
        committed = _commit_active(room_id, snapshot, participant_id, at)
        snapshot["lastActivityAt"] = at
        _save(room_id, snapshot)
        return committed


@instrument_database_queries("database.room.release")
def release_disconnected(room_id, participant_id, disconnected_at, at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        key = (room_id, participant_id)
        if at - disconnected_at < DISCONNECT_SEAT_HOLD_MS:
            return
        snapshot, error = _get_snapshot(room_id, at, sweep_seats=False)
        _disconnected_at.pop(key, None)
        if error:
            return
        seat = next(
            (seat for seat in snapshot["seats"] if seat and seat["participantId"] == participant_id),
            None,
        )
        if seat is not None and seat["disconnectedAt"] == disconnected_at:
            snapshot["seats"][snapshot["seats"].index(seat)] = None
            _save(room_id, snapshot)


@instrument_database_queries("database.board.operation")
def process_event(room_id, participant_id, channel_name, event, payload, at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        if _connections.get(room_id, {}).get(participant_id) != channel_name:
            return {"ok": False, "code": "NOT_JOINED"}, []
        snapshot, error = _get_snapshot(room_id, at)
        if error:
            return {"ok": False, "code": error}, []
        validate_payload(event, payload)
        doc = snapshot["doc"]
        ops = snapshot["doc"]["ops"]

        ack = None
        broadcasts = []
        if event == "canvas:sync":
            snapshot["lastActivityAt"] = at
            _save(room_id, snapshot)
            return {"ok": True, "doc": _doc_view(snapshot)}, []
        if event == "drawing:begin":
            if _op(snapshot, payload["opId"]):
                return {"ok": False, "code": "BAD_PAYLOAD"}, []
            if len(ops) >= OPS_PER_ROOM or _point_count(snapshot) + 1 > TOTAL_POINTS_PER_ROOM:
                return {"ok": False, "code": "LIMIT_REACHED"}, []
            seq = doc["seq"] + 1
            op = {
                "id": payload["opId"], "participantId": participant_id, "kind": "draw",
                "tool": payload["tool"], "color": payload["color"], "width": payload["width"],
                "points": [payload["x"], payload["y"]], "seq": seq, "endSeq": None,
                "createdAt": at, "status": "active",
            }
            _upsert(snapshot, op)
            ack = {"ok": True, "seq": seq}
            broadcasts = [("drawing:begin", op)]
        elif event == "drawing:update":
            current = _op(snapshot, payload["opId"])
            if not current or current["kind"] != "draw" or current["participantId"] != participant_id or current["status"] != "active":
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            points = list(current["points"])
            if "points" in payload:
                start = payload["from"]
                old_count = len(points) // 2
                incoming_count = len(payload["points"]) // 2
                if start > old_count:
                    return {"ok": False, "code": "BAD_PAYLOAD"}, []
                overlap = min(old_count - start, incoming_count)
                if points[start * 2:start * 2 + overlap * 2] != payload["points"][:overlap * 2]:
                    return {"ok": False, "code": "BAD_PAYLOAD"}, []
                points.extend(payload["points"][overlap * 2:])
            elif current["tool"] in {"pencil", "eraser"}:
                if points[-2:] != payload["end"]:
                    points.extend(payload["end"])
            else:
                # Shapes keep exactly [start, end]; every update replaces the previous end point.
                points = points[:2] + list(payload["end"])
            if len(points) // 2 > POINTS_PER_OP:
                return {"ok": False, "code": "NEEDS_PUT"}, []
            added = len(points) // 2 - len(current["points"]) // 2
            if _point_count(snapshot) + added > TOTAL_POINTS_PER_ROOM:
                return {"ok": False, "code": "LIMIT_REACHED"}, []
            if points == current["points"]:
                return {"ok": True}, []
            op = {**current, "points": points}
            _upsert(snapshot, op)
            ack = {"ok": True}
            broadcasts = [("drawing:update", op)]
        elif event == "drawing:end":
            current = _op(snapshot, payload["opId"])
            if not current or current["kind"] != "draw" or current["participantId"] != participant_id or current["status"] != "active":
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            if payload["total"] != len(current["points"]) // 2:
                return {"ok": False, "code": "NEEDS_PUT"}, []
            end_seq = doc["seq"] + 1
            op = {**current, "endSeq": end_seq, "status": "committed"}
            _upsert(snapshot, op)
            ack = {"ok": True, "endSeq": end_seq}
            broadcasts = [("drawing:end", op)]
        elif event == "drawing:put":
            point_count = len(payload["points"]) // 2
            if point_count > POINTS_PER_OP:
                return {"ok": False, "code": "NEEDS_PUT"}, []
            current = _op(snapshot, payload["opId"])
            if current and (current["kind"] != "draw" or current["participantId"] != participant_id):
                return {"ok": False, "code": "BAD_PAYLOAD"}, []
            if current and current["status"] == "undone":
                return {"ok": True, "seq": current["seq"]}, []
            if not current and len(ops) >= OPS_PER_ROOM:
                return {"ok": False, "code": "LIMIT_REACHED"}, []
            points = current["points"] if current and len(current["points"]) > len(payload["points"]) else payload["points"]
            added = len(points) // 2 - (len(current["points"]) // 2 if current else 0)
            if added <= 0:
                return {"ok": True, "seq": current["seq"] if current else doc["seq"]}, []
            if _point_count(snapshot) + added > TOTAL_POINTS_PER_ROOM:
                return {"ok": False, "code": "LIMIT_REACHED"}, []
            seq = current["seq"] if current else doc["seq"] + 1
            op = {
                "id": payload["opId"], "participantId": participant_id, "kind": "draw",
                "tool": current["tool"] if current else payload["tool"],
                "color": current["color"] if current else payload["color"],
                "width": current["width"] if current else payload["width"],
                "points": list(points), "seq": seq,
                "endSeq": current["endSeq"] if current else doc["seq"] + 1,
                "createdAt": current["createdAt"] if current else at, "status": "committed",
            }
            _upsert(snapshot, op)
            ack = {"ok": True, "seq": seq}
            broadcasts = [("drawing:put", op)]
        elif event == "drawing:cancel":
            current = _op(snapshot, payload["opId"])
            if not current or current["participantId"] != participant_id or current["status"] != "active":
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            ops.remove(current)
            ack = {"ok": True}
            broadcasts = [("drawing:cancel", {"opId": payload["opId"]})]
        elif event == "drawing:undo":
            latest = [
                op for op in _visible_ops(snapshot)
                if op["participantId"] == participant_id and op["status"] == "committed"
            ]
            latest.sort(key=lambda op: op["endSeq"] if op["endSeq"] is not None else op["seq"], reverse=True)
            if not latest or latest[0]["id"] != payload["opId"]:
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            latest[0]["status"] = "undone"
            doc["redo"].setdefault(participant_id, []).append(latest[0]["id"])
            ack = {"ok": True}
            broadcasts = [("drawing:undo", {"opId": payload["opId"], "status": "undone"})]
        elif event == "drawing:redo":
            stack = doc["redo"].get(participant_id, [])
            if not stack or stack[-1] != payload["opId"]:
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            op_id = stack.pop()
            target = _op(snapshot, op_id)
            hidden = target and target["endSeq"] is not None and any(
                candidate["kind"] == "clear" and candidate["status"] == "committed"
                and candidate["seq"] > target["endSeq"] for candidate in ops
            )
            if not target or hidden:
                return {"ok": False, "code": "NOTHING_TO_DO"}, []
            target["status"] = "committed"
            ack = {"ok": True}
            broadcasts = [("drawing:redo", {"opId": payload["opId"], "status": "committed"})]
        elif event == "canvas:clear":
            if _op(snapshot, payload["opId"]):
                return {"ok": False, "code": "BAD_PAYLOAD"}, []
            if len(ops) >= OPS_PER_ROOM:
                return {"ok": False, "code": "LIMIT_REACHED"}, []
            seq = doc["seq"] + 1
            end_seq = seq + 1
            op = {
                "id": payload["opId"], "participantId": participant_id, "kind": "clear",
                "seq": seq, "endSeq": end_seq, "createdAt": at, "status": "committed",
            }
            _upsert(snapshot, op)
            ack = {"ok": True, "seq": seq, "endSeq": end_seq}
            broadcasts = [("canvas:clear", op)]
        elif event == "cursor:move":
            ack = {"ok": True}
            broadcasts = [("cursor:move", {"participantId": participant_id, **payload})]
        elif event == "cursor:hide":
            ack = {"ok": True}
            broadcasts = [("cursor:hide", {"participantId": participant_id})]
        else:
            return {"ok": False, "code": "BAD_PAYLOAD"}, []

        snapshot["lastActivityAt"] = at
        _save(room_id, snapshot)
        if event == "drawing:end":
            operation = _op(snapshot, payload["opId"])
            append_operation(
                room_id, participant_id, "draw", operation, at,
                operation_id=operation["id"], document=snapshot["doc"],
            )
        elif event == "drawing:put":
            operation = _op(snapshot, payload["opId"])
            append_operation(
                room_id, participant_id, "draw", operation, at,
                operation_id=operation["id"], document=snapshot["doc"],
            )
        elif event == "canvas:clear":
            operation = _op(snapshot, payload["opId"])
            append_operation(
                room_id, participant_id, "clear", operation, at,
                operation_id=operation["id"], document=snapshot["doc"],
            )
        elif event in {"drawing:undo", "drawing:redo"}:
            append_operation(
                room_id,
                participant_id,
                "undo" if event == "drawing:undo" else "redo",
                {"targetOperationId": payload["opId"]},
                at,
                document=snapshot["doc"],
            )
        return ack, broadcasts


@instrument_database_queries("database.room.authorize")
def verify_room_token(room_id, token):
    return participant_for_room_token(room_id, token) is not None


@instrument_database_queries("database.room.authorize")
def participant_for_room_token(room_id, token):
    with _lock:
        snapshot, error = _get_snapshot(room_id)
        if error or not isinstance(token, str):
            return None
        token_hash = hashlib.sha256(token.encode()).digest()
        return next((
            seat["participantId"] for seat in snapshot["seats"]
            if seat is not None and hmac.compare_digest(bytes.fromhex(seat["tokenHash"]), token_hash)
        ), None)


@instrument_database_queries("database.history.list")
def room_history(room_id):
    operations = list(
        BoardOperation.objects.filter(room_id=room_id)
        .values("sequence", "operation_type", "created_at")
    )
    versions = {
        item["sequence"]: {
            "sequence": item["sequence"],
            "operation_type": item["operation_type"],
            "created_at": item["created_at"],
        }
        for item in operations
    }
    for snapshot in BoardSnapshot.objects.filter(room_id=room_id).values("sequence", "created_at"):
        versions.setdefault(snapshot["sequence"], {
            "sequence": snapshot["sequence"],
            "operation_type": "snapshot",
            "created_at": snapshot["created_at"],
        })
    return sorted(versions.values(), key=lambda item: item["sequence"], reverse=True)


@instrument_database_queries("database.history.reconstruct")
def reconstruct_document(room_id, sequence):
    try:
        record = RoomRecord.objects.get(room_id=room_id)
    except RoomRecord.DoesNotExist as error:
        raise ValueError("Board no longer exists") from error
    selected = BoardSnapshot.objects.filter(room_id=room_id, sequence__lte=sequence).order_by("-sequence").first()
    if selected is None:
        raise ValueError("No valid snapshot exists before this version")
    document = copy.deepcopy(selected.document)
    try:
        validate_snapshot(room_id, {**record.snapshot, "doc": document})
    except (TypeError, ValueError) as error:
        SNAPSHOT_FAILURES.inc()
        logger.exception("Historical board snapshot failed validation", extra={"board_id": room_id})
        raise ValueError("Selected historical snapshot is invalid") from error

    try:
        for operation in BoardOperation.objects.filter(
            room_id=room_id, sequence__gt=selected.sequence, sequence__lte=sequence
        ).order_by("sequence"):
            payload = operation.payload
            operations = document["ops"]
            if operation.operation_type in {"draw", "clear"}:
                current_index = next((index for index, op in enumerate(operations) if op["id"] == payload["id"]), None)
                if current_index is None:
                    operations.append(copy.deepcopy(payload))
                else:
                    operations[current_index] = copy.deepcopy(payload)
            elif operation.operation_type == "undo":
                target = next((op for op in operations if op["id"] == payload["targetOperationId"]), None)
                if target is None:
                    raise ValueError("History refers to a missing undo operation")
                target["status"] = "undone"
                document["redo"].setdefault(operation.participant_id, []).append(target["id"])
            elif operation.operation_type == "redo":
                target = next((op for op in operations if op["id"] == payload["targetOperationId"]), None)
                if target is None:
                    raise ValueError("History refers to a missing redo operation")
                target["status"] = "committed"
                redo_stack = document["redo"].get(operation.participant_id, [])
                if target["id"] in redo_stack:
                    redo_stack.remove(target["id"])
            elif operation.operation_type == "restore":
                document = copy.deepcopy(payload["document"])
            else:
                raise ValueError("History contains an unsupported operation")
    except (KeyError, TypeError, IndexError) as error:
        SNAPSHOT_FAILURES.inc()
        logger.exception("Board history could not be replayed", extra={"board_id": room_id})
        raise ValueError("Board history is corrupted") from error

    try:
        validate_snapshot(room_id, {**record.snapshot, "doc": document})
    except (TypeError, ValueError) as error:
        SNAPSHOT_FAILURES.inc()
        logger.exception("Reconstructed board state failed validation", extra={"board_id": room_id})
        raise ValueError("Reconstructed board state is invalid") from error
    return document


@instrument_database_queries("database.history.restore")
def restore_room_version(room_id, participant_id, sequence, at=None):
    at = now_ms() if at is None else at
    with _lock, transaction.atomic():
        snapshot, error = _get_snapshot(room_id, at)
        if error:
            raise ValueError(error)
        latest_sequence = BoardOperation.objects.filter(room_id=room_id).order_by("-sequence").values_list(
            "sequence", flat=True
        ).first() or 0
        if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 0 or sequence > latest_sequence:
            raise ValueError("Requested version does not exist")
        document = reconstruct_document(room_id, sequence)
        document["seq"] = snapshot["doc"]["seq"] + 1
        restored = {**snapshot, "doc": document, "lastActivityAt": at}
        validate_snapshot(room_id, restored)
        _save(room_id, restored)
        restore_id = str(uuid.uuid4())
        new_sequence = append_operation(
            room_id,
            participant_id,
            "restore",
            {"targetSequence": sequence, "document": document},
            at,
            operation_id=restore_id,
            document=document,
        )
        return _doc_view(restored), new_sequence


def leave_room(room_id, participant_id, channel_name, at=None):
    return disconnect(room_id, participant_id, channel_name, at)


def connected_channel(room_id, participant_id):
    with _lock:
        return _connections.get(room_id, {}).get(participant_id)


@instrument_database_queries("database.health_check")
def health_check():
    from django.db import connection

    with connection.cursor() as cursor:
        cursor.execute("SELECT 1")
        cursor.fetchone()
