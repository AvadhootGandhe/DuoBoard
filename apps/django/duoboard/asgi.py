import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "duoboard.settings")

from channels.routing import ProtocolTypeRouter, URLRouter
from django.core.asgi import get_asgi_application

django_application = get_asgi_application()

from duoboard.routing import websocket_urlpatterns
from duoboard.middleware import OriginValidator

application = ProtocolTypeRouter({
    "http": django_application,
    "websocket": OriginValidator(URLRouter(websocket_urlpatterns)),
})
