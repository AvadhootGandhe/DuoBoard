from django.db import models


class RoomRecord(models.Model):
    room_id = models.CharField(max_length=22, primary_key=True)
    snapshot = models.JSONField()
    version = models.PositiveBigIntegerField(default=0)


class RoomTombstone(models.Model):
    room_hash = models.CharField(max_length=64, primary_key=True)
    expires_at = models.BigIntegerField(db_index=True)


class BoardOperation(models.Model):
    operation_id = models.UUIDField(primary_key=True, editable=False)
    room_id = models.CharField(max_length=22, db_index=True)
    sequence = models.PositiveBigIntegerField()
    participant_id = models.CharField(max_length=36)
    operation_type = models.CharField(max_length=24)
    payload = models.JSONField()
    created_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("room_id", "sequence"), name="unique_board_operation_sequence"),
        ]
        ordering = ("sequence",)


class BoardSnapshot(models.Model):
    room_id = models.CharField(max_length=22, db_index=True)
    sequence = models.PositiveBigIntegerField()
    document = models.JSONField()
    created_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("room_id", "sequence"), name="unique_board_snapshot_sequence"),
        ]
        ordering = ("sequence",)


class ExceptionEvent(models.Model):
    fingerprint = models.CharField(max_length=64, unique=True)
    exception_type = models.CharField(max_length=255)
    message = models.TextField()
    traceback = models.TextField()
    context = models.JSONField(default=dict)
    occurrences = models.PositiveIntegerField(default=1)
    first_seen_at = models.DateTimeField()
    last_seen_at = models.DateTimeField()
