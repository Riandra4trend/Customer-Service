"""Sliding-window rate limiting. In-memory by default; Redis-backed when REDIS_URL is set."""

from __future__ import annotations

import time
from collections import defaultdict, deque

from app.core.errors import AppError


class RateLimiter:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._redis = None

    def attach_redis(self, client) -> None:
        self._redis = client

    async def hit(self, key: str, limit: int, window_s: float = 60.0) -> bool:
        """Record a hit. Returns False when the caller is over the limit."""
        if self._redis is not None:
            bucket = f"rl:{key}:{int(time.time() // window_s)}"
            count = await self._redis.incr(bucket)
            if count == 1:
                await self._redis.expire(bucket, int(window_s) + 1)
            return count <= limit
        now = time.monotonic()
        q = self._hits[key]
        while q and now - q[0] > window_s:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        if len(self._hits) > 50_000:  # bound memory
            for k in list(self._hits)[:10_000]:
                if not self._hits[k]:
                    del self._hits[k]
        return True

    async def enforce(self, key: str, limit: int, window_s: float = 60.0) -> None:
        if not await self.hit(key, limit, window_s):
            raise AppError(429, "rate_limited", "Too many requests. Please slow down.")

    def reset(self) -> None:
        self._hits.clear()


rate_limiter = RateLimiter()
