"""A new installation creates its first company and owner from the command line; the owner can sign in."""

import pytest
from fastapi.testclient import TestClient

from abteilo import company


def test_the_first_company_is_created_and_its_owner_signs_in(app, demo, monkeypatch, capsys):
    args = ["--name", "Nordwerk AG", "--slug", "nordwerk", "--owner-email", "anna@nordwerk.example",
            "--owner-name", "Anna Bauer"]
    monkeypatch.setenv("ABTEILO_OWNER_INITIAL_PASSWORD", "short")
    with pytest.raises(SystemExit):                      # the password never comes from the command line
        company.main(args)
    monkeypatch.setenv("ABTEILO_OWNER_INITIAL_PASSWORD", "first-sign-in-password")
    company.main(args)
    assert "Created Nordwerk AG" in capsys.readouterr().out
    r = TestClient(app).post("/api/auth/login", json={"email": "anna@nordwerk.example", "password": "first-sign-in-password"})
    assert r.status_code == 200 and len(r.json()["departments"]) == 4
    with pytest.raises(SystemExit, match="Not created"):  # the slug is taken
        company.main(args)
