"""Backup control from the owner console: mode, "Back up now", status; the application can never fake a backup."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from abteilo.db import transaction
from tests.conftest import owner_conn

OWNER, JONAS = "owner@bina.example", "jonas.becker@bina.example"


def test_owner_chooses_the_mode_and_asks_for_a_backup_once(login, demo):
    owner, jonas = login(OWNER), login(JONAS)
    assert jonas.get("/api/admin/backups").status_code == 403
    status = owner.get("/api/admin/backups").json()
    assert status["mode"] == "automatic" and status["runner_active"] is False and status["runs"] == []

    assert owner.put("/api/admin/backups/mode", json={"mode": "manual"}).json()["mode"] == "manual"
    asked = owner.post("/api/admin/backups/run")
    assert asked.status_code == 202 and asked.json()["open_request"] == "pending"
    again = owner.post("/api/admin/backups/run")
    assert again.status_code == 409                                    # one waiting request at a time
    with owner_conn() as conn:
        actions = conn.execute(text("SELECT action FROM core.audit_events WHERE action LIKE 'backup.%' ORDER BY occurred_at")).scalars().all()
    assert actions == ["backup.mode_changed", "backup.requested"]


def test_the_application_role_cannot_record_or_change_backups(demo):
    with transaction(demo) as conn, pytest.raises(DBAPIError):          # only the runner writes what happened
        conn.execute(text("INSERT INTO core.backup_runs (started_at, trigger, status) VALUES (now(), 'manual', 'ok')"))
    with transaction(demo) as conn, pytest.raises(DBAPIError):
        conn.execute(text("INSERT INTO core.backup_runner VALUES (true, now())"))
