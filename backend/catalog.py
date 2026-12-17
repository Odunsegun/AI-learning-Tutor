"""SQLite publication policy and immutable content history. No network calls."""
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re

if __package__:
    from . import ai_service, evidence, reviewer
else:
    import ai_service
    import evidence
    import reviewer


DEMO = json.loads(Path(__file__).with_name("content_review.json").read_bytes())
DIFFICULTIES = ("easy", "medium", "hard")


class Conflict(Exception):
    pass


def valid_question(q):
    return (isinstance(q, dict)
            and isinstance(q.get("question"), str) and bool(q["question"].strip())
            and isinstance(q.get("options"), list) and len(q["options"]) == 4
            and all(isinstance(o, str) and o.strip() for o in q["options"])
            and len(set(q["options"])) == 4 and q.get("answer") in q["options"])


def insert_question(db, topic, question, question_id):
    db.execute("INSERT INTO questions VALUES (?, ?, ?, ?)",
               (question_id, topic, question["difficulty"], json.dumps(question)))


def timestamp(**delta):
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat(timespec="seconds")


def migrate(db):
    db.execute("""CREATE TABLE question_versions (
        question_id TEXT, version INTEGER, topic TEXT NOT NULL, content TEXT NOT NULL,
        author TEXT, state TEXT NOT NULL, expires_at TEXT, created_at TEXT NOT NULL,
        PRIMARY KEY(question_id, version))""")
    db.execute("""CREATE TRIGGER preserve_version BEFORE UPDATE OF content,topic,version,question_id,author
        ON question_versions BEGIN SELECT RAISE(ABORT,'Create a new question version'); END""")
    db.execute("""CREATE VIEW current_versions AS SELECT * FROM question_versions v WHERE version=(
        SELECT MAX(version) FROM question_versions WHERE question_id=v.question_id)""")
    db.execute("""CREATE TABLE evidence_checks (
        id INTEGER PRIMARY KEY, question_id TEXT, version INTEGER, trigger TEXT, state TEXT,
        proposal TEXT NOT NULL, sources TEXT NOT NULL, policy TEXT NOT NULL, checked_at TEXT NOT NULL,
        replacement INTEGER, attempt_id TEXT, item_id TEXT, objection TEXT,
        FOREIGN KEY(question_id,version) REFERENCES question_versions(question_id,version))""")
    db.execute("CREATE INDEX check_history ON evidence_checks(question_id,version,id)")
    db.execute("""CREATE TABLE research_budget (id INTEGER PRIMARY KEY, reserved_at TEXT NOT NULL)""")
    db.execute("""CREATE VIEW item_status AS
        SELECT i.id, i.question_id, v.version, v.state, v.expires_at
        FROM quiz_items i JOIN question_versions v ON v.question_id=i.question_id
        AND v.version=COALESCE(json_extract(i.study,'$.version'),1)""")
    for row in db.execute("SELECT * FROM questions"):
        q = json.loads(row["content"])
        register(db, row["id"], row["topic"], q, imported=True)
    for row in db.execute("""SELECT i.*, q.topic FROM quiz_items i JOIN quizzes q ON q.id=i.quiz_id
                             WHERE q.source='generated' AND i.study IS NOT NULL"""):
        register(db, row["question_id"], row["topic"], from_snapshot(row))
    db.execute("PRAGMA user_version = 3")


def from_snapshot(row):
    options = json.loads(row["options"])
    return dict(json.loads(row["study"] or "{}"), question=row["prompt"], rationale=row["rationale"],
                options=[o["text"] for o in options],
                answer=next(o["text"] for o in options if o["id"] == row["correct_option_id"]))


def version(db, qid, number, topic, q, author, state, expires=None):
    db.execute("INSERT INTO question_versions VALUES (?,?,?,?,?,?,?,?)",
               (qid, number, topic, json.dumps(q), author, state, expires, timestamp()))


def record(db, qid, number, trigger, proposal, state, replacement=None, report=None):
    data = asdict(proposal)
    sources = data.pop("sources")
    attempt, item, objection = report or (None, None, None)
    db.execute("""INSERT INTO evidence_checks
        (question_id,version,trigger,state,proposal,sources,policy,checked_at,replacement,attempt_id,item_id,objection)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (qid, number, trigger, state, json.dumps(data), json.dumps(sources), reviewer.PROMPT_VERSION,
         timestamp(), replacement, attempt, item, json.dumps(objection) if objection else None))


def register(db, qid, topic, q, imported=False):
    source = q.get("evidence")
    proposal = None
    withheld = DEMO["withheld"]
    if (imported and topic == DEMO["topic"] and q["question"] == withheld["question"]
            and q["answer"] == withheld["answer"]):
        p = reviewer.Proposal(withheld["state"], withheld["reason"], sources=withheld["sources"])
        version(db, qid, 1, topic, q, None, p.state)
        record(db, qid, 1, "demo_review", p, p.state)
        return
    if imported:
        if any(q.get("concept") == n["concept"] and topic == n["topic"]
               and all(q.get(k) == v for k, v in n["original"].items()) for n in evidence.STUDY_NOTES):
            proposal = reviewer.local_check(topic, q)
        else:
            # A legacy calculation can predate checks. Queue contradictions before its next use.
            check = reviewer.local_check(topic, q)
            if check and (check.state != "supported" or check.answer != q["answer"]
                          or (q.get("rationale") and check.rationale != q["rationale"])):
                version(db, qid, 1, topic, q, None, "inconsistent", timestamp())
                record(db, qid, 1, "import_check", check, "inconsistent")
                return
    elif source:
        proposal = reviewer.Proposal("supported", source["basis"], q["answer"], q.get("rationale"),
                                     [source], q.get("model", "local"))
    state = "supported" if proposal else "unreviewed"
    expires = None
    if proposal and proposal.sources[0]["kind"] != "calculation":
        retrieved = proposal.sources[0].get("retrieved_at")
        expires = ((datetime.fromisoformat(retrieved) + timedelta(days=30)).isoformat()
                   if retrieved else timestamp(days=180))
    version(db, qid, 1, topic, q, None, state, expires)
    if proposal:
        trigger = "study_note" if imported else "generation"
        if imported and topic == DEMO["topic"] and any(c["expected"] == q["answer"] for c in DEMO["cases"]):
            trigger = "demo_review"
        record(db, qid, 1, trigger, proposal, state, 1)


def validate(data, *, legacy=False, editing=False):
    fields = {"topic", "question", "options", "answer", "difficulty", "concept", "rationale", "source_url"}
    if editing:
        fields.add("version")
        if type(data.get("version")) is not int or data["version"] < 1:
            raise ValueError("Select the saved version to edit.")
    if set(data) - fields:
        raise ValueError("Unsupported question metadata.")

    def clean(value, field, limit):
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or re.search(r"[\x00-\x08\x0b-\x1f]", value)):
            raise ValueError(f"Enter {field} using up to {limit} characters.")
        return value.strip()

    topic = clean(data.get("topic"), "a topic", 100)
    options = data.get("options")
    if not isinstance(options, list) or len(options) != 4:
        raise ValueError("Provide four options.")
    options = [clean(o, "each option", 200) for o in options]
    q = dict(question=clean(data.get("question"), "a question", 450), options=options,
             answer=clean(data.get("answer"), "a correct option", 200), difficulty=data.get("difficulty"))
    if (not valid_question(q) or len(set(map(ai_service.normalized, options))) != 4
            or q["difficulty"] not in DIFFICULTIES):
        raise ValueError("Use distinct options, one matching answer and a supported difficulty.")
    for key, limit in (("concept", 70), ("rationale", 500)):
        if not legacy or key in data:
            q[key] = clean(data.get(key), "a " + key, limit)
    url = data.get("source_url")
    if url not in ("", None):
        if not evidence.approved_url(url, evidence.approved_domains(topic)):
            raise ValueError("Use an approved HTTPS publisher for the topic or leave the source blank.")
        q["source_hint"] = url
    return topic, q


def reserve(db):
    # A reservation survives provider failure, concurrent requests and process restarts.
    used = db.execute("SELECT COUNT(*) FROM research_budget WHERE reserved_at>?", (timestamp(hours=-24),)).fetchone()[0]
    if used >= 12:
        return False
    db.execute("INSERT INTO research_budget(reserved_at) VALUES (?)", (timestamp(),))
    return True


def current(db, qid):
    return db.execute("SELECT * FROM current_versions WHERE question_id=?", (qid,)).fetchone()


def latest(db, qid, number):
    return db.execute("""SELECT * FROM evidence_checks WHERE question_id=? AND
                      ((version=? AND trigger!='edit') OR replacement=?)
                      ORDER BY id DESC LIMIT 1""", (qid, number, number)).fetchone()


def decision(topic, q, p, prior=None):
    if p.state != "supported":
        return p.state
    if p.answer not in q["options"] or not p.rationale or not p.sources:
        return "insufficient"
    if p.model == "local" and p.sources[0]["kind"] in ("calculation", "curated"):
        return "supported"
    sites = evidence.approved_domains(topic)
    approved = {".".join(domain.split(".")[-2:]) for domain in sites for s in p.sources
                if s.get("used") and s.get("kind") == "web" and evidence.approved_url(s.get("url"), [domain])}
    if not approved:
        return "insufficient"
    changed = p.answer != q["answer"] or (q.get("rationale") and q["rationale"] != p.rationale)
    if prior and prior["question"] == q["question"] and set(prior["options"]) == set(q["options"]):
        changed = changed or p.answer != prior["answer"]
    if evidence.sensitive(topic, q["question"]) or (changed and len(approved) < 2):
        return "provisional"
    return "supported"


def publish(db, qid, topic, q, p, trigger, *, author=None, previous=None, report=None):
    """Compare versions in the caller's write transaction before changing the current record."""
    existing = current(db, qid)
    if (existing and (not previous or dict(existing) != dict(previous))) or (previous and not existing):
        raise Conflict("This question changed. Reload before retrying.")
    prior = previous["version"] if previous else 0
    state = decision(topic, q, p, json.loads(previous["content"]) if previous else None)
    checking = trigger not in ("create", "edit")
    if previous:
        author = previous["author"]
    expires = timestamp(hours=12)
    corrected = False
    updated = q
    if state == "supported":
        basis = next(s for s in p.sources if s.get("used", True))
        expires = None if basis["kind"] == "calculation" else timestamp(days=30 if basis["kind"] == "web" else 180)
        corrected = p.answer != q["answer"] or bool(q.get("rationale") and p.rationale != q["rationale"])
        updated = dict(q, answer=p.answer, rationale=p.rationale, source_url=basis.get("url"),
                       evidence=dict(basis, state="supported"))
    replace = not checking or corrected
    number = prior + int(replace)
    if replace:
        if previous:
            old = json.loads(previous["content"])
            same = old["question"] == q["question"] and set(old["options"]) == set(q["options"])
            if checking or (same and state == "supported" and old["answer"] != updated["answer"]):
                db.execute("UPDATE question_versions SET state='corrected' WHERE question_id=? AND version=?",
                           (qid, prior))
        version(db, qid, number, topic, updated, author, state, expires)
        if trigger == "create":
            insert_question(db, topic, updated, qid)
        else:
            db.execute("UPDATE questions SET topic=?,difficulty=?,content=? WHERE id=?",
                       (topic, updated["difficulty"], json.dumps(updated), qid))
    else:
        db.execute("UPDATE question_versions SET state=?,expires_at=? WHERE question_id=? AND version=?",
                   (state, expires, qid, number))
    record(db, qid, prior or number, trigger, p, state, number if replace else None, report)
    return {"id": qid, "version": number, "state": state, "reason": p.reason}


def for_practice(db, row):
    """Use refreshed sources only for future quizzes. Existing snapshots never change."""
    q = dict(json.loads(row["content"]), version=row["version"], review_state=row["state"])
    check = latest(db, row["id"], row["version"])
    if check and check["state"] == "supported" and check["trigger"] not in ("study_note", "demo_review"):
        sources = json.loads(check["sources"])
        source = next((s for s in sources if s.get("used", True)), None)
        if source:
            q.update(source_url=source.get("url"), evidence=dict(source, state="supported"),
                     rationale=json.loads(check["proposal"])["rationale"])
    return row["id"], q
