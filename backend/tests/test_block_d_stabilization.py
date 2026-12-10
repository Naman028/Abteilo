"""Block D stabilisation (2026-10-23): entity resolution (E2/F3), deterministic conflicts (E7), claim-specific
support (I4) and role attribution (I1). Each test protects one fix against regression."""

from datetime import UTC, datetime

from abteilo.ai.evidence import EvidenceItem, VerifiedClaim, verify_claims
from abteilo.ai.orchestrator import Prepared, conflict_claims
from abteilo.ai.tools import Evidence
from abteilo.db import transaction
from abteilo.graph_projection import project_company
from abteilo.intelligence import graph_source, sufficiency
from abteilo.intelligence.sufficiency import InformationNeed
from abteilo.security import login, resolve_session
from sqlalchemy import text
from tests.conftest import PASSWORD, owner_conn


def _principal(email):
    return resolve_session(login(email, PASSWORD).token)


def test_resolver_finds_wrapped_names_only_among_visible_records(demo):
    project_company(demo)
    jonas, sara = _principal("jonas.becker@bina.example"), _principal("sara.koch@bina.example")
    cases = [(jonas, "project A17", "A17 Cooling System Redesign"),            # E2: kind word + code
             (jonas, "Projekt B24", "B24 Production Dashboard"),
             (sara, "the thermal test rig purchase", "Thermal test rig"),     # F3: label inside the subject
             (sara, "project A17", None)]                                     # Finance may not see the project
    for p, subject, expected in cases:
        with transaction(p.company_id, p.user_id) as conn:
            found = graph_source.related(conn, p, subject)
        assert (found.root_label if found else None) == expected, subject
    with transaction(sara.company_id, sara.user_id) as conn:
        rig = graph_source.related(conn, sara, "thermal test rig purchase")
    assert "Cooling System Redesign" not in rig.content                      # hidden neighbour never named


def _root(p, subject):
    with transaction(p.company_id, p.user_id) as conn:
        found = graph_source.related(conn, p, subject)
    return found.root_label if found else None


def test_resolver_never_turns_a_type_word_into_a_department_or_person(demo):
    """F5 (2026-11-04, A3/B2): "engineering task" lost "task" to normalisation and became the Engineering department.
    Departments and people are found only by their name as written."""
    project_company(demo)
    jonas, sara = _principal("jonas.becker@bina.example"), _principal("sara.koch@bina.example")
    assert _root(sara, "engineering task") is None
    assert _root(sara, "engineering tasks") is None
    assert _root(jonas, "Engineering") == "Engineering"                      # a department named as written
    assert _root(sara, "Jonas Becker") == "Jonas Becker"                     # a person named as written


def test_resolver_never_picks_one_of_several_matching_records(demo):
    """An exact duplicate or a partial name shared by several visible records identifies none of them. A duplicate
    the principal may not see neither creates ambiguity nor shows through."""
    project_company(demo)
    with owner_conn() as conn:
        conn.execute(text(
            "INSERT INTO core.tasks (id, company_id, project_id, title, status, created_by)"
            " SELECT gen_random_uuid(), p.company_id, p.id, 'Thermal validation retest', 'todo', p.created_by"
            " FROM core.projects p WHERE p.code = 'B24'"))
        conn.execute(text(
            "INSERT INTO core.purchase_requests (id, company_id, department_id, title, justification, amount_cents,"
            " period, requested_by) SELECT gen_random_uuid(), d.company_id, d.id, 'Thermal test rig', 'Second rig.',"
            " 50000, '2026-Q4', u.id FROM core.departments d, core.users u"
            " WHERE d.template = 'it_security' AND u.email = 'tim.schulz@bina.example'"))
    project_company(demo)
    jonas, sara = _principal("jonas.becker@bina.example"), _principal("sara.koch@bina.example")
    assert _root(jonas, "Thermal validation retest") is None                 # exact duplicate, both visible
    assert _root(jonas, "thermal") is None                                   # partial name: a task and a request
    assert _root(sara, "Thermal test rig") is None                           # Finance sees both requests
    assert _root(jonas, "Thermal test rig") == "Thermal test rig"            # Jonas sees only his own
    assert _root(jonas, "Update tolerance specification") == "Update tolerance specification"   # unique
    assert _root(jonas, "project A17") == "A17 Cooling System Redesign"      # a code names the project


def test_conflicts_are_found_by_comparing_sources_not_by_the_model():
    now = datetime.now(UTC)
    prepared = Prepared(profile=None, needs=[InformationNeed(type="current_state", subject="B24")], precheck=[],
                        tools_used=[], question="Is project B24 blocked?", evidence={
        "E1": Evidence("record", "Project B24", "project", None,
                       "Project B24 | Production Dashboard | status=active | updated=2026-10-21", now),
        "E2": Evidence("document", "B24 Weekly Status (v1, part 1)", "document", None,
                       "Project B24 is blocked: the team is waiting for PLC access on line 2.", now)})
    # The model only offered an unrecorded cause, which the verifier rejected.
    rejected = [VerifiedClaim(text="Project B24 is blocked because the team is waiting for PLC access.",
                              evidence_ids=["E2"], status="unsupported", reason="causal_link_not_in_evidence")]
    added, conflicts = conflict_claims(prepared, rejected)
    assert [(c.subject, c.record_status, c.document_status) for c in conflicts] == [("B24", "active", "blocked")]
    assert len(added) == 1 and added[0].status == "verified" and added[0].conflicts == ["E2"]
    assert "B24 is active according to the live record" in added[0].text
    # If the model already stated the live status, nothing is duplicated (the conflict is still reported).
    stated = [VerifiedClaim(text="Project B24 is active.", evidence_ids=["E1"], status="verified")]
    assert conflict_claims(prepared, stated)[0] == [] and len(conflict_claims(prepared, stated)[1]) == 1
    # The planner may fetch only relationships: the document's claim then arrives as a quoted source sentence.
    relationships = Prepared(profile=None, needs=[], precheck=[], tools_used=[], question="Is project B24 blocked?",
                             evidence={"E1": Evidence("relationship", "Relationships of B24", "graph_relationships", None,
        "B24 Production Dashboard [project, status=active] -has_task-> Downtime alert thresholds [task, status=todo]"
        " (authority=record)\nB24 Weekly Status [document, status=active] -mentions-> B24 Production Dashboard"
        ' [project, status=active] (authority=document_mention)\n  source sentence: "Project B24 is blocked: the team'
        ' is waiting for PLC access on line 2."', now)})
    added, conflicts = conflict_claims(relationships, rejected)
    assert [(c.document_title, c.document_status) for c in conflicts] == [("B24 Weekly Status", "blocked")]
    assert added and added[0].evidence_ids == ["E1"]


def test_a_related_policy_passage_does_not_answer_a_different_question():
    policy = EvidenceItem("Purchase requests are submitted in Abteilo with a justification and the budget period.",
                          "document", title="Purchasing Policy")
    inserted, plain = verify_claims([("Purchase requests for business cards must be submitted in Abteilo.", ["E1"]),
                                     ("Purchase requests are submitted in Abteilo.", ["E1"])], {"E1": policy})
    assert (inserted.status, inserted.reason) == ("unsupported", "wording_not_found_in_evidence")
    assert plain.status == "cited"
    view = {"E1": sufficiency.view("document", policy.title, policy.content, set())}
    need = [InformationNeed(type="policy", subject="purchase request process")]   # the planner's generic rewording
    asked = lambda q: sufficiency.postcheck(need, view, [plain], q)[0].covered     # noqa: E731
    assert not asked("How do I order business cards?")                           # I4: not an answer
    assert asked("How are purchase requests submitted?")
    assert asked("Wie werden Bestellanforderungen eingereicht?")                  # German: judged by the need


def test_people_are_checked_by_their_role_on_the_record():
    requests = EvidenceItem(
        "Jonas Becker | role=department_editor | dept=Engineering | status=proposed | proposed_by=Tim Schulz",
        "record", title="Access requests")
    leave = EvidenceItem("Jonas Becker | 2026-11-02 to 2026-11-06 | 5.0 days | status=submitted", "record",
                         title="Pending leave requests")
    cases = [("Tim Schulz proposed the access request.", ["E1"], "verified"),                    # I1
             ("The access request for Jonas Becker was proposed by Tim Schulz.", ["E1"], "verified"),
             ("Jonas Becker proposed the access request.", ["E1"], "unsupported"),              # target, not proposer
             ("The access request for Jonas Becker is proposed.", ["E1"], "verified"),          # a status, not a role
             ("Jonas Becker requested leave from 2026-11-02 to 2026-11-06.", ["E2"], "verified")]
    results = verify_claims([(t, ids) for t, ids, _ in cases], {"E1": requests, "E2": leave})
    assert [r.status for r in results] == [s for _, _, s in cases]


def test_a_cited_document_status_contradicted_by_the_live_record_is_outdated():
    from abteilo.ai.evidence import StatusConflict
    from abteilo.ai.orchestrator import AnswerClaim, _superseded

    conflict = StatusConflict(subject="B24", record_status="active", record_evidence_id="E1", record_title="Project B24",
                              record_as_of=None, document_status="blocked", document_evidence_id="E2",
                              document_title="B24 Weekly Status", document_as_of=None)
    cited = AnswerClaim(text="Project B24 is blocked", evidence_ids=["E2"], status="cited",
                        reason="relationship_from_document_mention")
    other = AnswerClaim(text="Project A17 is blocked", evidence_ids=["E2"], status="cited", reason="x")
    assert (_superseded(cited, [conflict]).status, _superseded(cited, [conflict]).reason) == \
        ("outdated", "superseded_by_live_record")
    assert _superseded(other, [conflict]).status == "cited"                         # another subject: untouched


# --- F5 (2026-11-04): coverage is checked against what the question asks for --------------------------------
_PROJECT_A17 = ("Project A17 | Cooling System Redesign | status=blocked | updated=2026-11-04\n"
                "description: Redesign.\ntasks of A17:\n"
                "- Thermal validation retest | status=blocked | assignee=Jonas Becker | due=2026-11-14\n"
                "- Update tolerance specification | status=done | assignee=Jonas Becker | due=none")


def _asked(question, views, *claims):
    backed = [VerifiedClaim(text=t, evidence_ids=["E1"], status="verified") for t in claims]
    return sufficiency.question_outcome(sufficiency.requirement(question), views, backed)


def _record(content, source_type, complete=True):
    return {"E1": sufficiency.view("record", source_type, content, set(), source_type, complete)}


def _edges(*edges):
    return {"E1": sufficiency.view("relationship", "Relationships", "", {e.kind for e in edges}, edges=edges)}


def test_a_fact_about_another_kind_of_record_does_not_answer_the_question():
    from abteilo.ai.evidence import EdgeFact
    department = _edges(EdgeFact("Engineering", "department", "active", "owns", "A17 Cooling System Redesign",
                                 "project", "blocked", "record"))
    assert _asked("Which engineering tasks are blocked?", department,
                  "Engineering department is active.") == "insufficient"                    # F5 as observed
    rig = _record("Thermal test rig | Engineering | 2400.00 EUR | 2026-Q4 | status=submitted | requested_by=Jonas",
                  "purchase_requests")
    assert _asked("How much does the thermal test rig purchase cost?", rig,
                  "The thermal test rig purchase request is submitted.") == "partial"       # status, not amount
    assert _asked("How much does the thermal test rig purchase cost?", rig,
                  "The thermal test rig costs 2400.00 EUR.") == "answered"
    assert _asked("What is the status of project B24?", _record(_PROJECT_A17, "project"),
                  "Project A17 is blocked.") == "insufficient"                                # another record


def test_period_past_and_unrecognised_attributes_are_never_answered_by_live_records_alone():
    budget = _record("Engineering | 2026-Q4 | budget=50000.00 EUR | remaining=44000.00 EUR", "budget_summary")
    assert _asked("How much budget does Engineering have left in 2026-Q4?", budget,
                  "Engineering has 44000.00 EUR left.") == "answered"
    assert _asked("How much budget does Engineering have left in 2026-Q3?", budget,
                  "Engineering has 44000.00 EUR left.") == "partial"                         # other period
    a17 = _record(_PROJECT_A17, "project")
    assert _asked("What was the status of project A17 last week?", a17, "Project A17 is blocked.") == "partial"
    assert _asked("Is A17 stuck?", a17, "Project A17 is blocked.") == "partial"              # factual, unknown word
    assert _asked("Is A17 stuck?", a17) == "insufficient"


def test_one_record_does_not_establish_a_complete_list_or_count():
    from abteilo.ai.evidence import EdgeFact
    one = _edges(EdgeFact("Thermal validation retest", "task", "blocked", "blocked_by",
                          "Order replacement cooling module", "task", "in_progress", "reviewed"))
    retest = "Thermal validation retest is blocked."
    assert _asked("Which tasks are blocked?", one, retest) == "partial"                      # a neighbourhood
    assert _asked("Which tasks of project A17 are blocked?", _record(_PROJECT_A17, "project"), retest) == "answered"
    assert _asked("Which tasks of project A17 are blocked?", _record(_PROJECT_A17, "project", complete=False),
                  retest) == "partial"                                                       # list was cut
    assert _asked("Welche Aufgaben von A17 sind blockiert?", _record(_PROJECT_A17, "project"),
                  retest) == "answered"                                                      # German
    overview = {"E1": sufficiency.view("aggregate", "Company overview", "Pending approvals | purchase_requests=2"
                                       " | leave_requests=1", set(), "company_overview", True)}
    assert _asked("How many purchase requests are pending?", overview,
                  "2 purchase requests are pending.") == "answered"
    assert _asked("How many purchase requests are waiting for a decision?", overview,
                  "There are 2 purchase requests waiting for a decision.") == "answered"     # O2 wording
    assert _asked("How many tasks are blocked?", one, "1 task is blocked: Thermal validation retest.") == "partial"


def test_policy_causal_and_open_questions_keep_their_own_rules():
    for question in ("Can someone approve their own purchase request?", "Why is the thermal validation retest blocked?",
                     "How many days of annual leave do full-time employees get?", "When is the summer party?",
                     # 2026-12-10 browser run: a code in a question about a document is not a record to look up
                     "According to the uploaded rig D77 specification, what is the temperature limit?",
                     "Was steht laut Spezifikation zu Prüfstand D77?"):
        assert sufficiency.requirement(question) is None, question
    assert sufficiency.requirement("What is the status of project A17?") is not None   # a record question still is


def test_a_request_identified_by_its_only_proposer_answers_the_list_question():
    """I1 (Phase 1 runs C/D, 2026-11-04): "It was proposed by Tim Schulz" identifies the one request Tim proposed.
    The same name on two lines identifies neither, and a claim that states no status does not state one."""
    one = _record("Max Weber | role=it.admin | dept=IT | status=proposed | proposed_by=Tim Schulz", "access_requests")
    question = "Which access requests are open and who proposed them?"
    assert _asked(question, one, "It was proposed by Tim Schulz") == "answered"
    two = _record("Max Weber | role=it.admin | dept=IT | status=proposed | proposed_by=Tim Schulz\n"
                  "Eva Roth | role=it.viewer | dept=IT | status=proposed | proposed_by=Tim Schulz", "access_requests")
    assert _asked(question, two, "It was proposed by Tim Schulz") == "insufficient"
    assert _asked(question, two, "Max Weber's request was proposed by Tim Schulz") == "answered"
    assert _asked(question, one, "Max Weber's request came from Tim Schulz") == "partial"     # no status stated


def test_a_kind_word_identifies_only_the_single_record_of_that_kind():
    """H1 (offline replay of A/B, 2026-11-04): "There is one pending leave request" names the only leave request in
    the list; with two in the list it names neither."""
    question = "Which leave requests are waiting for a decision?"
    one = _record("Jonas Becker | 2026-11-02 to 2026-11-06 | 5.0 days | status=submitted", "leave_requests")
    assert _asked(question, one, "There is one pending leave request") == "answered"
    two = _record("Jonas Becker | 2026-11-02 to 2026-11-06 | 5.0 days | status=submitted\n"
                  "Lena Weber | 2026-12-21 to 2026-12-23 | 3.0 days | status=submitted", "leave_requests")
    assert _asked(question, two, "There is a pending leave request") == "insufficient"


# --- E3 (2026-11-04): "awaiting <something>" states a dependency, not a status -------------------------------
def _e3_evidence():
    from abteilo.ai.evidence import EdgeFact
    edges = (EdgeFact("Thermal validation retest", "task", "blocked", "blocked_by", "Order replacement cooling module",
                      "task", "in_progress", "reviewed"),
             EdgeFact("A17 Cooling System Redesign", "project", "blocked", "has_task", "Thermal validation retest", "task",
                      "blocked", "record"),
             EdgeFact("A17 Cooling System Redesign", "project", "blocked", "has_task", "Update tolerance specification",
                      "task", "done", "record"))
    content = "\n".join(f"{e.src_label} [{e.src_kind}, status={e.src_status}] -{e.kind}-> {e.dst_label} "
                        f"[{e.dst_kind}, status={e.dst_status}] (authority={e.authority})" for e in edges)
    requests = ("Thermal test rig | Engineering | 2400.00 EUR | 2026-Q4 | status=submitted | requested_by=Jonas Becker\n"
                "Replacement laptops | IT | 12000.00 EUR | 2026-Q4 | status=approved | requested_by=Tim Schulz")
    return {"E1": EvidenceItem(content, "relationship", datetime.now(UTC), edges, "Relationships of Thermal validation retest"),
            "E2": EvidenceItem(requests, "record", datetime.now(UTC), (), "Purchase requests")}


def _check(text, ids=("E1",)):
    claim = verify_claims([(text, list(ids))], _e3_evidence())[0]
    return claim.status, claim.reason


def test_awaiting_a_record_is_a_dependency_checked_like_a_cause():
    # The recorded E3 sentence: true status, the dependency named by paraphrase -> cited, no longer rejected.
    assert _check("Thermal validation retest [task] is blocked and awaiting the order of a replacement cooling module.") \
        == ("cited", "subject_identity_not_established")
    # Both records named exactly, over a reviewed blocked_by edge -> verified, in English and German.
    assert _check("Thermal validation retest is blocked and awaiting Order replacement cooling module.") \
        == ("verified", "causal_link_recorded")
    assert _check("Thermal validation retest ist blockiert und wartet auf Order replacement cooling module.") \
        == ("verified", "causal_link_recorded")
    # No recorded link between these two: a real status plus an unsupported dependency is not proven.
    assert _check("Thermal validation retest is blocked, waiting for Update tolerance specification.") \
        == ("unsupported", "causal_link_not_in_evidence")
    # A contradicted status stays contradicted, whatever the dependency.
    assert _check("Thermal validation retest is done and awaiting Order replacement cooling module.") \
        == ("unsupported", "status_contradicts_or_missing")


def test_awaiting_a_decision_is_still_a_status():
    assert _check("The Thermal test rig purchase request is awaiting approval.", ["E2"])[0] in ("verified", "cited")
    assert _check("Replacement laptops is awaiting approval.", ["E2"]) == ("unsupported", "status_contradicts_or_missing")
    assert _check("There is 1 purchase request waiting for a decision: Thermal test rig.", ["E2"])[1] \
        != "causal_link_not_in_evidence"                                        # O2 wording: not a dependency


def test_a_status_in_relationship_evidence_is_checked_against_its_own_record():
    """On bf5c364 "Thermal validation retest is done" was verified because another task on the same relationship
    evidence was done: each record on an edge is now its own fact line."""
    assert _check("Thermal validation retest is done.") == ("unsupported", "status_contradicts_or_missing")
    assert _check("Thermal validation retest is in progress.") == ("unsupported", "status_contradicts_or_missing")
    assert _check("Thermal validation retest is blocked.")[0] == "verified"
    assert _check("Update tolerance specification is done.")[0] == "verified"


def test_a_wait_a_document_states_is_cited_not_verified():
    doc = EvidenceItem("Weekly status B24.\n\nProject B24 is waiting for supplier access to the line 2 PLC.", "document",
                       datetime.now(UTC), (), "B24 Weekly Status")
    claim = verify_claims([("Project B24 is waiting for supplier access to the line 2 PLC.", ["E1"])], {"E1": doc})[0]
    assert (claim.status, claim.reason) == ("cited", "causal_link_stated_in_source")
