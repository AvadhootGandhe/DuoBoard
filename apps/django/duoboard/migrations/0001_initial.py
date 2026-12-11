from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    dependencies = []
    operations = [
        migrations.CreateModel(
            name="RoomRecord",
            fields=[
                ("room_id", models.CharField(max_length=22, primary_key=True, serialize=False)),
                ("snapshot", models.JSONField()),
            ],
        ),
        migrations.CreateModel(
            name="RoomTombstone",
            fields=[
                ("room_hash", models.CharField(max_length=64, primary_key=True, serialize=False)),
                ("expires_at", models.BigIntegerField(db_index=True)),
            ],
        ),
    ]
