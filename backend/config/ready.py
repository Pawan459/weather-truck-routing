"""Finished answers, kept whole, so a trip that was asked before is answered in microseconds.

This sits in front of Django. The first answer to an address passes through and is kept, headers
and compressed body together. The same address is then answered from this process's memory, or
from the shared cache when another process worked it out. A view opts in with `keep_for`.
"""

import re
from collections import OrderedDict
from hashlib import sha256
from math import ceil
from time import perf_counter, time

from django.core.cache import cache

MAX_IN_MEMORY = 256  # answers; a long trip is about 25 kB
_LIFE = re.compile(r"s-maxage=(\d+)")


def keep_for(seconds: int) -> str:
    """Cache-Control for an answer that is the same for everybody and holds this long."""
    return f"public, max-age={min(seconds, 60)}, s-maxage={seconds}"


def _short(key: str) -> str:
    return "ready:" + sha256(key.encode()).hexdigest()


class ReadyAnswers:
    def __init__(self, app):
        self.app = app
        self.memory: OrderedDict[str, tuple] = OrderedDict()

    def __call__(self, environ, start_response):
        began = perf_counter()
        if environ["REQUEST_METHOD"] != "GET" or not environ["PATH_INFO"].startswith("/api/"):
            return self.app(environ, start_response)
        encoding = "gzip" if "gzip" in environ.get("HTTP_ACCEPT_ENCODING", "") else "plain"
        key = f"{encoding}:{environ['PATH_INFO']}?{environ.get('QUERY_STRING', '')}"
        found, source = self._find(key)
        if found is None:
            return self._work_out(key, environ, start_response)
        expires, headers, body = found
        start_response(
            "200 OK",
            [
                *headers,
                ("Cache-Control", keep_for(ceil(expires - time()))),
                ("Server-Timing", f"{source};dur={(perf_counter() - began) * 1000:.3f}"),
            ],
        )
        return [body]

    def _find(self, key: str) -> tuple[tuple | None, str]:
        if (found := self.memory.get(key)) and found[0] > time():
            return found, "memory"
        if (found := cache.get(_short(key))) and found[0] > time():
            self._remember(key, found)
            return found, "shared"
        return None, ""

    def _work_out(self, key, environ, start_response):
        began, seen = perf_counter(), {}

        def note(status, headers, exc_info=None):
            seen.update(status=status, headers=headers)
            extra = [("Server-Timing", f"worked-out;dur={(perf_counter() - began) * 1000:.1f}")]
            if "Cache-Control" not in dict(headers):
                extra.append(("Cache-Control", "no-store"))  # or a cache on the way decides
            return start_response(status, [*headers, *extra], exc_info)

        answer = self.app(environ, note)
        headers = dict(seen["headers"])
        life = _LIFE.search(headers.pop("Cache-Control", ""))
        if not life or not seen["status"].startswith("200"):
            return answer
        body = b"".join(answer)
        answer.close()
        seconds = int(life[1])
        found = time() + seconds, list(headers.items()), body
        self._remember(key, found)
        cache.set(_short(key), found, seconds)
        return [body]

    def _remember(self, key: str, found: tuple) -> None:
        self.memory[key] = found
        while len(self.memory) > MAX_IN_MEMORY:
            self.memory.popitem(last=False)
