"""Redis as the cache that every process shares. The app still works, only slower, without it."""

import logging
import pickle
from compression import zstd
from time import monotonic

from django.core.cache.backends.redis import RedisCache
from redis.exceptions import RedisError

log = logging.getLogger(__name__)
PAUSE_SECONDS = 10  # after a failure, so an outage does not slow every request

# Books the next free moment for a caller and answers with the wait until then, in milliseconds.
# One script, so two processes can never book the same moment.
_BOOK = """
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local turn = math.max(now, tonumber(redis.call('GET', KEYS[1]) or 0))
redis.call('SET', KEYS[1], turn + ARGV[1], 'PX', 120000)
return turn - now
"""


class Packed:
    """Routes hold thousands of points, which shrink to about a third."""

    def dumps(self, value) -> bytes:
        return zstd.compress(pickle.dumps(value, pickle.HIGHEST_PROTOCOL), 1)

    def loads(self, data: bytes):
        return pickle.loads(zstd.decompress(data))


class SharedCache(RedisCache):
    _resting_until = 0.0

    def _try(self, work, otherwise=None):
        if monotonic() < self._resting_until:
            return otherwise
        try:
            return work()
        except RedisError as error:
            SharedCache._resting_until = monotonic() + PAUSE_SECONDS
            log.warning("Redis did not answer, going on without it: %s", type(error).__name__)
            return otherwise

    def get(self, key, default=None, version=None):
        return self._try(lambda: super(SharedCache, self).get(key, default, version), default)

    def get_many(self, keys, version=None):
        return self._try(lambda: super(SharedCache, self).get_many(keys, version), {})

    def set(self, key, value, *args, **kwargs):
        self._try(lambda: super(SharedCache, self).set(key, value, *args, **kwargs))

    def set_many(self, data, *args, **kwargs):
        return self._try(lambda: super(SharedCache, self).set_many(data, *args, **kwargs), [])

    def book_turn(self, name: str, gap_seconds: float) -> float | None:
        """Seconds until this caller's turn, turns being `gap_seconds` apart. None without Redis."""
        client = self._cache.get_client(name, write=True)
        key = self.make_key(f"turn:{name}")
        wait = self._try(lambda: client.eval(_BOOK, 1, key, int(gap_seconds * 1000)))
        return None if wait is None else int(wait) / 1000
