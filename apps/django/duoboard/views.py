import threading
import time
import logging

from django.conf import settings
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from duoboard.observability import traced_http
from duoboard.state import (
    create_room,
    health_check,
)


logger = logging.getLogger("duoboard.http")


class FixedWindowLimiter:
    def __init__(self):
        self.lock = threading.Lock()
        self.windows = {}

    def consume(self, key, maximum, duration):
        now = time.monotonic()
        with self.lock:
            if len(self.windows) > 10_000:
                self.windows = {item: window for item, window in self.windows.items() if now - window[0] < duration}
            started, count = self.windows.get(key, (now, 0))
            if now - started >= duration:
                self.windows[key] = (now, 1)
                return True
            if count >= maximum:
                return False
            self.windows[key] = (started, count + 1)
            return True


create_limiter = FixedWindowLimiter()


@require_GET
@traced_http
def healthz(request):
    health_check()
    return JsonResponse({"ok": True})


@require_POST
@traced_http
def create_room_view(request):
    peer = request.META.get("REMOTE_ADDR", "unknown")
    if not create_limiter.consume(peer, 10, 60):
        return JsonResponse({"ok": False, "code": "RATE_LIMITED"}, status=429)
    created = create_room()
    if created is None:
        return JsonResponse({"ok": False, "code": "LIMIT_REACHED"}, status=503)
    created["inviteUrl"] = f"{settings.APP_ORIGIN}/b/{created['roomId']}"
    return JsonResponse(created, status=201)
