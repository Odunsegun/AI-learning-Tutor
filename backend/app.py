import json
import os
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from uuid import uuid4

from dotenv import load_dotenv
from flask import Flask, abort, jsonify, request, send_from_directory
from openai import APIConnectionError, APIStatusError, OpenAI, OpenAIError
from werkzeug.security import safe_join

if __package__:
    from . import ai_service, evidence, storage, catalog, reviewer
else:
    import ai_service
    import evidence
    import storage
    import catalog
    import reviewer

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"
load_dotenv(BASE_DIR.parent / ".env", override=False)
app = Flask(__name__, static_folder=None)
QUESTIONS_FILE = BASE_DIR / "questions.json"
USER_DATA_FILE = BASE_DIR / "user_data.json"
DATABASE = BASE_DIR / "tutor.sqlite3"
client = None


class MissingAIKey(RuntimeError):
    pass


def ai_configured():
    return bool(os.getenv("OPENAI_API_KEY", "").strip())


def get_client():
    global client
    if client is None:
        if not ai_configured():
            raise MissingAIKey()
        client = OpenAI(timeout=30.0, max_retries=0)
    return client


def ai_failure(error):
    # Provider messages may contain credential fragments. Only publish our own text.
    status = error.status_code if isinstance(error, APIStatusError) else None
    web_search = isinstance(error, APIStatusError) and error.request.url.path.rstrip("/").endswith("/responses")
    if isinstance(error, MissingAIKey):
        return "missing_configuration", "Set OPENAI_API_KEY in the root .env or terminal and restart Flask.", 503
    if status == 401:
        return "authentication", "Check the API key used by Flask and restart it after changing the key.", 502
    if status == 429:
        if error.code in ("insufficient_quota", "billing_hard_limit_reached"):
            return "quota", "Check API billing and the available quota for the key's project.", 503
        return "rate_limit", "The API is receiving too many requests. Wait and try again.", 429
    if status in (403, 404) or getattr(error, "code", None) == "model_not_found":
        if web_search:
            return "model_access", "Answer verification needs web search. Check OPENAI_SEARCH_MODEL and the API project's access to that model.", 502
        return "model_access", "Check project permissions and access to the configured OPENAI_MODEL.", 502
    if isinstance(error, APIConnectionError):
        return "network", "Could not reach the API. Check the connection and try again.", 503
    if status == 400:
        if web_search:
            return "invalid_request", "Check that OPENAI_SEARCH_MODEL supports web search in the Responses API.", 502
        return "invalid_request", "Check that OPENAI_MODEL supports the requested Chat Completions parameters.", 502
    return "provider_error", "The AI service could not complete the request. Try again later.", 502


def ai_error_response(error):
    category, message, status = ai_failure(error)
    app.logger.warning("AI request failed (%s)", category)
    return jsonify(category=category, error=message), status


@app.get("/api/ai/status")
def ai_status():
    return jsonify(configured=ai_configured())


@app.post("/api/ai/check")
def ai_check():
    # JSON requires a preflight for cross-origin browser requests to this paid operation.
    if not request.is_json:
        return jsonify(error="Send an empty JSON object to check the AI connection."), 415
    try:
        connected = ai_service.check_connection(get_client())
    except (OpenAIError, MissingAIKey) as error:
        return ai_error_response(error)
    if not connected:
        return jsonify(category="invalid_response", error="The API returned no completion. Try again."), 502
    return jsonify(connected=True)


@app.get("/")
@app.get("/<path:asset>")
def frontend(asset="index.html"):
    joined = safe_join(str(FRONTEND_DIR), asset)
    if joined is None or ":" in asset or Path(asset).suffix.lower() not in {".html", ".js", ".css"}:
        abort(404)
    path = Path(joined).resolve()
    if not path.is_relative_to(FRONTEND_DIR):
        abort(404)
    return send_from_directory(FRONTEND_DIR, path.relative_to(FRONTEND_DIR).as_posix())


def payload(*fields):
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ValueError("A JSON object is required.")
    for field in fields:
        if not isinstance(data.get(field), str) or not data[field].strip():
            raise ValueError(f"{field} must be a non-empty string.")
    return data


@app.errorhandler(ValueError)
def invalid_input(error):
    return jsonify(error=str(error)), 400


def database(*, write=False):
    return storage.transaction(DATABASE, QUESTIONS_FILE, USER_DATA_FILE, write=write)


def browser_id():
    owner = request.headers.get("X-Learner-ID", "").strip()
    if not owner or len(owner) > 128:
        raise ValueError("A browser learner ID is required.")
    return owner


@app.after_request
def private_attempt_responses(response):
    if request.path.startswith(("/api/attempts", "/api/questions")) or request.path == "/api/history":
        response.cache_control.no_store = True
    return response


def only(data, *fields):
    if set(data) - set(fields):
        raise ValueError("Unexpected request fields.")


@app.errorhandler(storage.NotFound)
def not_found(error):
    return jsonify(error=str(error)), 404


@app.errorhandler(storage.Conflict)
def conflict(error):
    return jsonify(error=str(error)), 409


@app.get("/api/topics")
def topics():
    with database() as db:
        rows = db.execute("""SELECT q.topic, COUNT(*) AS count FROM questions q
            JOIN current_versions v ON q.id=v.question_id WHERE v.state IN ('unreviewed','supported')
            GROUP BY q.topic ORDER BY q.topic""")
        return jsonify([dict(row) for row in rows])


@app.post("/api/quizzes")
def create_quiz():
    owner = browser_id()
    data = payload("topic")
    only(data, "source", "topic", "count", "difficulty", "question_id")
    requested = data.get("question_id")
    if "question_id" in data and (not isinstance(requested, str) or not requested or data.get("source","bank") != "bank"):
        raise ValueError("Choose a saved bank question.")
    topic = data["topic"].strip()
    source = data.get("source", "bank")
    count = data.get("count", 5)
    difficulty = data.get("difficulty")
    if type(count) is not int or not 1 <= count <= 50:
        raise ValueError("Count must be an integer from 1 to 50.")
    if difficulty is not None and difficulty not in storage.DIFFICULTIES:
        raise ValueError("Invalid difficulty.")
    if source == "generated":
        if "difficulty" in data and difficulty is None:
            raise ValueError("Invalid difficulty.")
        if len(topic) > 300 or count > 10:
            raise ValueError("Use up to 300 characters and 1 to 10 questions.")
        generated = ai_service.generate(get_client(), topic, count, difficulty or "easy", lookup=bounded_lookup)
        questions = [(str(uuid4()), q) for q in generated]
    elif source != "bank":
        raise ValueError("Choose bank or generated questions.")
    else:
        refresh_due(topic=topic, question_id=requested)
    with database(write=True) as db:
        if source == "bank":
            questions = storage.select_questions(db, owner, topic, count, difficulty, requested)
        return jsonify(storage.save_quiz(db, owner, topic, source, questions)), 201


@app.post("/api/attempts")
def create_attempt():
    owner = browser_id()
    data = payload("quiz_id")
    only(data, "quiz_id")
    refresh_due(quiz_id=data["quiz_id"], owner=owner)
    with database(write=True) as db:
        return jsonify(storage.start_attempt(db, owner, data["quiz_id"])), 201


@app.get("/api/attempts/<attempt_id>")
def get_attempt(attempt_id):
    with database() as db:
        return jsonify(storage.public_attempt(db, storage.lookup_attempt(db, browser_id(), attempt_id)))


@app.put("/api/attempts/<attempt_id>/answers")
def save_draft(attempt_id):
    data = payload()
    only(data, "answers")
    with database(write=True) as db:
        attempt = storage.lookup_attempt(db, browser_id(), attempt_id)
        storage.save_answers(db, attempt, data.get("answers"))
    return "", 204


@app.post("/api/attempts/<attempt_id>/submit")
def submit_attempt(attempt_id):
    if request.get_data():
        only(payload())
    with database(write=True) as db:
        attempt = storage.lookup_attempt(db, browser_id(), attempt_id)
        return jsonify(storage.submit(db, attempt))


def submitted_result(attempt_id):
    with database() as db:
        attempt = storage.lookup_attempt(db, browser_id(), attempt_id)
        if attempt["result"] is None:
            raise storage.Conflict("Submit this attempt to release its result.")
        return storage.stored_result(db, attempt)


@app.get("/api/attempts/<attempt_id>/result")
def get_result(attempt_id):
    return jsonify(submitted_result(attempt_id))


@app.errorhandler(ai_service.InvalidContent)
def invalid_content(error):
    return jsonify(category="invalid_content", error="The AI response was incomplete or invalid. Please retry."), 502


@app.errorhandler(evidence.Unresolved)
def insufficient_support(error):
    reasons = {
        "ambiguous": "A question lacked a single clear answer.",
        "conflicting": "The proposed answer, explanation or evidence disagreed.",
        "insufficient": "There was insufficient evidence for an answer.",
        "budget": "The daily research limit was reached.",
    }
    return jsonify(category="unresolved", reason=error.reason,
                   error=reasons[error.reason] + " Retry or choose saved practice."), 422


app.register_error_handler(MissingAIKey, ai_error_response)
app.register_error_handler(OpenAIError, ai_error_response)

# Single-process local server. Reject duplicate paid requests while one is running.
# SQLite uniqueness also protects the durable record across restarts.
_pending = set()
_pending_lock = Lock()


@contextmanager
def generating(key):
    with _pending_lock:
        if key in _pending:
            raise storage.Conflict("This request is already running. Check back shortly.")
        _pending.add(key)
    try:
        yield
    finally:
        with _pending_lock:
            _pending.discard(key)


@app.get("/api/attempts/<attempt_id>/feedback")
def saved_feedback(attempt_id):
    result = submitted_result(attempt_id)
    with database() as db:
        explanations = dict(db.execute("SELECT item_id, explanation FROM feedback WHERE attempt_id=?", (attempt_id,)))
        for item in result["items"]:
            if item.get("review_notice"):
                explanations.pop(item["id"], None)
        follow_up = storage.follow_up(db, browser_id(), attempt_id)
    return jsonify(explanations=explanations, follow_up=follow_up)


@app.post("/api/attempts/<attempt_id>/feedback")
@app.post("/api/attempts/<attempt_id>/items/<item_id>/explanation")
def explain_mistake(attempt_id, item_id=None):
    if item_id is None:
        data = payload("item_id")
        only(data, "item_id")
        item_id = data["item_id"]
    result = submitted_result(attempt_id)
    if result.get("unchecked"):
        raise storage.Conflict("Coaching is unavailable for this earlier generated quiz.")
    item = next((item for item in result["items"] if item["id"] == item_id), None)
    if item is None:
        raise storage.NotFound("Item not found.")
    if item.get("review_notice"):
        raise storage.Conflict("This answer is excluded from coaching after a content review.")
    if item["outcome"] != "incorrect":
        raise ValueError("Choose an incorrect answer for an explanation.")
    key = (attempt_id, item_id)
    with generating(key):
        with database() as db:
            cached = db.execute("SELECT explanation FROM feedback WHERE attempt_id=? AND item_id=?", key).fetchone()
        if cached:
            return jsonify(explanation=cached["explanation"])
        reply = ai_service.feedback(get_client(), item)
        with database(write=True) as db:
            db.execute("""INSERT INTO feedback(attempt_id,item_id,explanation,model) VALUES (?,?,?,?)
                          ON CONFLICT DO NOTHING""", (*key, reply["explanation"], reply["model"]))
            saved = db.execute("SELECT explanation FROM feedback WHERE attempt_id=? AND item_id=?", key).fetchone()
        return jsonify(explanation=saved["explanation"])


@app.post("/api/attempts/<attempt_id>/follow-up")
def follow_up_quiz(attempt_id):
    data = payload() if request.get_data() else {}
    only(data, "difficulty")
    difficulty = data.get("difficulty", "medium")
    if difficulty not in storage.DIFFICULTIES:
        raise ValueError("Invalid difficulty.")
    owner = browser_id()
    result = submitted_result(attempt_id)
    targets = [c["concept"] for c in storage.missed_concepts(result)[:5]]
    if not targets:
        raise storage.Conflict("This attempt has no tagged incorrect selections. Choose saved practice.")
    with generating((attempt_id, "follow-up")):
        with database() as db:
            saved = storage.follow_up(db, owner, attempt_id)
        if saved:
            return jsonify(saved)
        questions = ai_service.generate(get_client(), result["topic"], 5, difficulty,
                                        targets=targets, excluded=[q["question"] for q in result["items"]],
                                        lookup=bounded_lookup)
        with database(write=True) as db:
            saved = storage.follow_up(db, owner, attempt_id)
            if saved:
                return jsonify(saved)
            quiz = storage.save_quiz(db, owner, result["topic"], "generated",
                                     [(str(uuid4()), q) for q in questions], attempt_id)
            storage.start_attempt(db, owner, quiz["id"])
            return jsonify(storage.follow_up(db, owner, attempt_id)), 201


@app.get("/api/history")
def get_history():
    with database() as db:
        return jsonify(storage.history(db, browser_id()))


def bounded_lookup(client, topic, claims):
    with database(write=True) as db:
        if not catalog.reserve(db):
            raise evidence.Unresolved("budget")
    return evidence.research(client, topic, claims)


def assess(topic, question, *, trigger, previous_sources=()):
    local = reviewer.local_check(topic, question, refresh=trigger in ("expired", "conflicting", "insufficient", "provisional"))
    if local:
        return local
    if evidence.unsafe_text(json.dumps([question.get(k) for k in ("question", "options", "rationale")], ensure_ascii=False)):
        return reviewer.Proposal("insufficient", "Remove instructions, secrets or links from the study text.")
    try:
        provider = get_client()
        with database(write=True) as db:
            if not catalog.reserve(db):
                return reviewer.Proposal("insufficient", "The daily research limit was reached. Try again later.")
        return reviewer.remote_check(provider, topic, question, previous_sources)
    except (MissingAIKey, OpenAIError):
        return reviewer.Proposal("insufficient", "Research is unavailable. Retry when the service is available.")
    except (evidence.Unresolved, ai_service.InvalidContent):
        return reviewer.Proposal("insufficient", "No usable publisher evidence was returned.")


def check_existing(row, trigger, report=None):
    qid, number = row["question_id"], row["version"]
    with database() as db:
        last = catalog.latest(db, qid, number)
        sources = json.loads(last["sources"]) if last else []
    question = json.loads(row["content"])
    expired = row["expires_at"] and row["expires_at"] <= catalog.timestamp()
    recheck = expired or row["state"] in ("conflicting", "provisional", "insufficient")
    proposal = assess(row["topic"], question, trigger="expired" if recheck else trigger, previous_sources=sources)
    with database(write=True) as db:
        return catalog.publish(db, qid, row["topic"], question, proposal, trigger, previous=row, report=report)


def refresh_due(*, topic=None, question_id=None, quiz_id=None, owner=None):
    # At most one recheck per explicit practice action. Never do research on GET or submission.
    with database() as db:
        row = db.execute("""
            SELECT v.* FROM current_versions v
            WHERE v.expires_at<=? AND (
                (v.topic=? AND (v.question_id=? OR ? IS NULL)
                 AND EXISTS (SELECT 1 FROM questions WHERE id=v.question_id))
                OR EXISTS (SELECT 1 FROM quizzes q JOIN quiz_items i ON i.quiz_id=q.id
                    WHERE q.id=? AND q.owner=? AND i.question_id=v.question_id))
            ORDER BY v.expires_at LIMIT 1""",
            (catalog.timestamp(), topic, question_id, question_id, quiz_id, owner)).fetchone()
    if row:
        try:
            with generating(("review", row["question_id"])):
                check_existing(row, "expired" if row["state"] == "supported" else row["state"])
        except storage.Conflict:
            pass  # Concurrent recheck. The selector still excludes expired and unresolved records.


@app.get("/api/questions")
def authored_questions():
    with database() as db:
        rows = db.execute("SELECT * FROM current_versions WHERE author=? ORDER BY created_at DESC", (browser_id(),))
        result = []
        for row in rows:
            q = json.loads(row["content"])
            fields = {k: q.get(k, "") for k in ("question","options","answer","concept","difficulty","rationale")}
            result.append(dict(fields, id=row["question_id"], version=row["version"], topic=row["topic"],
                               source_url=q.get("source_hint", ""), state=row["state"]))
        return jsonify(result)


@app.post("/api/questions")
@app.put("/api/questions/<qid>")
@app.post("/api/add-question")
@app.post("/add-question")
def add_question(qid=None):
    data = payload()
    legacy = request.path.endswith("/add-question")
    topic, q = catalog.validate(data, legacy=legacy, editing=qid is not None)
    owner = browser_id()
    trigger = "create" if qid is None else "edit"
    previous = None
    if qid is not None:
        with database() as db:
            previous = catalog.current(db, qid)
            if not previous or previous["author"] != owner:
                raise storage.NotFound("Authored question not found.")
            if previous["version"] != data["version"]:
                raise storage.Conflict("This version has changed. Reopen the saved question.")
    qid = qid or str(uuid4())
    with generating(("review", qid)):
        proposal = assess(topic, q, trigger=trigger)
        with database(write=True) as db:
            result = catalog.publish(db, qid, topic, q, proposal, trigger, author=owner, previous=previous)
            if result["state"] == "supported":
                result.update(answer=proposal.answer, rationale=proposal.rationale,
                              adjusted=q["answer"] != proposal.answer or q.get("rationale") != proposal.rationale)
    return jsonify(result), 200 if legacy or previous else 201


def reviewed_item(db, owner, attempt_id, item_id):
    attempt = storage.lookup_attempt(db, owner, attempt_id)
    if attempt["result"] is None:
        raise storage.Conflict("Submit this quiz before reviewing an answer.")
    item = db.execute("SELECT * FROM quiz_items WHERE quiz_id=? AND id=?", (attempt["quiz_id"], item_id)).fetchone()
    if not item:
        raise storage.NotFound("Unknown item.")
    number = json.loads(item["study"] or "{}").get("version", 1)
    row = db.execute("SELECT * FROM question_versions WHERE question_id=? AND version=?",
                     (item["question_id"], number)).fetchone()
    if row is None:
        raise storage.Conflict("This historical question has no matching revision.")
    snapshot = catalog.from_snapshot(item)
    content = json.loads(row["content"])
    if any(content[k] != snapshot[k] for k in ("question", "options", "answer")):
        raise storage.Conflict("This historical question has no matching revision.")
    return item, row


@app.get("/api/attempts/<attempt_id>/items/<item_id>/review")
def question_review(attempt_id, item_id):
    with database() as db:
        item, row = reviewed_item(db, browser_id(), attempt_id, item_id)
        qid, number = row["question_id"], row["version"]
        current = catalog.current(db, qid)
        last = catalog.latest(db, qid, number)
        report = db.execute("""SELECT objection FROM evidence_checks WHERE attempt_id=? AND item_id=?
                               AND objection IS NOT NULL ORDER BY id DESC LIMIT 1""", (attempt_id, item_id)).fetchone()
        question = catalog.from_snapshot(item)
        proposal = json.loads(last["proposal"]) if last else {}
        return jsonify(question=item["prompt"], position=item["position"]+1, version=number, state=row["state"],
                       original_answer=question["answer"], rationale=question.get("rationale"),
                       reason=proposal.get("reason"), checked_at=last["checked_at"] if last else None,
                       sources=json.loads(last["sources"]) if last else [],
                       correction=json.loads(current["content"])["answer"] if row["state"]=="corrected"
                            and current["state"]=="supported" and current["version"]==number+1 else None,
                       current=number == current["version"], report=json.loads(report[0]) if report else None)


@app.post("/api/attempts/<attempt_id>/items/<item_id>/reports")
def report_problem(attempt_id, item_id):
    body = payload("reason")
    only(body, "reason", "note")
    if body["reason"] not in ("incorrect", "ambiguous", "none", "unclear"):
        raise ValueError("Choose a supported reason.")
    if not isinstance(body.get("note", ""), str) or len(body.get("note","")) > 500:
        raise ValueError("Keep your note within 500 characters.")
    with database() as db:
        _, row = reviewed_item(db, browser_id(), attempt_id, item_id)
        current = catalog.current(db, row["question_id"])
        if row["version"] != current["version"]:
            raise storage.Conflict("This version has already been replaced.")
    # Objections are stored locally. Their text, proposed answers and links never enter the research prompts.
    with generating(("review", row["question_id"])):
        return jsonify(check_existing(row, "report", (attempt_id, item_id, body)))


if __name__ == "__main__":
    with database():
        pass
    app.run(host="127.0.0.1", port=8000, debug=False, load_dotenv=False)
