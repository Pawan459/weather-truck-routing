"""Behind the edge Worker: refuse everybody else, and believe only the Worker about the visitor."""

from hmac import compare_digest


class EdgeOnly:
    def __init__(self, app, key: str):
        self.app, self.key = app, key.encode()

    def __call__(self, environ, start_response):
        if environ["PATH_INFO"] != "/api/health":  # the host asks this one itself
            if not compare_digest(environ.get("HTTP_X_EDGE_KEY", "").encode(), self.key):
                start_response("403 Forbidden", [("Content-Type", "text/plain")])
                return [b"Use the public address.\n"]
            environ["HTTP_X_FORWARDED_FOR"] = environ.get("HTTP_X_VISITOR", "")
        return self.app(environ, start_response)
