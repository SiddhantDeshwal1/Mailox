"""Required test dependencies must fail collection rather than silently skip coverage."""

import importlib
import os
import uuid
from unittest.mock import patch

import pytest
import test_mail_drafts_send_ai as router_tests
from gridfs import GridFSBucket
from pymongo import MongoClient

from app.auth import repository as auth_repo
from app.mail.mongo import ensure_default_mail_indexes
from app.mail.repository import MailRepository


def pytest_sessionstart(session: pytest.Session) -> None:
    for module in (
        "fastapi",
        "httpx",
        "argon2",
        "jwt",
        "psycopg",
        "pymongo",
        "cryptography",
        "nh3",
    ):
        importlib.import_module(module)
    if os.getenv("CI") and not session.config.getoption("--mongodb-url"):
        raise pytest.UsageError("CI requires isolated MAILOX_TEST_MONGODB_URL")


def pytest_addoption(parser):
    parser.addoption("--mongodb-url", default=os.getenv("MAILOX_TEST_MONGODB_URL"))


@pytest.fixture
def mail_db(request):
    url = request.config.getoption("--mongodb-url")
    if not url:
        pytest.skip("Set MAILOX_TEST_MONGODB_URL to an isolated MongoDB instance")
    client = MongoClient(url, tz_aware=True, serverSelectionTimeoutMS=3000)
    client.admin.command("ping")
    name = "mailox-test-" + uuid.uuid4().hex
    db = client[name]
    ensure_default_mail_indexes(db)
    try:
        yield db
    finally:
        client.drop_database(name)
        client.close()


@pytest.fixture
def mail_api(mail_db):
    case = router_tests.DraftsSendAndAiRouterTests()
    case.setUp()
    account = case.fake_db["mailbox_accounts"].docs[0]
    mail_db["mailbox_accounts"].insert_one(account)
    case.app.state.mongo_db = mail_db
    case.app.state.mail_gridfs_bucket = GridFSBucket(mail_db, bucket_name="mail_attachment_blobs")
    repo = MailRepository(mail_db, case.app.state.mail_gridfs_bucket)
    case.app.state.mail_repository = repo
    with patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=case.user_ctx):
        yield case, repo, {"Authorization": f"Bearer {case.token}"}
    case.client.close()
