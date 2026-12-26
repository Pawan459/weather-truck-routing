import os

bind = f"0.0.0.0:{os.environ.get('PORT', '8000')}"
# One process, so every request shares the same cache of routes and weather. Requests spend
# their time waiting for other services, which threads handle well.
workers = 1
threads = 16
# A long trip can wait on several one-a-second routing calls.
timeout = 120
accesslog = "-"
# Nobody manages this server from outside, so it needs no control socket (nor its thread).
control_socket_disable = True
