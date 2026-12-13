import asyncio
import copy
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from channels.testing import WebsocketCommunicator
from django.conf import settings
from django.test import AsyncClient, TransactionTestCase
from django.test.utils import override_settings

from duoboard.asgi import application
from duoboard.cache import store_room_snapshot
from duoboard.consumers import RoomConsumer
from duoboard.models import BoardOperation, BoardSnapshot, ExceptionEvent, RoomRecord
from duoboard.observability import HTTP_REQUESTS, capture_exception
from duoboard.protocol import validate_snapshot
from duoboard.views import create_limiter
from duoboard.state import (
    _connections,
    _disconnected_at,
    _get_snapshot,
    create_room,
    disconnect,
    join_room,
    now_ms,
    process_event,
)


class BackendTests(TransactionTestCase):
    reset_sequences = True

    def setUp(self):
        _connections.clear()
        _disconnected_at.clear()
        create_limiter.windows.clear()

    def tearDown(self):
        _connections.clear()
        _disconnected_at.clear()

    async def _create_room(self):
        response = await AsyncClient().post("/api/rooms")
        self.assertEqual(response.status_code, 201)
        return response.json()

    async def _connect_and_join(self, room_id, token=None, version=1, payload_extra=None):
        communicator = WebsocketCommunicator(application, f"/ws/rooms/{room_id}/")
        connected, _ = await communicator.connect()
        self.assertTrue(connected)
        payload = {"v": version, "roomId": room_id}
        if token is not None:
            payload["token"] = token
        if payload_extra:
            payload.update(payload_extra)
        await communicator.send_json_to({"id": "join-1", "event": "room:join", "payload": payload})
        ack = await communicator.receive_json_from()
        return communicator, ack

    async def test_creation_health_and_browser_routes(self):
        client = AsyncClient()
        health = await client.get("/healthz")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json(), {"ok": True})

        created = await self._create_room()
        self.assertEqual(len(created["roomId"]), 22)
        self.assertEqual(len(created["token"]), 43)
        self.assertEqual(created["inviteUrl"], f"{settings.APP_ORIGIN}/b/{created['roomId']}")
        record = await RoomRecord.objects.aget(room_id=created["roomId"])
        self.assertNotIn(created["token"], str(record.snapshot))

        self.assertEqual((await client.get("/api/rooms")).status_code, 405)
        self.assertEqual((await client.get(f"/b/{created['roomId']}")).status_code, 404)

    @override_settings(APP_ORIGIN="https://board.example")
    async def test_cross_origin_preflight_is_limited_to_configured_app_origin(self):
        client = AsyncClient()
        allowed = await client.options(
            "/api/rooms",
            headers={
                "Origin": "https://board.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type",
            },
        )
        self.assertEqual(allowed.status_code, 204)
        self.assertEqual(allowed["Access-Control-Allow-Origin"], "https://board.example")
        self.assertEqual(allowed["Access-Control-Allow-Headers"], "Authorization, Content-Type")

        rejected = await client.options(
            "/api/rooms",
            headers={
                "Origin": "https://other.example",
                "Access-Control-Request-Method": "POST",
            },
        )
        self.assertEqual(rejected.status_code, 403)

    async def test_join_authentication_and_two_seat_limit(self):
        created = await self._create_room()
        host, host_ack = await self._connect_and_join(created["roomId"], created["token"])
        self.assertTrue(host_ack["ack"]["ok"])
        self.assertIsNone(host_ack["ack"]["token"])
        await host.receive_json_from()  # initial canvas:sync

        invalid, invalid_ack = await self._connect_and_join(created["roomId"], "x" * 43)
        self.assertEqual(invalid_ack["ack"], {"ok": False, "code": "INVALID_ROOM"})
        await invalid.disconnect()

        guest, guest_ack = await self._connect_and_join(created["roomId"])
        self.assertTrue(guest_ack["ack"]["ok"])
        self.assertEqual(len(guest_ack["ack"]["token"]), 43)
        await guest.receive_json_from()  # initial canvas:sync
        await host.receive_json_from()  # room:peer connected

        full, full_ack = await self._connect_and_join(created["roomId"])
        self.assertEqual(full_ack["ack"], {"ok": False, "code": "ROOM_FULL"})
        await full.disconnect()
        await guest.disconnect()
        await host.disconnect()

    async def test_invalid_payload_and_protocol_version_are_rejected(self):
        created = await self._create_room()
        bad_version, version_ack = await self._connect_and_join(created["roomId"], created["token"], version=2)
        self.assertEqual(version_ack["ack"], {"ok": False, "code": "BAD_VERSION"})
        await bad_version.disconnect()

        bad_payload, payload_ack = await self._connect_and_join(
            created["roomId"], created["token"], payload_extra={"unexpected": True}
        )
        self.assertEqual(payload_ack["ack"], {"ok": False, "code": "BAD_PAYLOAD"})
        await bad_payload.disconnect()

        joined, join_ack = await self._connect_and_join(created["roomId"], created["token"])
        self.assertTrue(join_ack["ack"]["ok"])
        await joined.receive_json_from()
        await joined.send_json_to({
            "id": "bad-edit",
            "event": "drawing:begin",
            "payload": {"opId": "not-a-uuid", "tool": "pencil", "color": "#000000", "width": 2, "x": 0, "y": 0},
        })
        self.assertEqual(
            await joined.receive_json_from(),
            {"id": "bad-edit", "ack": {"ok": False, "code": "BAD_PAYLOAD"}},
        )
        await joined.send_json_to({
            "id": "unhashable-tool",
            "event": "drawing:begin",
            "payload": {
                "opId": "2e0ebaae-5464-43c2-bff2-b58f2ddff48c",
                "tool": [],
                "color": "#000000",
                "width": 2,
                "x": 0,
                "y": 0,
            },
        })
        self.assertEqual(await joined.receive_json_from(), {
            "id": "unhashable-tool", "ack": {"ok": False, "code": "BAD_PAYLOAD"}
        })
        await joined.disconnect()

    async def test_collaboration_broadcast_and_document_restore(self):
        created = await self._create_room()
        host, host_ack = await self._connect_and_join(created["roomId"], created["token"])
        participant_id = host_ack["ack"]["participantId"]
        await host.receive_json_from()
        guest, guest_ack = await self._connect_and_join(created["roomId"])
        await guest.receive_json_from()
        await host.receive_json_from()

        op_id = "0b717447-ff71-447c-9a30-554943767857"
        await host.send_json_to({
            "id": "begin",
            "event": "drawing:begin",
            "payload": {"opId": op_id, "tool": "pencil", "color": "#112233", "width": 3, "x": 4, "y": 5},
        })
        self.assertEqual((await host.receive_json_from())["id"], "begin")
        self.assertEqual((await host.receive_json_from())["event"], "drawing:begin")
        begin_event = await guest.receive_json_from()
        self.assertEqual(begin_event["event"], "drawing:begin")
        self.assertEqual(begin_event["payload"]["participantId"], participant_id)

        await host.send_json_to({
            "id": "end",
            "event": "drawing:end",
            "payload": {"opId": op_id, "total": 1},
        })
        self.assertEqual((await host.receive_json_from())["id"], "end")
        self.assertEqual((await host.receive_json_from())["event"], "drawing:end")
        self.assertEqual((await guest.receive_json_from())["event"], "drawing:end")
        await host.disconnect()
        await guest.disconnect()

        _connections.clear()
        _disconnected_at.clear()
        restored = await asyncio.to_thread(join_room, created["roomId"], created["token"], "restart-channel")
        self.assertIsInstance(restored, dict)
        self.assertEqual(restored["snapshot"]["doc"]["ops"][0]["id"], op_id)
        stored = await RoomRecord.objects.aget(room_id=created["roomId"])
        self.assertNotIn(created["token"], str(stored.snapshot))

    async def test_non_join_first_request_is_rejected(self):
        created = await self._create_room()
        communicator = WebsocketCommunicator(application, f"/ws/rooms/{created['roomId']}/")
        connected, _ = await communicator.connect()
        self.assertTrue(connected)
        await communicator.send_json_to({"id": "first", "event": "canvas:sync", "payload": {}})
        self.assertEqual(await communicator.receive_json_from(), {
            "id": "first", "ack": {"ok": False, "code": "NOT_JOINED"}
        })
        await communicator.disconnect()

    async def test_token_rejoin_takes_over_and_commits_active_stroke(self):
        created = await self._create_room()
        old, old_ack = await self._connect_and_join(created["roomId"], created["token"])
        await old.receive_json_from()
        op_id = "bf5a142e-fcc0-42dd-9aa4-e585a91f32d0"
        await old.send_json_to({
            "id": "begin",
            "event": "drawing:begin",
            "payload": {"opId": op_id, "tool": "pencil", "color": "#aabbcc", "width": 2, "x": 1, "y": 2},
        })
        await old.receive_json_from()
        await old.receive_json_from()

        replacement, replacement_ack = await self._connect_and_join(created["roomId"], created["token"])
        self.assertTrue(replacement_ack["ack"]["ok"])
        self.assertEqual(replacement_ack["ack"]["doc"]["ops"][0]["status"], "committed")
        self.assertEqual((await replacement.receive_json_from())["event"], "canvas:sync")
        self.assertEqual((await old.receive_json_from())["event"], "drawing:end")
        self.assertEqual((await old.receive_json_from())["event"], "session:replaced")

        guest, guest_ack = await self._connect_and_join(created["roomId"])
        self.assertTrue(guest_ack["ack"]["peerConnected"])
        await guest.receive_json_from()
        await replacement.receive_json_from()
        await guest.disconnect()
        await replacement.disconnect()

    async def test_disconnect_seat_hold_survives_process_restart(self):
        created = await self._create_room()
        joined = await asyncio.to_thread(join_room, created["roomId"], created["token"], "first", 1_000)
        participant_id = joined["seat"]["participantId"]
        await asyncio.to_thread(disconnect, created["roomId"], participant_id, "first", 2_000)
        saved = await RoomRecord.objects.aget(room_id=created["roomId"])
        self.assertEqual(saved.snapshot["seats"][0]["disconnectedAt"], 2_000)

        _connections.clear()
        _disconnected_at.clear()
        rejoined = await asyncio.to_thread(
            join_room, created["roomId"], created["token"], "after-restart", 91_999
        )
        self.assertIsInstance(rejoined, dict)
        await asyncio.to_thread(
            disconnect, created["roomId"], participant_id, "after-restart", 92_000
        )
        _connections.clear()
        _disconnected_at.clear()

        expired_rejoin = await asyncio.to_thread(
            join_room, created["roomId"], created["token"], "too-late", 182_000
        )
        self.assertEqual(expired_rejoin, "ROOM_FULL")
        saved = await RoomRecord.objects.aget(room_id=created["roomId"])
        self.assertIsNone(saved.snapshot["seats"][0])

    async def test_shape_updates_replace_the_end_point_and_commit(self):
        created = await self._create_room()
        joined = await asyncio.to_thread(join_room, created["roomId"], created["token"], "shape-channel")
        participant_id = joined["seat"]["participantId"]
        op_id = "6a6843f8-893c-4c48-b730-e3a12f2c2d5a"

        def send(event, payload):
            return process_event(created["roomId"], participant_id, "shape-channel", event, payload)

        for tool in ("rect", "line", "circle"):
            op_id = f"6a6843f8-893c-4c48-b730-e3a12f2c2d{ord(tool[0]) % 100:02d}"
            ack, _ = await asyncio.to_thread(send, "drawing:begin", {
                "opId": op_id, "tool": tool, "color": "#20242c", "width": 4, "x": 10.5, "y": 10.25
            })
            self.assertTrue(ack["ok"], tool)
            # A drag sends many "end" updates; each one must replace the previous end point.
            for end in ([10.5, 10.25], [20.5, 30.25], [40.5, 50.25], [60.5, 70.25]):
                ack, _ = await asyncio.to_thread(send, "drawing:update", {"opId": op_id, "end": end})
                self.assertTrue(ack["ok"], tool)
            ack, broadcasts = await asyncio.to_thread(send, "drawing:end", {"opId": op_id, "total": 2})
            self.assertTrue(ack["ok"], (tool, ack))
            self.assertEqual(broadcasts[0][1]["points"], [10.5, 10.25, 60.5, 70.25])

    async def test_shape_click_without_drag_still_commits(self):
        created = await self._create_room()
        joined = await asyncio.to_thread(join_room, created["roomId"], created["token"], "click-channel")
        participant_id = joined["seat"]["participantId"]
        op_id = "6a6843f8-893c-4c48-b730-e3a12f2c2d5b"

        def send(event, payload):
            return process_event(created["roomId"], participant_id, "click-channel", event, payload)

        await asyncio.to_thread(send, "drawing:begin", {
            "opId": op_id, "tool": "rect", "color": "#20242c", "width": 4, "x": 5, "y": 6
        })
        await asyncio.to_thread(send, "drawing:update", {"opId": op_id, "end": [5, 6]})
        ack, _ = await asyncio.to_thread(send, "drawing:end", {"opId": op_id, "total": 2})
        self.assertTrue(ack["ok"], ack)

    async def test_unhashable_protocol_and_snapshot_fields_fail_validation(self):
        from duoboard.protocol import BadPayload, validate_payload

        with self.assertRaises(BadPayload):
            validate_payload("drawing:begin", {
                "opId": "495010ad-170f-4423-8a8e-254a9a0f91f6",
                "tool": {},
                "color": "#000000",
                "width": 1,
                "x": 0,
                "y": 0,
            })
        replay_payload = {
            "opId": "607ef3f6-aecc-4f34-9918-b85a0cc65b2d",
            "tool": "pencil",
            "color": "#000000",
            "width": 1,
            "points": [0, 0],
            "offlineReplay": True,
        }
        validate_payload("drawing:put", replay_payload)
        with self.assertRaises(BadPayload):
            validate_payload("drawing:put", {**replay_payload, "offlineReplay": "true"})

        created = await self._create_room()
        record = await RoomRecord.objects.aget(room_id=created["roomId"])
        snapshot = copy.deepcopy(record.snapshot)
        participant_id = snapshot["seats"][0]["participantId"]
        snapshot["doc"]["seq"] = 1
        snapshot["doc"]["ops"] = [{
            "id": "495010ad-170f-4423-8a8e-254a9a0f91f6",
            "participantId": participant_id,
            "kind": "draw",
            "tool": "pencil",
            "color": "#000000",
            "width": 1,
            "points": [0, 0],
            "seq": 1,
            "endSeq": 1,
            "createdAt": 1,
            "status": "committed",
        }]
        for field in ("kind", "status", "tool"):
            malformed = copy.deepcopy(snapshot)
            malformed["doc"]["ops"][0][field] = []
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_snapshot(created["roomId"], malformed)

    async def test_stale_active_seat_recovers_after_restart_but_unused_host_does_not(self):
        base = now_ms()
        joined_room = await asyncio.to_thread(create_room, base)
        host = await asyncio.to_thread(
            join_room, joined_room["roomId"], joined_room["token"], "before-restart", base
        )
        host_id = host["seat"]["participantId"]
        _connections.clear()
        _disconnected_at.clear()

        guest = await asyncio.to_thread(
            join_room,
            joined_room["roomId"],
            None,
            "after-restart",
            base + 90_000,
        )
        self.assertNotEqual(guest["seat"]["participantId"], host_id)
        saved = await RoomRecord.objects.aget(room_id=joined_room["roomId"])
        self.assertEqual(saved.snapshot["seats"][0]["participantId"], guest["seat"]["participantId"])
        self.assertTrue(saved.snapshot["seats"][0]["everJoined"])

        _connections.clear()
        _disconnected_at.clear()
        never_joined = await asyncio.to_thread(create_room, now_ms())
        unused = await RoomRecord.objects.aget(room_id=never_joined["roomId"])
        host_id = unused.snapshot["seats"][0]["participantId"]
        legacy = copy.deepcopy(unused.snapshot)
        legacy["seats"][0].pop("everJoined")
        legacy["seats"][0].pop("disconnectedAt")
        await RoomRecord.objects.filter(room_id=never_joined["roomId"]).aupdate(snapshot=legacy)

        later = legacy["createdAt"] + 90_000
        late_guest = await asyncio.to_thread(
            join_room, never_joined["roomId"], None, "guest", later
        )
        self.assertNotEqual(late_guest["seat"]["participantId"], host_id)
        saved = await RoomRecord.objects.aget(room_id=never_joined["roomId"])
        self.assertEqual(saved.snapshot["seats"][0]["participantId"], host_id)
        self.assertFalse(saved.snapshot["seats"][0]["everJoined"])
        self.assertIsNone(saved.snapshot["seats"][0]["disconnectedAt"])

    async def test_stale_consumer_always_discards_channel_group_membership(self):
        consumer = object.__new__(RoomConsumer)
        consumer.joined = True
        consumer.participant_id = "participant-id"
        consumer.room_id = "room-id"
        consumer.group_name = "room_group"
        consumer.channel_name = "replaced-channel"
        consumer.channel_layer = SimpleNamespace(group_discard=AsyncMock())
        with patch("duoboard.consumers.disconnect", return_value=None):
            await consumer.disconnect(4409)
        consumer.channel_layer.group_discard.assert_awaited_once_with(
            "room_group", "replaced-channel"
        )

    async def test_redis_failure_falls_back_to_sqlite(self):
        created = await self._create_room()
        with patch("duoboard.cache.cache.get", side_effect=ConnectionError("offline")), \
             patch("duoboard.cache.cache.set", side_effect=ConnectionError("offline")):
            snapshot, error = await asyncio.to_thread(_get_snapshot, created["roomId"])
        self.assertIsNone(error)
        self.assertEqual(snapshot["doc"]["seq"], 0)

    async def test_room_cache_excludes_participant_credentials(self):
        created = await self._create_room()
        record = await RoomRecord.objects.aget(room_id=created["roomId"])
        with patch("duoboard.cache.cache.set") as cache_set:
            store_room_snapshot(record.room_id, record.version, record.snapshot)
        cached_value = cache_set.call_args.args[1]
        self.assertNotIn("seats", cached_value["snapshot"])
        self.assertNotIn(created["token"], str(cached_value))

    async def test_local_exception_tracking_groups_repeated_failures(self):
        await asyncio.to_thread(capture_exception, ValueError("history reconstruction failed"))
        await asyncio.to_thread(capture_exception, ValueError("history reconstruction failed"))
        event = await ExceptionEvent.objects.aget(message="history reconstruction failed")
        self.assertEqual(event.occurrences, 2)

    async def test_prometheus_endpoint_exposes_application_and_process_metrics(self):
        HTTP_REQUESTS.labels("TEST", "200").inc()
        response = await AsyncClient().get("/metrics")
        self.assertEqual(response.status_code, 200)
        metrics = response.content.decode()
        self.assertIn("duoboard_http_requests_total", metrics)
        self.assertIn("duoboard_websocket_connections", metrics)
        self.assertIn("duoboard_process_cpu_seconds_total", metrics)
        self.assertIn("duoboard_process_resident_memory_bytes", metrics)
