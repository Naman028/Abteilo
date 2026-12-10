"""Information needs, evidence coverage and the answer outcome (Block D, D5; INT-03).

The planner states what the answer must establish (at most four needs). Coverage is decided from evidence
and verified claims only; retrieval scores never contribute. Two passes:

- before the answer: can the gathered evidence cover the need at all? If no need can be covered, the model
  is not asked to answer and the outcome is `insufficient`;
- after verification: a need is covered only by a claim that passed verification (verified or cited) and
  cites evidence of the kind that need requires.

Outcomes: answered (every need covered), partial (some), insufficient (none), conflicting (live records
disagree on a needed fact; both are shown, nothing is chosen).
"""

from dataclasses import dataclass
from typing import Literal

import re

from pydantic import BaseModel, ConfigDict, Field

from abteilo.ai.evidence import (_CODE, _STATUS_RE, _STOPWORDS, CAUSAL_EDGE_KINDS, EdgeFact, VerifiedClaim, _line_subject,
                                 numbers_in)

MIN_SUBJECT_MATCH = 0.5          # share of a policy/open subject's word stems that must be found
NeedType = Literal["current_state", "quantity", "relationship", "causal", "policy", "open"]
Outcome = Literal["answered", "partial", "insufficient", "conflicting"]
MAX_NEEDS = 4

# Which evidence authorities can cover each need type. Changing figures (budgets, balances, pending counts) need
# structured record or aggregate evidence; a static documented figure (a leave entitlement) is a policy need.
_COVERING = {
    "current_state": {"record", "aggregate", "relationship"},   # relationship lines carry live re-read statuses
    "quantity": {"record", "aggregate"},
    "relationship": {"relationship"},
    "causal": {"relationship", "document"},
    "policy": {"document"},
    "open": {"record", "aggregate", "relationship", "document"},
}
_PHRASE = {
    "current_state": "the current state of", "quantity": "the figures for", "relationship": "how this is connected:",
    "causal": "the cause of", "policy": "what the documents say about", "open": "an answer to",
}
# Wording that explains why something is so. Used only to decide whether a backed claim addresses a causal
# need; whether a cause is *verified* is decided by the verifier (INT-04), not by this list.
_EXPLAINS = re.compile(r"\b(because|due to|caused by|as a result|owing to|blocked by|depends? on|depending on|"
                       r"waiting for|waits for|required before|requires?|needs?|held up by|weil|wegen|aufgrund|"
                       r"wartet auf|abhängig von)\b", re.I)
_TOKEN = re.compile(r"[a-zäöüß0-9]+")


class InformationNeed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: NeedType
    subject: str = Field(min_length=1, max_length=120)


@dataclass(frozen=True)
class EvidenceView:
    """What coverage needs to know about one evidence item."""
    authority: str
    title: str
    content: str
    has_causal_edge: bool
    source_type: str = ""
    complete: bool = False               # lists every visible record of its kind in scope (tools.Evidence)
    edges: tuple[EdgeFact, ...] = ()

    @property
    def text(self) -> str:
        return f"{self.title}\n{self.content}".lower()


@dataclass(frozen=True)
class Coverage:
    need: InformationNeed
    covered: bool
    evidence_ids: tuple[str, ...]


def describe(need: InformationNeed) -> str:
    """Readable description of an information need."""
    return f"{_PHRASE[need.type]} {need.subject.replace('_', ' ')}".strip()


def _stems(subject: str) -> list[str]:
    """Subject words, split on anything that is not a letter or digit (pending_leave_requests -> pending, leave,
    requests), without stopwords, cut to a 5-character stem so plural and German inflection still match."""
    words = [w for w in _TOKEN.findall(subject.lower()) if len(w) >= 3 and w not in _STOPWORDS]
    return list(dict.fromkeys(w[:5] for w in words))


def _match(subject: str, text: str) -> float:
    stems = _stems(subject)
    return 1.0 if not stems else sum(s in text for s in stems) / len(stems)


def _kind_fits(need: InformationNeed, item: EvidenceView) -> bool:
    if item.authority not in _COVERING[need.type]:
        return False
    return not (need.type == "causal" and item.authority == "relationship" and not item.has_causal_edge)  # INT-04


def precheck(needs: list[InformationNeed], evidence: dict[str, EvidenceView]) -> list[Coverage]:
    """Could anything gathered cover the need? Only the kind of source is checked here; whether the evidence
    actually answers is decided after verification. If nothing could, the model is not asked to answer."""
    return [Coverage(n, bool(ids), ids) for n in needs
            for ids in [tuple(eid for eid, item in evidence.items() if _kind_fits(n, item))]]


_GERMAN = re.compile(r"[äöüß]|\b(wie|was|wer|wann|welche[rsn]?|gibt|ist|sind|kann|darf|der|die|das|ein|eine|für|"
                     r"ich|wir|bekommen|zuschuss)\b", re.I)


_ASKING = re.compile(r"\b(how|who|what|when|where|which|why|can|could|would|should|get|gets|does|do|did|is|are|"
                     r"there|any|tell|me|please)\b", re.I)


def _asks_in_english(question: str) -> bool:
    return not _GERMAN.search(question)


def _question_match(question: str, text: str) -> float:
    """Share of the question's own key terms (asking words removed) found in the cited sources."""
    return _match(_ASKING.sub(" ", question), text)


def postcheck(needs: list[InformationNeed], evidence: dict[str, EvidenceView], claims: list[VerifiedClaim],
              question: str = "") -> list[Coverage]:
    """A need is covered by a backed (verified or cited) statement that cites a fitting source and is about the
    need's subject. For policy and open needs, half of the subject's word stems must appear in the statement or
    its source, so a true sentence from an unrelated passage is not an answer.

    The planner may reword a need's subject into something generic ("purchase request process" for "How do I
    order business cards?"), so for policy and open needs the cited sources must also contain half of the
    question's own key terms (I4, 2026-10-23). Only for questions asked in the language of the sources: a German
    question answered from an English policy is judged by the planner's subject alone."""
    check_question = bool(question) and _asks_in_english(question)
    backed = [c for c in claims if c.status in ("verified", "cited")]
    result = []
    for n in needs:
        ids = []
        for c in backed:
            if n.type == "causal" and not _EXPLAINS.search(c.text):
                continue
            cited = [e for e in c.evidence_ids if e in evidence and _kind_fits(n, evidence[e])]
            if not cited:
                continue
            text = c.text.lower() + "\n" + "\n".join(evidence[e].text for e in cited)
            needed = MIN_SUBJECT_MATCH if n.type in ("policy", "open") else 1e-9
            if _match(n.subject, text) < needed:
                continue
            if n.type in ("policy", "open") and check_question and \
                    _question_match(question, "\n".join(evidence[e].text for e in cited)) < MIN_SUBJECT_MATCH:
                continue
            ids += cited
        result.append(Coverage(n, bool(ids), tuple(dict.fromkeys(ids))))
    return result


# --- what the question itself asks for (F5, 2026-11-04) ------------------------------------------------------
# The needs are the planner's paraphrase of the question; a fact about the Engineering department covered "which
# engineering tasks are blocked" (A3, B2). The requirement below is read from the question alone, with fixed English
# and German word lists, and can only make an outcome stricter. A question that names a record or a record type but
# no attribute these lists know ("Is A17 stuck?") is still a factual question: it is never `answered`.
_KINDS = {
    "task": r"tasks?|aufgaben?",
    "project": r"projects?|projekte?n?",
    "purchase_request": r"purchases?(?: requests?)?|bestellung(?:en)?|einkauf\w*|beschaffung\w*",
    "leave_request": r"leave(?: requests?)?|vacations?|urlaub\w*",
    "access_request": r"access requests?|role changes?|rollen\w*|zugriff\w*|berechtigung\w*",
    "budget": r"budgets?",
}
_PLURALS = {
    "task": r"tasks|aufgaben", "project": r"projects|projekte",
    "purchase_request": r"purchase requests|purchases|bestellungen", "leave_request": r"leave requests|urlaubsanträge",
    "access_request": r"access requests|role changes|rollenänderungen", "budget": r"budgets",
}
_ATTRIBUTES = {
    "count": r"how many|number of|wie viele|anzahl",
    "quantity": r"how much|amount|costs?|left|remaining|wie viel|betrag|kosten|übrig|verbleibend\w*",
    "person": r"who|whom|assigned|assignee|proposed|requested by|wer|zuständig|zugewiesen",
    "date": r"when|due|deadline|wann|fällig\w*",
    "relationship": r"connected|related|linked|depends? on|dependencies|relationships?|verbunden|zusammenhang|"
                    r"hängt\w*|verknüpft",
    # and every status word the verifier knows ("blocked", "offen")
    "status": r"status|state|stand|open|pending|waiting|wartet\w*",
}
_KIND_RE = {k: re.compile(rf"\b(?:{p})\b", re.I) for k, p in _KINDS.items()}
_PLURAL_RE = {k: re.compile(rf"\b(?:{p})\b", re.I) for k, p in _PLURALS.items()}
_ATTRIBUTE_RE = {k: re.compile(rf"\b(?:{p})\b", re.I) for k, p in _ATTRIBUTES.items()}
# Rules, entitlements and processes ("can someone approve…", "what do employees get"), and causes: the policy
# coverage and the causal rules decide those, not a record's current facts.
_NOT_A_RECORD_FACT = re.compile(
    r"\b(how do i|how can i|how to|can(?!\s+you\b)|may|must|should|allowed|entitle\w*|polic(?:y|ies)|rules?|process|"
    r"procedure|employees?|staff|everyone|who approves|who decides|darf|dürfen|kann|muss|soll|richtlinie\w*|"
    r"anspruch|mitarbeit\w*|beschäftigte\w*|wer genehmigt|wer entscheidet|bekommen|why|because|cause[sd]?|"
    r"reason|due to|warum|weshalb|weil|wegen|grund|ursache|"
    # what a document says: "according to the rig D77 specification" names a code but asks about a document
    r"according to|specifications?|documents?|manuals?|handbooks?|laut|gemäß|spezifikation\w*|dokument\w*|"
    r"handbuch\w*)\b", re.I)
_COLLECTION = re.compile(r"\b(which|what|list|all|any|welche\w*|alle\w*)\b", re.I)
# "was" alone is also German for "what": as English past tense only after an English word ("what was", "it was").
_PAST = re.compile(r"\b((?:what|which|who|how|when|it|that|this|status)\s+was|were|did|last (?:week|month|quarter|"
                   r"year)|previously|yesterday|ago|war|waren|letzte\w*|gestern|vorher|früher)\b", re.I)
_PERIOD = re.compile(r"\b(?:(\d{4})-?Q([1-4])|Q([1-4])[ /-]?(\d{4}))\b", re.I)
_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
_ORDER = {"insufficient": 0, "partial": 1, "answered": 2}


@dataclass(frozen=True)
class QuestionRequirement:
    kinds: frozenset[str]          # record types asked about (for a list question: the listed type)
    names: tuple[str, ...]         # records the question names: codes, and visible records it anchors to
    attributes: frozenset[str]     # empty: a factual question whose attribute is not recognised
    collection: bool               # a list or count: only complete, authoritative lists establish it
    period: str | None             # 2026-q4
    past: bool                     # about an earlier state: live records alone cannot establish it


@dataclass(frozen=True)
class _Fact:
    kind: str        # record kind; "*" for an aggregate line spanning several kinds
    subject: str     # lower-case name of the record the fact is about
    scope: str       # lower-case name of the record that contains it (a task's project), or ""
    text: str        # lower-case fact line
    complete: bool
    edge: bool = False   # read from a graph relationship (states how two records are connected)


def requirement(question: str, names: tuple[str, ...] = ()) -> QuestionRequirement | None:
    """What a question about records asks for, or None for policy, causal and open questions."""
    if _NOT_A_RECORD_FACT.search(question):
        return None
    codes = [c for c in _CODE.findall(question) if not c.isdigit() and not re.fullmatch(r"Q[1-4]", c)]
    names = tuple(dict.fromkeys([*codes, *names]))
    kinds = frozenset(k for k, r in _KIND_RE.items() if r.search(question))
    if not kinds and not names:
        return None
    plural = frozenset(k for k, r in _PLURAL_RE.items() if r.search(question))
    collection = bool(plural) and bool(_COLLECTION.search(question))
    attributes = {a for a, r in _ATTRIBUTE_RE.items() if r.search(question)}
    if _STATUS_RE.search(question):
        attributes.add("status")
    if "count" in attributes:
        collection = True
    period = next((f"{m[1] or m[4]}-q{m[2] or m[3]}" for m in _PERIOD.finditer(question)), None)
    past = bool(_PAST.search(question))
    return QuestionRequirement(plural if collection else kinds, names, frozenset(attributes), collection, period, past)


_SOURCE_KINDS = {"project_list": "project", "budget_summary": "budget", "purchase_requests": "purchase_request",
                 "leave_summary": "leave_request", "leave_requests": "leave_request",
                 "access_requests": "access_request", "roles": "role"}


def _facts(item: EvidenceView) -> list[_Fact]:
    """The record facts an evidence item states, typed by record kind. Documents state none: they can answer a
    policy question, never a question about a record's current facts."""
    if item.authority == "relationship":
        facts = []
        for e in item.edges:
            person = f" assignee={e.dst_label.lower()}" if e.kind == "assigned_to" else ""
            facts.append(_Fact(e.src_kind, e.src_label.lower(), e.dst_label.lower(),
                               f"status={e.src_status}{person}", False, True))
            facts.append(_Fact(e.dst_kind, e.dst_label.lower(), e.src_label.lower(), f"status={e.dst_status}", False,
                               True))
        return facts
    if item.authority not in ("record", "aggregate"):
        return []
    facts, project = [], ""
    for line in item.content.splitlines():
        low, subject = line.lower(), (_line_subject(line) or "").lower()
        if item.authority == "aggregate":
            facts.append(_Fact("*", subject, "", low, item.complete))
        elif item.source_type == "project" and line.startswith("Project "):
            project = (_CODE.findall(line) or [""])[0].lower()
            facts.append(_Fact("project", project, "", low, item.complete))
        elif item.source_type == "project" and line.startswith("- "):
            facts.append(_Fact("task", subject, project, low, item.complete))
        elif item.source_type == "project_list" and low.startswith("blocked task in "):
            code, _, title = line[len("blocked task in "):].partition(": ")
            facts.append(_Fact("task", title.strip().lower(), code.lower(), "status=blocked", item.complete))
        elif item.source_type in _SOURCE_KINDS:
            facts.append(_Fact(_SOURCE_KINDS[item.source_type], subject, "", low, item.complete))
    return facts


def _mentions(text: str, name: str) -> bool:
    return bool(name) and bool(re.search(rf"(?<![\w-]){re.escape(name.lower())}(?![\w-])", text))


_PERSON_VALUE = re.compile(r"\b(?:assignee|requested_by|proposed_by)=([^|\n]+)")


def _people(fact: _Fact) -> set[str]:
    return {p.strip() for p in _PERSON_VALUE.findall(fact.text)} - {"unassigned", "none"}


def _about(claim: str, fact: _Fact, siblings: list[_Fact]) -> bool:
    """The claim states something about the fact's record: it names the record (or its code); or it names a
    person who holds a role on this line and on no other line of the same evidence ("It was proposed by Tim
    Schulz", I1); or it names the record's kind and the evidence holds no other record of that kind; or, for a
    line without a named subject (a balance, an aggregate), it repeats one of the line's numbers or codes."""
    keys = [fact.subject, *(c.lower() for c in _CODE.findall(fact.subject.upper()))]
    if any(_mentions(claim, k) for k in keys):
        return True
    if any(_mentions(claim, p) and sum(p in _people(s) for s in siblings) == 1 for p in _people(fact)):
        return True
    # "There is one pending leave request" names the only record of its kind in the evidence (H1); with two or
    # more such records, a kind word identifies none of them.
    if fact.kind in _KIND_RE and _KIND_RE[fact.kind].search(claim) and \
            sum(s.kind == fact.kind for s in siblings) == 1:
        return True
    if fact.kind == "*" or not fact.subject:
        shared = {c.lower() for c in _CODE.findall(claim.upper())} & {c.lower() for c in _CODE.findall(fact.text.upper())}
        numbers = set().union(*numbers_in(claim)) & set().union(*numbers_in(fact.text)) if numbers_in(claim) else set()
        return bool(shared or numbers)
    return False


def _states(attribute: str, fact: _Fact, claim: str) -> bool:
    """The claim states the attribute, and the fact line holds it."""
    if attribute == "status":    # an aggregate line counts records per state ("Pending approvals | …")
        # in the words a question asks with too: "1 purchase request is waiting for a decision" (O2)
        return bool(_STATUS_RE.search(claim) or _ATTRIBUTE_RE["status"].search(claim)) and (
            "status=" in fact.text or (fact.kind == "*" and bool(_STATUS_RE.search(fact.text))))
    if attribute == "quantity":
        return bool(numbers_in(claim)) and bool(numbers_in(fact.text))
    if attribute == "count":
        return fact.complete and bool(numbers_in(claim))
    if attribute == "relationship":
        return fact.edge
    if attribute == "person":    # a leave or access request's own subject is a person
        people = _people(fact) | ({fact.subject} if fact.kind in ("leave_request", "access_request") else set())
        return any(_mentions(claim, p) for p in people)
    return any(d in fact.text for d in _DATE.findall(claim))              # date


def question_outcome(req: QuestionRequirement | None, evidence: dict[str, EvidenceView],
                     claims: list[VerifiedClaim]) -> Outcome | None:
    """answered: backed claims state every asked attribute of the asked records, from authoritative facts of the
    asked type (and period); a list or count only from a complete list. partial: a backed claim is about such a
    record but does not establish all of that. insufficient: no backed claim is about the records asked for."""
    if req is None:
        return None
    facts = {eid: _facts(item) for eid, item in evidence.items()}
    related, covered = False, set()
    for c in claims:
        if c.status not in ("verified", "cited"):
            continue
        text = c.text.lower()
        for eid, fact in ((eid, f) for eid in c.evidence_ids for f in facts.get(eid, [])):
            if req.kinds and fact.kind != "*" and fact.kind not in req.kinds:
                continue
            if req.names and not any(_mentions(f"{fact.subject} {fact.scope} {fact.text}", n) for n in req.names):
                continue
            if not _about(text, fact, facts[eid]):
                continue
            related = True
            if (req.past and not req.period) or (req.period and req.period not in fact.text) or \
                    (req.collection and not fact.complete):
                continue
            covered |= {a for a in req.attributes if _states(a, fact, text)}
    if req.attributes and covered >= req.attributes:
        return "answered"
    return "partial" if related else "insufficient"


_ATTRIBUTE_PHRASE = {"count": "the number", "quantity": "the figures", "person": "the people", "date": "the dates",
                     "status": "the current status", "relationship": "the connections"}


def describe_requirement(req: QuestionRequirement) -> str:
    """Readable description of what a question requires (attributes, subjects, period)."""
    what = ", ".join(_ATTRIBUTE_PHRASE[a] for a in sorted(req.attributes)) or "the facts asked for"
    of = ", ".join(req.names) or ", ".join(k.replace("_", " ") for k in sorted(req.kinds))
    return f"{what} of {of}" + (" (complete list)" if req.collection else "") + (f" in {req.period.upper()}" if req.period else "")


def stricter(result: Outcome, other: Outcome | None) -> Outcome:
    """The stricter of two outcomes (conflicting is always kept)."""
    if other is None or result == "conflicting":
        return result
    return result if _ORDER[result] <= _ORDER[other] else other


def outcome(coverage: list[Coverage], claims: list[VerifiedClaim]) -> Outcome:
    """Answered, partial, insufficient or conflicting, from need coverage and claim statuses."""
    if any(c.status == "conflicting" for c in claims):
        return "conflicting"
    covered = sum(c.covered for c in coverage)
    if covered and covered == len(coverage):
        return "answered"
    return "partial" if covered else "insufficient"


def default_needs(question: str) -> list[InformationNeed]:
    """A single open need for the whole question, when planning produced none."""
    return [InformationNeed(type="open", subject=question.strip()[:120] or "question")]


def view(authority: str, title: str, content: str, edge_kinds: set[str], source_type: str = "",
         complete: bool = False, edges: tuple[EdgeFact, ...] = ()) -> EvidenceView:
    """An evidence view for sufficiency checks; marks whether it carries causal relationships."""
    return EvidenceView(authority, title, content, bool(edge_kinds & CAUSAL_EDGE_KINDS), source_type, complete, edges)
