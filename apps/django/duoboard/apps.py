from django.apps import AppConfig


class DuoboardConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "duoboard"

    def ready(self):
        from duoboard.observability import initialize_telemetry

        initialize_telemetry()
