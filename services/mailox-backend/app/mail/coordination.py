"""Renewable mailbox ownership, independent of provider calls and HTTP handlers."""

from __future__ import annotations

import threading
from collections.abc import Callable
from contextlib import AbstractContextManager


class SyncLeaseLost(RuntimeError):
    pass


class LeaseHeartbeat(AbstractContextManager):
    def __init__(self, renew: Callable[[], bool], interval: float):
        self._renew = renew
        self._interval = interval
        self._stop = threading.Event()
        self._lost = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            try:
                if self._renew():
                    continue
            except Exception:
                pass
            self._lost.set()
            return

    def check(self) -> None:
        if self._lost.is_set():
            raise SyncLeaseLost("Mailbox lease lost")

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *args):
        self._stop.set()
        self._thread.join(timeout=15)


class LeasedGmailClient:
    """Do not apply an upstream response after mailbox ownership has been lost."""

    def __init__(self, client, check: Callable[[], None]):
        self._client = client
        self._check = check

    def __getattr__(self, name):
        method = getattr(self._client, name)

        def guarded(*args, **kwargs):
            self._check()
            result = method(*args, **kwargs)
            self._check()
            return result

        return guarded
