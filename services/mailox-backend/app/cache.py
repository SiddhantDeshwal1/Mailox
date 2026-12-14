"""Thread-safe in-memory TTL + LRU caches (Redis-free) for Mailox API."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any

MAX_CACHED_ATTACHMENT_BYTES = 256 * 1024


class TtlLruCache:
    """Bounded thread-safe in-memory LRU cache with per-entry monotonic TTL."""

    def __init__(self, *, maxsize: int = 1024, default_ttl: float = 60.0) -> None:
        if maxsize < 1:
            raise ValueError("maxsize must be >= 1")
        if default_ttl <= 0:
            raise ValueError("default_ttl must be > 0")
        self._maxsize = int(maxsize)
        self._default_ttl = float(default_ttl)
        self._lock = threading.RLock()
        self._entries: OrderedDict[str, tuple[float, Any]] = OrderedDict()

    def get(self, key: str, default: Any = None) -> Any:
        """Return cached value for `key` if present and unexpired, else `default`."""
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return default
            expires_at, value = entry
            if now >= expires_at:
                self._entries.pop(key, None)
                return default
            self._entries.move_to_end(key)
            return value

    def set(self, key: str, value: Any, ttl_seconds: float | None = None) -> None:
        """Store `value` under `key` with optional TTL override, evicting LRU if full."""
        ttl = self._default_ttl if ttl_seconds is None else float(ttl_seconds)
        if ttl <= 0:
            self.delete(key)
            return
        now = time.monotonic()
        with self._lock:
            if key in self._entries:
                self._entries.pop(key, None)
            if len(self._entries) >= self._maxsize:
                expired_keys = [k for k, (exp, _) in self._entries.items() if now >= exp]
                for expired_key in expired_keys:
                    self._entries.pop(expired_key, None)
            while len(self._entries) >= self._maxsize:
                self._entries.popitem(last=False)
            self._entries[key] = (now + ttl, value)

    def delete(self, key: str) -> bool:
        """Remove `key` from cache; return True if it was present."""
        with self._lock:
            return self._entries.pop(key, None) is not None

    def delete_prefix(self, prefix: str) -> int:
        """Remove all entries whose key starts with `prefix`; return removed count."""
        with self._lock:
            keys = [k for k in self._entries if k.startswith(prefix)]
            for key in keys:
                self._entries.pop(key, None)
            return len(keys)

    def clear(self) -> None:
        """Remove all cached entries."""
        with self._lock:
            self._entries.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)


user_workspace_cache = TtlLruCache(maxsize=1024, default_ttl=45.0)
preferences_cache = TtlLruCache(maxsize=1024, default_ttl=60.0)
labels_cache = TtlLruCache(maxsize=1024, default_ttl=20.0)
attachment_blob_cache = TtlLruCache(maxsize=128, default_ttl=300.0)
