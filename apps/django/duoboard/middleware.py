import uuid

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.utils.cache import patch_vary_headers

from duoboard.observability import WS_FAILURES, board_id_var, logger, request_id_var


class SecurityHeadersMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        origin = request.headers.get("Origin")
        if origin and origin.rstrip("/") != settings.APP_ORIGIN:
            response = JsonResponse({"ok": False, "code": "ORIGIN_FORBIDDEN"}, status=403)
        elif origin and request.method == "OPTIONS":
            response = HttpResponse(status=204)
        else:
            response = self.get_response(request)
        if origin and origin.rstrip("/") == settings.APP_ORIGIN:
            response["Access-Control-Allow-Origin"] = settings.APP_ORIGIN
            response["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
            patch_vary_headers(response, ("Origin",))
        response["X-Content-Type-Options"] = "nosniff"
        response["X-Frame-Options"] = "DENY"
        response["Referrer-Policy"] = "no-referrer"
        response["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; "
            "connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
        )
        return response


class OriginValidator:
    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        headers = dict(scope.get("headers", []))
        origin = headers.get(b"origin")
        if origin is not None:
            value = origin.decode("latin1").rstrip("/")
            if value != settings.APP_ORIGIN:
                WS_FAILURES.inc()
                board_id_var.set(scope.get("url_route", {}).get("kwargs", {}).get("room_id"))
                request_id = str(uuid.uuid4())
                request_id_var.set(request_id)
                logger.warning("WebSocket origin rejected", extra={
                    "request_id": request_id,
                    "board_id": board_id_var.get(),
                    "event": "websocket.origin_rejected",
                })
                await send({"type": "websocket.close", "code": 4403})
                board_id_var.set(None)
                request_id_var.set(None)
                return
        await self.application(scope, receive, send)
