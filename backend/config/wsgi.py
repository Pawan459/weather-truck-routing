import os

from django.core.wsgi import get_wsgi_application

from config.ready import ReadyAnswers

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

application = ReadyAnswers(get_wsgi_application())
