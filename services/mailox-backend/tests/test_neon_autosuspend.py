"""Unit tests for Neon autosuspend readiness: /livez, idle-to-zero pool, config, and worker."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from fastapi.testclient import TestClient  # noqa: E402
from psycopg.rows import dict_row  # noqa: E402

from app.auth import worker  # noqa: E402
from app.config import (  # noqa: E402
    ConfigValidationError,
    load_settings,
    validate_runtime_settings,
)
from app.db import create_pool  # noqa: E402
from app.main import create_app  # noqa: E402


class _RaisingPool:
    """Pool stub whose attributes raise immediately if touched."""

    def __getattr__(self, name: str) -> Any:
        raise AssertionError(f"db_pool.{name} must not be accessed")

    def __bool__(self) -> bool:
        raise AssertionError("db_pool truthiness must not be evaluated")


class _ForbiddenDbPoolStateProxy:
    """App state wrapper that fails if app.state.db_pool is read."""

    def __init__(self, wrapped: Any) -> None:
        object.__setattr__(self, "_wrapped", wrapped)

    def __getattr__(self, name: str) -> Any:
        if name == "db_pool":
            raise AssertionError("app.state.db_pool must not be accessed by /livez")
        return getattr(object.__getattribute__(self, "_wrapped"), name)

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(object.__getattribute__(self, "_wrapped"), name, value)


class _RecordingStopEvent:
    """Fake threading.Event that records wait durations and stops after a limit."""

    def __init__(self, max_waits: int) -> None:
        self.waits: list[float] = []
        self._max_waits = max_waits
        self._stopped = False

    def is_set(self) -> bool:
        return self._stopped

    def set(self) -> None:
        self._stopped = True

    def wait(self, timeout: float | None = None) -> bool:
        if timeout is not None:
            self.waits.append(timeout)
        if len(self.waits) >= self._max_waits:
            self._stopped = True
        return self._stopped


class LivezEndpointTests(unittest.TestCase):
    """Tests for GET /livez liveness probe isolation from DB state."""

    def test_livez_returns_ok_when_db_pool_is_none_without_checking_db(self) -> None:
        settings = load_settings({"APP_ENV": "development"})
        application = create_app(
            settings=settings,
            db_pool=None,
            init_db_pool=False,
            init_mongo=False,
        )

        with (
            patch("app.main.check_db_health", side_effect=AssertionError("must not check DB")),
            TestClient(application) as client,
        ):
            response = client.get("/livez")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_livez_does_not_touch_app_state_db_pool_even_if_access_raises(self) -> None:
        settings = load_settings({"APP_ENV": "development"})
        application = create_app(
            settings=settings,
            db_pool=_RaisingPool(),
            init_db_pool=False,
            init_mongo=False,
        )
        application.state = _ForbiddenDbPoolStateProxy(application.state)

        with (
            patch("app.main.check_db_health", side_effect=AssertionError("must not check DB")),
            TestClient(application) as client,
        ):
            response = client.get("/livez")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})


class CreatePoolTests(unittest.TestCase):
    """Tests for app.db.create_pool idle-to-zero defaults and parameter forwarding."""

    def test_create_pool_uses_idle_to_zero_defaults(self) -> None:
        mock_pool = MagicMock()
        with patch("app.db.ConnectionPool", return_value=mock_pool) as pool_cls:
            result = create_pool("postgresql://user:secret@localhost:5432/mailox")

        self.assertIs(result, mock_pool)
        pool_cls.assert_called_once_with(
            conninfo="postgresql://user:secret@localhost:5432/mailox",
            min_size=0,
            max_size=10,
            max_idle=60.0,
            kwargs={"row_factory": dict_row},
            open=True,
        )

    def test_create_pool_forwards_custom_sizing_and_max_idle(self) -> None:
        mock_pool = MagicMock()
        with patch("app.db.ConnectionPool", return_value=mock_pool) as pool_cls:
            result = create_pool(
                "postgresql://user:secret@localhost:5432/mailox",
                min_size=2,
                max_size=25,
                max_idle=120.5,
            )

        self.assertIs(result, mock_pool)
        pool_cls.assert_called_once_with(
            conninfo="postgresql://user:secret@localhost:5432/mailox",
            min_size=2,
            max_size=25,
            max_idle=120.5,
            kwargs={"row_factory": dict_row},
            open=True,
        )

    def test_create_pool_requires_database_url(self) -> None:
        with (
            patch("app.db.ConnectionPool") as pool_cls,
            self.assertRaises(RuntimeError),
        ):
            create_pool("")
        pool_cls.assert_not_called()


class NeonAutosuspendConfigTests(unittest.TestCase):
    """Tests for Neon autosuspend defaults and validation in app.config."""

    def test_load_settings_defaults_for_pool_and_worker_idle_backoff(self) -> None:
        settings = load_settings({})
        self.assertEqual(settings.db_pool_min_size, 0)
        self.assertEqual(settings.db_pool_max_size, 10)
        self.assertEqual(settings.db_pool_max_idle_seconds, 60.0)
        self.assertEqual(settings.outbox_worker_poll_seconds, 5)
        self.assertEqual(settings.outbox_worker_max_idle_poll_seconds, 360)

    def test_load_settings_parses_custom_pool_and_worker_idle_values(self) -> None:
        settings = load_settings(
            {
                "DB_POOL_MIN_SIZE": "1",
                "DB_POOL_MAX_SIZE": "12",
                "DB_POOL_MAX_IDLE_SECONDS": "45.5",
                "OUTBOX_WORKER_POLL_SECONDS": "10",
                "OUTBOX_WORKER_MAX_IDLE_SECONDS": "180",
            }
        )
        self.assertEqual(settings.db_pool_min_size, 1)
        self.assertEqual(settings.db_pool_max_size, 12)
        self.assertEqual(settings.db_pool_max_idle_seconds, 45.5)
        self.assertEqual(settings.outbox_worker_poll_seconds, 10)
        self.assertEqual(settings.outbox_worker_max_idle_poll_seconds, 180)
        validate_runtime_settings(settings)

    def test_load_settings_rejects_invalid_max_idle_seconds(self) -> None:
        for bad_value in ("0.5", "nan", "inf", "abc"):
            with self.subTest(bad_value=bad_value), self.assertRaises(ConfigValidationError):
                load_settings({"DB_POOL_MAX_IDLE_SECONDS": bad_value})

    def test_validate_runtime_settings_rejects_max_idle_less_than_poll_seconds(self) -> None:
        invalid_settings = load_settings(
            {
                "OUTBOX_WORKER_POLL_SECONDS": "30",
                "OUTBOX_WORKER_MAX_IDLE_SECONDS": "29",
            }
        )
        with self.assertRaises(ConfigValidationError) as ctx:
            validate_runtime_settings(invalid_settings)
        self.assertIn(
            "OUTBOX_WORKER_MAX_IDLE_SECONDS must be >= OUTBOX_WORKER_POLL_SECONDS",
            str(ctx.exception),
        )

        equal_settings = load_settings(
            {
                "OUTBOX_WORKER_POLL_SECONDS": "30",
                "OUTBOX_WORKER_MAX_IDLE_SECONDS": "30",
            }
        )
        validate_runtime_settings(equal_settings)


class OutboxWorkerBackoffAndMainTests(unittest.TestCase):
    """Tests for exponential idle/error backoff and pool lifecycle in app.auth.worker."""

    def test_run_worker_loop_backs_off_on_idle_resets_on_claimed_and_backs_off_on_error(
        self,
    ) -> None:
        settings = load_settings(
            {
                "OUTBOX_WORKER_POLL_SECONDS": "5",
                "OUTBOX_WORKER_MAX_IDLE_SECONDS": "30",
            }
        )
        outcomes: list[dict[str, int] | Exception] = [
            {"claimed": 0},  # wait 5, next=10
            {"claimed": 0},  # wait 10, next=20
            {"claimed": 0},  # wait 20, next=30 (capped)
            {"claimed": 0},  # wait 30, next=30
            {"claimed": 2},  # immediate reset -> wait 5, next=5
            RuntimeError("transient db error"),  # wait 5, next=10
            RuntimeError("still down"),  # wait 10, next=20
            RuntimeError("still down"),  # wait 20, next=30
            RuntimeError("still down"),  # wait 30, next=30
            {"claimed": 1},  # immediate reset -> wait 5, next=5
        ]

        def fake_process_once(*_args: Any, **_kwargs: Any) -> dict[str, int]:
            item = outcomes.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        stop_event = _RecordingStopEvent(max_waits=len(outcomes))
        pool = MagicMock()

        with patch("app.auth.worker.process_outbox_once", side_effect=fake_process_once) as mock_fn:
            worker.run_worker_loop(pool, None, settings, stop_event=stop_event)  # type: ignore[arg-type]

        self.assertEqual(mock_fn.call_count, 10)
        self.assertEqual(stop_event.waits, [5, 10, 20, 30, 5, 5, 10, 20, 30, 5])

    def test_run_worker_loop_respects_max_iterations(self) -> None:
        settings = load_settings(
            {
                "OUTBOX_WORKER_POLL_SECONDS": "4",
                "OUTBOX_WORKER_MAX_IDLE_SECONDS": "16",
            }
        )
        stop_event = _RecordingStopEvent(max_waits=10)
        with patch(
            "app.auth.worker.process_outbox_once",
            return_value={"claimed": 0},
        ) as mock_fn:
            worker.run_worker_loop(
                MagicMock(),
                None,
                settings,
                stop_event=stop_event,  # type: ignore[arg-type]
                max_iterations=3,
            )

        self.assertEqual(mock_fn.call_count, 3)
        self.assertEqual(stop_event.waits, [4, 8])

    def test_worker_main_opens_pool_with_min_size_zero_and_settings_max_idle(self) -> None:
        settings = load_settings(
            {
                "DATABASE_URL": "postgresql://user:secret@localhost:5432/mailox",
                "DB_POOL_MIN_SIZE": "3",
                "DB_POOL_MAX_SIZE": "1",
                "DB_POOL_MAX_IDLE_SECONDS": "45.0",
                "RESEND_ENABLED": "false",
            }
        )
        mock_pool = MagicMock()

        with (
            patch("app.auth.worker.load_settings", return_value=settings),
            patch("app.auth.worker.validate_runtime_settings") as mock_validate,
            patch("app.auth.worker.signal.signal"),
            patch("app.auth.worker.create_pool", return_value=mock_pool) as mock_create_pool,
            patch("app.auth.worker.run_worker_loop") as mock_run_loop,
            patch("app.auth.worker.close_pool") as mock_close_pool,
        ):
            worker.main()

        mock_validate.assert_called_once_with(settings)
        mock_create_pool.assert_called_once_with(
            settings.database_url,
            min_size=0,
            max_size=2,
            max_idle=45.0,
        )
        mock_run_loop.assert_called_once()
        run_args, run_kwargs = mock_run_loop.call_args
        self.assertIs(run_args[0], mock_pool)
        self.assertIsNone(run_args[1])
        self.assertIs(run_args[2], settings)
        self.assertIn("stop_event", run_kwargs)
        mock_close_pool.assert_called_once_with(mock_pool)

    def test_worker_main_closes_pool_and_resend_client_on_loop_error(self) -> None:
        settings = load_settings(
            {
                "DATABASE_URL": "postgresql://user:secret@localhost:5432/mailox",
                "DB_POOL_MAX_SIZE": "6",
                "DB_POOL_MAX_IDLE_SECONDS": "75.0",
                "RESEND_ENABLED": "true",
                "RESEND_API_KEY": "re_test_non_placeholder_key_value",
            }
        )
        mock_pool = MagicMock()
        mock_resend = MagicMock()

        with (
            patch("app.auth.worker.load_settings", return_value=settings),
            patch("app.auth.worker.validate_runtime_settings"),
            patch("app.auth.worker.signal.signal"),
            patch("app.auth.worker.create_pool", return_value=mock_pool) as mock_create_pool,
            patch("app.auth.worker.ResendClient", return_value=mock_resend),
            patch("app.auth.worker.run_worker_loop", side_effect=RuntimeError("boom")),
            patch("app.auth.worker.close_pool") as mock_close_pool,
            self.assertRaises(RuntimeError),
        ):
            worker.main()

        mock_create_pool.assert_called_once_with(
            settings.database_url,
            min_size=0,
            max_size=6,
            max_idle=75.0,
        )
        mock_resend.close.assert_called_once_with()
        mock_close_pool.assert_called_once_with(mock_pool)


if __name__ == "__main__":
    unittest.main()
