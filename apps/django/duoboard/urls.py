from django.urls import path

from duoboard.observability import metrics_view
from duoboard.views import (
    create_room_view,
    healthz,
)


urlpatterns = [
    path("healthz", healthz, name="healthz"),
    path("metrics", metrics_view, name="metrics"),
    path("api/rooms", create_room_view, name="create-room"),
]
