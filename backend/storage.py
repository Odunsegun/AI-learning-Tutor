"""Local quiz storage. Each operation owns a connection and one transaction."""
import hashlib
import json
import os
import random
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import NAMESPACE_URL, uuid4, uuid5

if __package__:
    from .evidence import STUDY_NOTES
    from . import catalog
else:
    from evidence import STUDY_NOTES
    import catalog

DIFFICULTIES = catalog.DIFFICULTIES
Conflict = catalog.Conflict
valid_question = catalog.valid_question
insert_question = catalog.insert_question


class NotFound(Exception):
    pass


def backup_json(path, directory):
    raw = path.read_bytes()
    directory.mkdir(exist_ok=True)
    target = directory / f"{path.stem}-{hashlib.sha256(raw).hexdigest()}.json"
    if not target.exists():
        with NamedTemporaryFile(dir=directory, delete=False) as temp:
            temp.write(raw)
        try:
            os.replace(temp.name, target)
        finally:
            Path(temp.name).unlink(missing_ok=True)
    elif target.read_bytes() != raw:
        raise RuntimeError(f"Backup integrity check failed for {path.name}")
    return json.loads(raw)


def import_legacy(db, questions_file, progress_file, backups):
    # Execute the schema inside the existing migration transaction. executescript()
    # can implicitly commit it before the import starts.
    statement = ""
    for line in Path(__file__).with_name("schema.sql").read_text().splitlines():
        statement += line + "\n"
        if sqlite3.complete_statement(statement):
            db.execute(statement)
            statement = ""
    bank = backup_json(questions_file, backups)
    for topic, questions in bank.items():
        for index, question in enumerate(questions):
            if not valid_question(question) or question.get("difficulty") not in DIFFICULTIES:
                raise ValueError(f"Invalid saved question in {topic} at position {index + 1}.")
            question_id = str(uuid5(NAMESPACE_URL, f"insight/bank/{topic}/{index}"))
            insert_question(db, topic, question, question_id)
    if progress_file.exists():
        for owner, topics in backup_json(progress_file, backups).items():
            for topic, stats in topics.items():
                correct, total = stats["correct"], stats["total"]
                if type(correct) is not int or type(total) is not int or not 0 <= correct <= total:
                    raise ValueError("Invalid saved progress. Check the original progress file.")
                db.execute("INSERT INTO legacy_totals VALUES (?, ?, ?, ?)", (owner, topic, correct, total))
    db.execute("PRAGMA user_version = 1")


def upgrade_study_data(db):
    db.execute("ALTER TABLE quiz_items ADD COLUMN study TEXT")
    db.execute("ALTER TABLE quizzes ADD COLUMN source_attempt_id TEXT REFERENCES attempts(id)")
    db.execute("CREATE UNIQUE INDEX follow_up_origin ON quizzes(source_attempt_id)")
    db.execute("""CREATE TABLE feedback (
        attempt_id TEXT NOT NULL REFERENCES attempts(id), item_id TEXT NOT NULL REFERENCES quiz_items(id),
        explanation TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(attempt_id, item_id))""")
    # Match the entire reviewed item. An edited or reordered bank cannot inherit an unrelated note.
    for note in STUDY_NOTES:
        for row in db.execute("SELECT id, content FROM questions WHERE topic=?", (note["topic"],)):
            question = json.loads(row["content"])
            if question == note["original"]:
                question.update(concept=note["concept"], rationale=note["rationale"], source_url=note["source"])
                db.execute("UPDATE questions SET content=? WHERE id=?", (json.dumps(question), row["id"]))
    db.execute("PRAGMA user_version = 2")


@contextmanager
def transaction(path, questions_file, progress_file, *, write=False):
    with closing(sqlite3.connect(path, timeout=10, isolation_level=None)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version < 3:
            with db:
                db.execute("BEGIN IMMEDIATE")
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version == 0:
                    import_legacy(db, questions_file, progress_file, path.parent / "legacy-backups")
                    version = 1
                if version == 1:
                    upgrade_study_data(db)
                    version = 2
                if version == 2:
                    catalog.migrate(db)
                    version = 3
        if version != 3:
            raise RuntimeError("Unsupported tutor database version.")
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db


def select_questions(db, owner, topic, count, difficulty, question_id=None):
    if difficulty is None:
        totals = db.execute("""
            SELECT SUM(correct), SUM(total) FROM (
                SELECT correct, total FROM legacy_totals WHERE owner=? AND topic=?
                UNION ALL
                SELECT json_extract(j.value,'$.outcome')='correct', 1
                FROM attempts a JOIN quizzes q ON q.id=a.quiz_id
                JOIN json_each(a.result,'$.items') j
                LEFT JOIN item_status s ON s.id=json_extract(j.value,'$.id')
                WHERE q.owner=? AND q.topic=? AND a.result IS NOT NULL
                  AND (s.state IS NULL OR s.state IN ('supported','unreviewed'))
                  AND json_extract(j.value,'$.outcome')!='withheld'
            )
        """, (owner, topic, owner, topic)).fetchone()
        accuracy = (totals[0] or 0) / (totals[1] or 1)
        difficulty = "hard" if accuracy >= .8 else "medium" if accuracy >= .5 else "easy"
    rows = db.execute("""
        SELECT q.id, v.content, v.version, v.state FROM questions q JOIN current_versions v ON q.id=v.question_id
        WHERE q.topic=? AND (q.id=? OR ? IS NULL) AND v.state IN ('supported','unreviewed')
          AND (v.expires_at IS NULL OR julianday(v.expires_at)>julianday('now'))
        ORDER BY q.difficulty=? DESC, random()""", (topic, question_id, question_id, difficulty)).fetchall()
    if not rows:
        raise NotFound("This topic has no saved questions.")
    selected = rows[:count]
    random.shuffle(selected)
    return [catalog.for_practice(db, row) for row in selected]


def save_quiz(db, owner, topic, source, questions, source_attempt_id=None):
    if source == "generated" and any(q.get("evidence", {}).get("state") != "supported" for _, q in questions):
        raise Conflict("Generated questions need answer checks before use.")
    quiz_id = str(uuid4())
    db.execute("INSERT INTO quizzes(id,owner,topic,source,source_attempt_id) VALUES (?, ?, ?, ?, ?)",
               (quiz_id, owner, topic, source, source_attempt_id))
    for position, (question_id, question) in enumerate(questions):
        if source == "generated":
            catalog.register(db, question_id, topic, question)
        options = [{"id": str(uuid4()), "text": label} for label in question["options"]]
        key = next(option["id"] for option in options if option["text"] == question["answer"])
        study = {k: question[k] for k in ("concept", "difficulty", "source_url", "evidence", "model",
                                         "version", "review_state") if k in question}
        db.execute("INSERT INTO quiz_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   (str(uuid4()), quiz_id, position, question_id, question["question"],
                    json.dumps(options), key, question.get("rationale"), json.dumps(study)))
    return {"id": quiz_id, "topic": topic, "source": source, "count": len(questions)}


def start_attempt(db, owner, quiz_id):
    if not db.execute("SELECT 1 FROM quizzes WHERE id=? AND owner=?", (quiz_id, owner)).fetchone():
        raise NotFound("Quiz not found.")
    if db.execute("""SELECT 1 FROM item_status s JOIN quiz_items i ON i.id=s.id WHERE i.quiz_id=?
                  AND (s.state NOT IN ('unreviewed','supported') OR julianday(s.expires_at)<=julianday('now'))""",
                  (quiz_id,)).fetchone():
        raise Conflict("This saved quiz needs an updated question. Choose fresh practice.")
    attempt_id = str(uuid4())
    db.execute("INSERT INTO attempts(id, quiz_id) VALUES (?, ?)", (attempt_id, quiz_id))
    return public_attempt(db, lookup_attempt(db, owner, attempt_id))


def lookup_attempt(db, owner, attempt_id):
    attempt = db.execute("""
        SELECT a.*, q.topic, q.source, q.source_attempt_id,
               q.source='generated' AND EXISTS (
                   SELECT 1 FROM quiz_items i WHERE i.quiz_id=q.id AND i.study IS NULL
               ) AS unchecked
        FROM attempts a JOIN quizzes q ON q.id=a.quiz_id
        WHERE a.id=? AND q.owner=?
    """, (attempt_id, owner)).fetchone()
    if attempt is None:
        raise NotFound("Attempt not found.")
    if attempt["unchecked"] and attempt["result"] is None:
        raise Conflict("This earlier generated set predates answer checks. Create a new quiz to practise.")
    return attempt


def item_rows(db, attempt):
    return db.execute("""
        SELECT i.*, d.selected_option_id, COALESCE(d.flagged, 0) AS flagged
        FROM quiz_items i LEFT JOIN drafts d ON d.item_id=i.id AND d.attempt_id=?
        WHERE i.quiz_id=? ORDER BY i.position
    """, (attempt["id"], attempt["quiz_id"])).fetchall()


def public_item(row):
    return {"id": row["id"], "question": row["prompt"], "options": json.loads(row["options"]),
            "selected_option_id": row["selected_option_id"], "flagged": bool(row["flagged"])}


def public_attempt(db, attempt):
    return {"id": attempt["id"], "quiz_id": attempt["quiz_id"], "topic": attempt["topic"],
            "source_attempt_id": attempt["source_attempt_id"],
            "source": attempt["source"], "status": "submitted" if attempt["result"] else "in_progress",
            "items": [public_item(row) for row in item_rows(db, attempt)]}


def save_answers(db, attempt, changes):
    if attempt["result"] is not None:
        raise Conflict("This attempt has already been submitted.")
    if not isinstance(changes, list) or not changes:
        raise ValueError("Supply a non-empty answers list.")
    items = {row["id"]: row for row in item_rows(db, attempt)}
    seen = set()
    for change in changes:
        if (not isinstance(change, dict) or set(change) - {"item_id", "selected_option_id", "flagged"}
                or not isinstance(change.get("item_id"), str) or len(change) < 2):
            raise ValueError("Supply an item_id and a selection or flag.")
        item_id = change["item_id"]
        if item_id not in items or item_id in seen:
            raise ValueError("Unknown or repeated quiz item.")
        seen.add(item_id)
        row = items[item_id]
        selected = change.get("selected_option_id", row["selected_option_id"])
        if selected is not None and selected not in [o["id"] for o in json.loads(row["options"])]:
            raise ValueError("Selected option does not belong to this item.")
        flagged = change.get("flagged", bool(row["flagged"]))
        if not isinstance(flagged, bool):
            raise ValueError("Flagged must be a boolean.")
        db.execute("""
            INSERT INTO drafts VALUES (?, ?, ?, ?)
            ON CONFLICT(attempt_id, item_id) DO UPDATE SET
                selected_option_id=excluded.selected_option_id, flagged=excluded.flagged
        """, (attempt["id"], item_id, selected, flagged))


def stored_result(db, attempt):
    result = json.loads(attempt["result"])
    # Keep v1 scores intact, but don't endorse or coach from unchecked generated keys.
    if attempt["unchecked"]:
        result.update(source="generated", unchecked=True)
        for item in result["items"]:
            item.pop("correct_option_id", None)
            item.pop("rationale", None)
    # Annotate a copy. The original result and every submitted selection stay immutable.
    invalid = dict(db.execute("""SELECT s.id,s.state FROM item_status s JOIN quiz_items i ON i.id=s.id
        WHERE i.quiz_id=? AND s.state NOT IN ('supported','unreviewed')""", (attempt["quiz_id"],)))
    if invalid:
        for item in result["items"]:
            if item.get("id") in invalid:
                item["review_notice"] = invalid[item["id"]]
        result["missed_concepts"] = missed_concepts(result)
    return result


def submit(db, attempt):
    if attempt["result"] is not None:
        return stored_result(db, attempt)
    result = {"attempt_id": attempt["id"], "topic": attempt["topic"], "correct": 0,
              "source": attempt["source"], "source_attempt_id": attempt["source_attempt_id"],
              "incorrect": 0, "unanswered": 0, "items": []}
    states = dict(db.execute("""SELECT s.id,s.state FROM item_status s JOIN quiz_items i ON i.id=s.id
                               WHERE i.quiz_id=?""", (attempt["quiz_id"],)))
    for row in item_rows(db, attempt):
        item = public_item(row)
        state = states.get(row["id"])
        if state and state not in ("supported", "unreviewed"):
            result["withheld"] = result.get("withheld", 0) + 1
            item.update(outcome="withheld", review_notice=state)
            result["items"].append(item)
            continue
        selected = row["selected_option_id"]
        outcome = "unanswered" if selected is None else "incorrect"
        if selected == row["correct_option_id"]:
            outcome = "correct"
        result[outcome] += 1
        item.update(outcome=outcome, correct_option_id=row["correct_option_id"], rationale=row["rationale"])
        item.update(json.loads(row["study"] or "{}"))
        result["items"].append(item)
    result["total"] = len(result["items"]) - result.get("withheld", 0)
    result["missed_concepts"] = missed_concepts(result)
    db.execute("UPDATE attempts SET submitted_at=CURRENT_TIMESTAMP, result=? WHERE id=?",
               (json.dumps(result), attempt["id"]))
    return result


def missed_concepts(result):
    counts = {}
    for item in result["items"]:
        concept = item.get("concept")
        if concept and not item.get("review_notice") and item["outcome"] in ("correct", "incorrect"):
            row = counts.setdefault(concept, {"concept": concept, "missed": 0, "answered": 0})
            row["answered"] += 1
            row["missed"] += int(item["outcome"] == "incorrect")
    return sorted((row for row in counts.values() if row["missed"]),
                  key=lambda row: (-row["missed"], row["concept"]))


def follow_up(db, owner, attempt_id):
    row = db.execute("""
        SELECT q.id, q.topic, q.source, q.source_attempt_id,
               (SELECT COUNT(*) FROM quiz_items WHERE quiz_id=q.id) AS count,
               a.id AS attempt_id, a.submitted_at IS NOT NULL AS completed
        FROM quizzes q LEFT JOIN attempts a ON a.quiz_id=q.id
        WHERE q.owner=? AND q.source_attempt_id=? ORDER BY a.rowid DESC LIMIT 1
    """, (owner, attempt_id)).fetchone()
    return dict(row) if row else None


def history(db, owner):
    rows = db.execute("""
        SELECT a.id, a.quiz_id, q.topic, q.source, q.source_attempt_id, a.started_at, a.submitted_at,
               q.source='generated' AND EXISTS (
                   SELECT 1 FROM quiz_items i WHERE i.quiz_id=q.id AND i.study IS NULL
               ) AS unchecked,
               CASE WHEN a.result IS NULL THEN 'in_progress' ELSE 'submitted' END AS status,
               json_extract(a.result, '$.correct') AS correct,
               COALESCE(json_extract(a.result,'$.total'),(SELECT COUNT(*) FROM quiz_items WHERE quiz_id=q.id)) AS total,
               (SELECT COUNT(selected_option_id) FROM drafts WHERE attempt_id=a.id) AS answered
        FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE q.owner=?
        ORDER BY a.started_at DESC, a.rowid DESC
    """, (owner,))
    return [dict(row) for row in rows]
