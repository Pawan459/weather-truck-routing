import os

from django.conf import settings
from django.core.wsgi import get_wsgi_application

from config.edge import EdgeOnly
from config.ready import ReadyAnswers

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

application = ReadyAnswers(get_wsgi_application())
if settings.EDGE_KEY:
    application = EdgeOnly(application, settings.EDGE_KEY)
