"""Unit tests for MongoDB index bootstrap and `migrate-mongo` CLI behavior."""

from __future__ import annotations

import unittest
from typing import Any

import main as mailox_db
import mongo_indexes
from tests.test_migrations import FakeConnection


class FakeMongoCollection:
    """In-memory mock MongoDB collection tracking created indexes and validating specs."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.indexes: dict[str, dict[str, Any]] = {
            "_id_": {"keys": [("_id", 1)], "options": {}},
        }
        self.create_index_calls: list[tuple[list[tuple[str, int | str]], dict[str, Any]]] = []

    def create_index(self, keys: list[tuple[str, int | str]], **kwargs: Any) -> str:
        normalized_keys = [(str(field), direction) for field, direction in keys]
        if not normalized_keys:
            raise ValueError(f"Index keys cannot be empty for {self.name}")

        options = dict(kwargs)
        index_name = str(
            options.pop("name", None)
            or "_".join(f"{field}_{direction}" for field, direction in normalized_keys)
        )

        # MongoDB forbids `unique=True` on `_id`.
        if normalized_keys == [("_id", 1)] and options.get("unique"):
            raise ValueError("The field 'unique' is not valid for an _id index specification")

        # Validate weighted text index references only indexed fields.
        if "weights" in options:
            text_fields = {field for field, direction in normalized_keys if direction == "text"}
            unknown_weight_fields = set(options["weights"]) - text_fields
            if unknown_weight_fields:
                raise ValueError(f"Unknown text weight fields: {sorted(unknown_weight_fields)}")

        spec = {"keys": normalized_keys, "options": options}
        self.create_index_calls.append((normalized_keys, {"name": index_name, **options}))

        existing = self.indexes.get(index_name)
        if existing is not None and existing != spec:
            raise RuntimeError(
                f"IndexOptionsConflict for {self.name}.{index_name}: {existing} != {spec}"
            )

        self.indexes[index_name] = spec
        return index_name


class FakeMongoDatabase:
    """In-memory mock MongoDB database returning `FakeMongoCollection` instances."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.collections: dict[str, FakeMongoCollection] = {}

    def __getitem__(self, collection_name: str) -> FakeMongoCollection:
        if collection_name not in self.collections:
            self.collections[collection_name] = FakeMongoCollection(collection_name)
        return self.collections[collection_name]

    def list_collection_names(self) -> list[str]:
        return sorted(self.collections.keys())

    def create_collection(self, collection_name: str) -> FakeMongoCollection:
        if collection_name in self.collections:
            raise RuntimeError(f"Collection {collection_name} already exists")
        self.collections[collection_name] = FakeMongoCollection(collection_name)
        return self.collections[collection_name]


class FakeMongoClient:
    """In-memory mock PyMongo client tracking databases and close state."""

    def __init__(self) -> None:
        self.databases: dict[str, FakeMongoDatabase] = {}
        self.closed = False

    def __getitem__(self, db_name: str) -> FakeMongoDatabase:
        if db_name not in self.databases:
            self.databases[db_name] = FakeMongoDatabase(db_name)
        return self.databases[db_name]

    def close(self) -> None:
        self.closed = True


class MongoIndexesTests(unittest.TestCase):
    """Verify all mail MongoDB indexes, constraints, and idempotency."""

    def _find_index(
        self,
        collection: FakeMongoCollection,
        keys: list[tuple[str, int | str]],
    ) -> tuple[str, dict[str, Any]]:
        for name, spec in collection.indexes.items():
            if spec["keys"] == keys:
                return name, spec["options"]
        self.fail(f"Missing index {keys!r} on {collection.name}; found={collection.indexes}")

    def test_ensure_mongo_indexes_creates_all_expected_indexes(self) -> None:
        db = FakeMongoDatabase("mailox")
        ensured = mongo_indexes.ensure_mongo_indexes(db)

        expected_collections = {
            "mailbox_accounts",
            "mailbox_credentials",
            "mailbox_sync_state",
            "mail_sync_jobs",
            "mail_labels",
            "mail_threads",
            "mail_messages",
            "mail_attachment_blobs.files",
            "mail_incoming_attachments",
            "mail_attachments",
            "mail_drafts",
            "mail_draft_attachments",
            "mail_send_jobs",
            "mail_preferences",
            "mail_webhook_events",
            "mail_counters",
            "mail_event_stream",
        }
        self.assertEqual(set(ensured.keys()), expected_collections)
        self.assertEqual(set(db.list_collection_names()), expected_collections)

        # 1. mailbox_accounts
        accounts = db["mailbox_accounts"]
        _, opts = self._find_index(accounts, [("user_id", 1), ("email_lower", 1)])
        self.assertTrue(opts.get("unique"))
        _, opts = self._find_index(accounts, [("user_id", 1)])
        self.assertTrue(opts.get("unique"))
        self.assertEqual(opts.get("partialFilterExpression"), {"is_default_sender": True})
        self._find_index(accounts, [("provider", 1), ("email_lower", 1)])

        # 2. mailbox_credentials
        creds = db["mailbox_credentials"]
        self._find_index(creds, [("_id", 1)])
        self._find_index(creds, [("user_id", 1)])

        # 3. mailbox_sync_state
        sync_state = db["mailbox_sync_state"]
        self._find_index(sync_state, [("user_id", 1)])
        self._find_index(sync_state, [("watch_expiration", 1)])

        # 4. mail_sync_jobs
        sync_jobs = db["mail_sync_jobs"]
        _, opts = self._find_index(sync_jobs, [("mailbox_account_id", 1), ("job_type", 1)])
        self.assertTrue(opts.get("unique"))
        self.assertEqual(
            opts.get("partialFilterExpression"),
            {"status": {"$in": ["pending", "running"]}},
        )
        self._find_index(sync_jobs, [("status", 1), ("priority", -1), ("run_after", 1)])
        self._find_index(sync_jobs, [("user_id", 1), ("mailbox_account_id", 1)])
        self._find_index(sync_jobs, [("claim_owner", 1), ("lease_expires_at", 1)])

        # 5. mail_labels
        labels = db["mail_labels"]
        _, opts = self._find_index(labels, [("mailbox_account_id", 1), ("external_label_id", 1)])
        self.assertTrue(opts.get("unique"))
        self._find_index(labels, [("user_id", 1)])

        # 6. mail_threads
        threads = db["mail_threads"]
        _, opts = self._find_index(threads, [("mailbox_account_id", 1), ("external_thread_id", 1)])
        self.assertTrue(opts.get("unique"))
        self._find_index(threads, [("user_id", 1), ("last_message_at", -1), ("id", -1)])
        self._find_index(
            threads, [("user_id", 1), ("mailbox_account_id", 1), ("last_message_at", -1)]
        )
        self._find_index(threads, [("user_id", 1), ("folders", 1), ("last_message_at", -1)])
        self._find_index(threads, [("user_id", 1), ("ai_category", 1), ("last_message_at", -1)])
        self._find_index(threads, [("user_id", 1), ("snoozed_until", 1)])

        # 7. mail_messages
        messages = db["mail_messages"]
        _, opts = self._find_index(
            messages, [("mailbox_account_id", 1), ("external_message_id", 1)]
        )
        self.assertTrue(opts.get("unique"))
        self._find_index(messages, [("user_id", 1), ("thread_id", 1), ("internal_date", 1)])
        self._find_index(messages, [("user_id", 1), ("internet_message_id", 1)])
        text_name, text_opts = self._find_index(
            messages,
            [
                ("subject", "text"),
                ("snippet", "text"),
                ("body_text", "text"),
                ("from.name", "text"),
                ("from.email", "text"),
            ],
        )
        self.assertEqual(text_name, "text_search_idx")
        self.assertGreater(text_opts["weights"]["subject"], text_opts["weights"]["body_text"])

        # 8. mail_attachment_blobs.files
        blobs = db["mail_attachment_blobs.files"]
        self._find_index(blobs, [("metadata.user_id", 1), ("metadata.mailbox_account_id", 1)])
        self._find_index(blobs, [("metadata.expires_at", 1)])

        # 9. mail_drafts
        drafts = db["mail_drafts"]
        self._find_index(drafts, [("user_id", 1), ("is_discarded", 1), ("updated_at", -1)])
        self._find_index(drafts, [("mailbox_account_id", 1), ("external_draft_id", 1)])

        # 10. mail_draft_attachments
        draft_att = db["mail_draft_attachments"]
        self._find_index(draft_att, [("draft_id", 1), ("user_id", 1)])
        self._find_index(draft_att, [("user_id", 1), ("created_at", 1)])

        # 11. mail_send_jobs & preferences
        send_jobs = db["mail_send_jobs"]
        _, opts = self._find_index(send_jobs, [("user_id", 1), ("idempotency_key", 1)])
        self.assertTrue(opts.get("unique"))
        self._find_index(send_jobs, [("status", 1), ("send_at", 1)])
        self._find_index(send_jobs, [("user_id", 1), ("status", 1), ("scheduled_for", 1)])
        self._find_index(send_jobs, [("status", 1), ("undo_expires_at", 1)])

        prefs = db["mail_preferences"]
        _, opts = self._find_index(prefs, [("user_id", 1)])
        self.assertTrue(opts.get("unique"))

        # 13. mail_event_stream
        events = db["mail_event_stream"]
        _, opts = self._find_index(events, [("seq_id", 1)])
        self.assertTrue(opts.get("unique"))
        self._find_index(events, [("user_id", 1), ("seq_id", 1)])
        _, opts = self._find_index(events, [("created_at", 1)])
        self.assertEqual(opts.get("expireAfterSeconds"), 3600)

    def test_ensure_mongo_indexes_is_idempotent(self) -> None:
        db = FakeMongoDatabase("mailox")
        first = mongo_indexes.ensure_mongo_indexes(db)
        snapshot = {name: dict(col.indexes) for name, col in db.collections.items()}

        second = mongo_indexes.ensure_mongo_indexes(db)
        self.assertEqual(first, second)
        self.assertEqual(
            snapshot,
            {name: dict(col.indexes) for name, col in db.collections.items()},
        )

    def test_get_mongodb_config_resolution_and_validation(self) -> None:
        with self.assertRaises(ValueError):
            mongo_indexes.get_mongodb_config({})

        with self.assertRaises(ValueError):
            mongo_indexes.get_mongodb_config({"MONGODB_URL": "   "})

        uri, db_name = mongo_indexes.get_mongodb_config(
            {"MONGODB_URL": "mongodb://mongo:27017", "MONGODB_DB": "mailox_prod"}
        )
        self.assertEqual(uri, "mongodb://mongo:27017")
        self.assertEqual(db_name, "mailox_prod")

        uri, db_name = mongo_indexes.get_mongodb_config(
            {"MONGODB_URL": "mongodb://user:pass@mongo:27017/custom_mail?authSource=admin"}
        )
        self.assertEqual(db_name, "custom_mail")

        uri, db_name = mongo_indexes.get_mongodb_config({"MONGODB_URL": "mongodb://mongo:27017"})
        self.assertEqual(db_name, "mailox")

    def test_connect_mongo_with_retries(self) -> None:
        attempts = {"count": 0}
        sleeps: list[float] = []
        fake_client = FakeMongoClient()

        def flaky_client(_uri: str) -> FakeMongoClient:
            attempts["count"] += 1
            if attempts["count"] < 3:
                raise ConnectionError("mongo starting up")
            return fake_client

        result = mongo_indexes.connect_mongo_with_retries(
            uri="mongodb://mongo:27017",
            retries=3,
            delay_seconds=0.5,
            client_fn=flaky_client,
            sleep_fn=sleeps.append,
        )
        self.assertIs(result, fake_client)
        self.assertEqual(attempts["count"], 3)
        self.assertEqual(sleeps, [0.5, 0.5])

        with self.assertRaises(ConnectionError):
            mongo_indexes.connect_mongo_with_retries(
                uri="mongodb://mongo:27017",
                retries=1,
                delay_seconds=0.1,
                client_fn=lambda _uri: (_ for _ in ()).throw(ConnectionError("down")),
                sleep_fn=sleeps.append,
            )


class MigrateMongoCLITests(unittest.TestCase):
    """Verify `migrate-mongo` and `migrate --with-mongo` CLI behavior."""

    def test_cli_migrate_mongo_runs_without_postgres_env(self) -> None:
        pg_called = {"called": False}
        fake_client = FakeMongoClient()

        def fail_if_pg(_dsn: str) -> FakeConnection:
            pg_called["called"] = True
            return FakeConnection()

        exit_code = mailox_db.main(
            argv=["migrate-mongo"],
            env={
                "MONGODB_URL": "mongodb://mongo:27017",
                "MONGODB_DB": "mailox_test",
                "DB_MIGRATE_RETRIES": "0",
            },
            connect_fn=fail_if_pg,
            mongo_client_fn=lambda _uri: fake_client,
        )
        self.assertEqual(exit_code, 0)
        self.assertFalse(pg_called["called"])
        self.assertTrue(fake_client.closed)
        self.assertIn("mailox_test", fake_client.databases)
        self.assertIn("text_search_idx", fake_client["mailox_test"]["mail_messages"].indexes)

    def test_cli_migrate_mongo_fails_on_missing_url_without_connecting(self) -> None:
        mongo_called = {"called": False}

        def fail_if_mongo(_uri: str) -> FakeMongoClient:
            mongo_called["called"] = True
            return FakeMongoClient()

        with self.assertRaises(ValueError):
            mailox_db.main(
                argv=["migrate-mongo"],
                env={},
                mongo_client_fn=fail_if_mongo,
            )
        self.assertFalse(mongo_called["called"])

    def test_cli_migrate_is_postgres_only_unless_with_mongo_is_passed(self) -> None:
        pg_conn = FakeConnection()
        mongo_called = {"called": False}

        def track_mongo(_uri: str) -> FakeMongoClient:
            mongo_called["called"] = True
            return FakeMongoClient()

        exit_code = mailox_db.main(
            argv=["migrate"],
            env={
                "DATABASE_URL": "postgresql://mailox:secret@db:5432/mailox",
                "MONGODB_URL": "mongodb://mongo:27017",
                "DB_MIGRATE_RETRIES": "0",
            },
            connect_fn=lambda _dsn: pg_conn,
            mongo_client_fn=track_mongo,
        )
        self.assertEqual(exit_code, 0)
        self.assertFalse(mongo_called["called"])
        self.assertEqual(len(pg_conn.schema_migrations), 5)

        # With --with-mongo, both Postgres migrations and MongoDB indexes run.
        pg_conn_2 = FakeConnection()
        fake_client = FakeMongoClient()
        exit_code_2 = mailox_db.main(
            argv=["migrate", "--with-mongo"],
            env={
                "DATABASE_URL": "postgresql://mailox:secret@db:5432/mailox",
                "MONGODB_URL": "mongodb://mongo:27017",
                "MONGODB_DB": "mailox_combo",
                "DB_MIGRATE_RETRIES": "0",
            },
            connect_fn=lambda _dsn: pg_conn_2,
            mongo_client_fn=lambda _uri: fake_client,
        )
        self.assertEqual(exit_code_2, 0)
        self.assertEqual(len(pg_conn_2.schema_migrations), 5)
        self.assertTrue(fake_client.closed)
        self.assertIn("mailox_combo", fake_client.databases)
        self.assertIn("mail_sync_jobs", fake_client["mailox_combo"].collections)


if __name__ == "__main__":
    unittest.main()
