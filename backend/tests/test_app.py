from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3
from contextlib import closing
from threading import Barrier
import os
import re
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as tutor
if __package__:
    from .learning_fixtures import batch, reply, review
else:
    from learning_fixtures import batch, reply, review


class TutorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.question = dict(question="2 + 2?", options=["1", "2", "3", "4"], answer="4", difficulty="easy")
        (self.root / "questions.json").write_text(json.dumps({"math": [self.question]}), encoding="utf-8")
        for name, value in [("DATABASE", self.root / "tutor.sqlite3"), ("QUESTIONS_FILE", self.root / "questions.json"), ("USER_DATA_FILE", self.root / "user_data.json"), ("client", None)]:
            patcher = patch.object(tutor, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.http = tutor.app.test_client()
        self.http.environ_base["HTTP_X_LEARNER_ID"] = "browser-a"

    def start(self, topic="math"):
        quiz = self.http.post("/api/quizzes", json={"topic": topic})
        self.assertEqual(quiz.status_code, 201)
        response = self.http.post("/api/attempts", json={"quiz_id": quiz.json["id"]})
        self.assertEqual(response.status_code, 201)
        return response.json

    def save(self, attempt, changes):
        return self.http.put(f"/api/attempts/{attempt['id']}/answers", json={"answers": changes})

    def submit(self, attempt):
        return self.http.post(f"/api/attempts/{attempt['id']}/submit", json={})

    def generate(self):
        return self.http.post("/api/quizzes", json={"topic": "math", "source": "generated"})


    def response(self, content, finish="stop", refusal=None):
        return SimpleNamespace(model="test-model", choices=[SimpleNamespace(finish_reason=finish, message=SimpleNamespace(content=content, refusal=refusal))])

    def test_saved_quiz_and_score_without_key(self):
        with patch.object(tutor, "get_client", side_effect=AssertionError("AI called during grading")):
            for label, expected in [("4", 1), ("3", 0)]:
                attempt = self.start()
                item = attempt["items"][0]
                selection = next(o["id"] for o in item["options"] if o["text"] == label)
                self.assertEqual(self.save(attempt, [{"item_id": item["id"], "selected_option_id": selection}]).status_code, 204)
                result = self.submit(attempt)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json["correct"], expected)
        self.assertFalse(tutor.USER_DATA_FILE.exists())
        self.assertEqual(len(self.http.get("/api/history").json), 2)

    def test_generation_without_key(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": ""}):
            self.assertEqual(self.generate().status_code, 503)

    def test_client_initializes_from_environment(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}), patch.object(tutor, "OpenAI") as constructor:
            self.assertIs(tutor.get_client(), constructor.return_value)
            tutor.get_client()
            constructor.assert_called_once()

    def test_configuration_status_never_contacts_provider(self):
        with patch.object(tutor, "OpenAI") as constructor:
            for key, configured in [(" ", False), ("test-only", True)]:
                with patch.dict(os.environ, {"OPENAI_API_KEY": key}):
                    self.assertEqual(self.http.get("/api/ai/status").json, {"configured": configured})
            with patch.dict(os.environ, {"OPENAI_API_KEY": ""}):
                result = self.http.post("/api/ai/check", json={})
                self.assertEqual((result.status_code, result.json["category"]), (503, "missing_configuration"))
            self.assertEqual(self.http.post("/api/ai/check").status_code, 415)
            constructor.assert_not_called()

    def test_connection_check_uses_bounded_request_and_safe_errors(self):
        cases = [
            (200, None, None, 200),
            (401, "invalid_api_key", "authentication", 502),
            (403, "permission_denied", "model_access", 502),
            (404, "model_not_found", "model_access", 502),
            (429, "insufficient_quota", "quota", 503),
            (429, "rate_limit_exceeded", "rate_limit", 429),
            (400, "unsupported_parameter", "invalid_request", 502),
            (500, "server_error", "provider_error", 502),
            (None, None, "network", 503),
        ]
        for upstream, code, category, expected in cases:
            with self.subTest(category=category):
                def respond(request):
                    body = json.loads(request.content)
                    self.assertEqual(body["model"], "configured-model")
                    self.assertEqual(body["max_completion_tokens"], 8)
                    self.assertEqual(request.extensions["timeout"]["read"], 10)
                    if upstream is None:
                        raise httpx.ReadTimeout("private diagnostic", request=request)
                    if upstream == 200:
                        return httpx.Response(200, json={"choices": [
                            {"finish_reason": "stop", "index": 0, "message": {"role": "assistant", "content": "OK"}}
                        ]})
                    return httpx.Response(upstream, json={"error": {"message": "private diagnostic", "code": code}})

                handler = Mock(side_effect=respond)
                with httpx.Client(transport=httpx.MockTransport(handler)) as client:
                    tutor.client = tutor.OpenAI(api_key="test-only", http_client=client)
                    with patch.dict(os.environ, {"OPENAI_MODEL": "configured-model"}):
                        result = self.http.post("/api/ai/check", json={})
                handler.assert_called_once()
                self.assertEqual(result.status_code, expected)
                if category:
                    self.assertEqual(result.json["category"], category)
                    self.assertNotIn("private diagnostic", result.get_data(as_text=True))
                else:
                    self.assertEqual(result.json, {"connected": True})

    def test_frontend_and_api_share_origin(self):
        for path in ("/", "/shared/quiz.js", "/teacher.html", "/Cybersecurity/Entra/entra.html"):
            with self.http.get(path) as response:
                self.assertEqual(response.status_code, 200, path)
        for path in ("/.env", "/backend/app.py", "/backend/questions.json", "/%2e%2e/README.md",
                     "/backend/tutor.sqlite3", "/backend/legacy-backups/questions.json",
                     "/.env.example", "/.git/config", "/backend/study_notes.json", "/backend/user_data.json",
                     "/backend/schema.sql", "/backend/content_review.json", "/tests/workspace.browser.cjs",
                     "/shared/%2e%2e/%2e%2e/backend/app.py", "/shared/..%5C..%5C.env"):
            self.assertEqual(self.http.get(path).status_code, 404, path)
        response = self.http.get("/api/topics", headers={"Origin": "https://example.test"})
        self.assertEqual(response.json, [{"topic": "math", "count": 1}])
        self.assertNotIn("Access-Control-Allow-Origin", response.headers)

    def test_static_allowlist_and_frontend_credentials(self):
        # Never include matched text in a test failure or CI log.
        secrets = re.compile(rb"sk-[\w-]{16,}|OPENAI_API_KEY\s*[:=]|Bearer\s+[\w.-]{16,}|"
                             rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[A-Z0-9]{16}|gh[pousr]_[\w]{30,}", re.I)
        for file in tutor.FRONTEND_DIR.rglob("*"):
            if not file.is_file():
                continue
            url = "/" + file.relative_to(tutor.FRONTEND_DIR).as_posix()
            raw = file.read_bytes()
            if secrets.search(raw):
                self.fail(f"Possible credential in {url}")
            with self.http.get(url) as response:
                if file.suffix.lower() in {".css", ".html", ".js"}:
                    self.assertEqual(response.status_code, 200, url)
                    self.assertTrue(response.data == raw, url)
                else:
                    self.assertEqual(response.status_code, 404, url)

    def test_provider_diagnostics_stay_out_of_responses_and_logs(self):
        canary = "private-provider-value-" + os.urandom(12).hex()
        upstream = httpx.Response(401, request=httpx.Request("POST","https://example.test"))
        failure = tutor.APIStatusError("Invalid credential " + canary, response=upstream, body={"message":canary})
        with patch.object(tutor, "get_client", side_effect=failure), self.assertLogs(tutor.app.logger) as logs:
            responses = [self.http.post("/api/ai/check", json={}), self.generate()]
        for response in responses:
            self.assertEqual(response.status_code, 502)
            self.assertEqual(response.json["category"], "authentication")
            self.assertNotIn(canary, response.get_data(as_text=True))
        self.assertEqual(len(logs.records), 2)
        self.assertFalse(any(canary in line for line in logs.output))

    def test_generation_validates_responses(self):
        tutor.client = Mock()
        create = tutor.client.chat.completions.create
        create.side_effect = [reply({"questions": batch(difficulty="easy")}), review()]
        quiz = self.generate().json
        self.assertEqual(quiz["count"], 5)
        attempt = self.http.post("/api/attempts", json={"quiz_id": quiz["id"]}).json
        self.assertEqual(attempt["source"], "generated")
        self.assertEqual(len(attempt["items"]), 5)
        self.assertNotIn("correct_option_id", attempt["items"][0])
        self.assertTrue(create.call_args.kwargs["response_format"]["json_schema"]["strict"])
        create.side_effect = None
        for response in [self.response("```json"), self.response('{}'), self.response('[]'), self.response(None, refusal="No"), self.response('{}', finish="length"), self.response(json.dumps({"questions": [dict(self.question, answer="wrong")] * 5}))]:
            create.return_value = response
            self.assertEqual(self.generate().status_code, 502)

    def test_explanation_uses_client(self):
        tutor.client = Mock()
        text = "You chose 1. Counting two pairs gives 4."
        tutor.client.chat.completions.create.return_value = self.response(json.dumps(
            {"selected": "1", "correct": "4", "explanation": text}))
        attempt = self.start()
        item = attempt["items"][0]
        self.save(attempt, [{"item_id": item["id"], "selected_option_id": item["options"][0]["id"]}])
        path = f"/api/attempts/{attempt['id']}/items/{item['id']}/explanation"
        self.assertEqual(self.http.post(path).status_code, 409)
        self.submit(attempt)
        tutor.client.chat.completions.create.assert_not_called()
        self.assertEqual(self.http.post(path).json["explanation"], text)

    def test_invalid_requests_and_teacher_write(self):
        for endpoint in ["/api/quizzes", "/api/attempts", "/add-question"]:
            for value in [[], {}, {"topic": 42}]:
                self.assertEqual(self.http.post(endpoint, json=value).status_code, 400)
        original = tutor.QUESTIONS_FILE.read_bytes()
        result = self.http.post("/add-question", json=dict(self.question, topic="science"))
        self.assertEqual(result.status_code, 200)
        self.assertEqual(len(self.start("science")["items"]), 1)
        self.assertEqual(tutor.QUESTIONS_FILE.read_bytes(), original)
        self.assertEqual(self.http.post("/add-question", json=dict(self.question, topic="science", answer="missing")).status_code, 400)


    def test_migration_preserves_sources_ids_backups_and_only_legacy_totals(self):
        tutor.USER_DATA_FILE.write_text(json.dumps({"browser-a": {"math": {"correct": 3, "total": 7}}}))
        originals = [path.read_bytes() for path in (tutor.QUESTIONS_FILE, tutor.USER_DATA_FILE)]
        with tutor.database() as db:
            bank_id = db.execute("SELECT id FROM questions").fetchone()[0]
        self.assertEqual(self.http.get("/api/history").json, [])
        attempt = self.start()
        self.submit(attempt)
        for _ in range(2):
            with tutor.database() as db:
                self.assertEqual([r["id"] for r in db.execute("SELECT id FROM questions")], [bank_id])
                self.assertEqual(tuple(db.execute("SELECT * FROM legacy_totals").fetchone()),
                                 ("browser-a", "math", 3, 7))
                self.assertEqual(db.execute("SELECT count(*) FROM attempts").fetchone()[0], 1)
        self.assertCountEqual([p.read_bytes() for p in (self.root/"legacy-backups").iterdir()], originals)
        self.assertEqual([p.read_bytes() for p in (tutor.QUESTIONS_FILE, tutor.USER_DATA_FILE)], originals)

    def test_failed_import_can_resume_without_partial_data(self):
        tutor.USER_DATA_FILE.write_text('{"browser-a":{"math":{"correct":4,"total":2}}}')
        with self.assertRaises(ValueError):
            with tutor.database():
                pass
        with closing(sqlite3.connect(tutor.DATABASE)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM sqlite_master").fetchone()[0], 0)
        tutor.USER_DATA_FILE.write_text("{}")
        self.assertEqual(len(self.start()["items"]), 1)

    def test_draft_privacy_validation_resume_and_snapshot_grading(self):
        bank = [dict(self.question, rationale="Private rationale"), dict(self.question, question="1 + 3?")]
        tutor.QUESTIONS_FILE.write_text(json.dumps({"math": bank}))
        attempt = self.start()
        first, second = attempt["items"]
        path = "/api/attempts/" + attempt["id"]
        for item in (first, second):
            self.assertEqual(set(item), {"id", "question", "options", "selected_option_id", "flagged"})
            for option in item["options"]:
                self.assertEqual(set(option), {"id", "text"})
        self.assertEqual(self.http.get(path + "/result").status_code, 409)
        change = {"item_id": first["id"], "selected_option_id": first["options"][3]["id"], "flagged": True}
        for invalid in [dict(change, correct_answer="4"), dict(change, item_id="unknown"),
                        dict(change, item_id=second["id"]), dict(change, selected_option_id="invalid"),
                        dict(change, flagged="yes")]:
            self.assertEqual(self.save(attempt, [invalid]).status_code, 400)
        self.assertEqual(self.save(attempt, [change, dict(change, item_id=second["id"])]).status_code, 400)
        self.assertIsNone(self.http.get(path).json["items"][0]["selected_option_id"])
        self.assertEqual(self.save(attempt, [change]).status_code, 204)
        resumed = self.http.get(path).json["items"][0]
        self.assertEqual(resumed["selected_option_id"], change["selected_option_id"])
        self.assertTrue(resumed["flagged"])
        self.assertEqual(self.http.post(path + "/submit", json={"correct_answer": "3"}).status_code, 400)
        # Neither retired grading path can accept a browser-supplied key.
        for old in ("/submit", "/api/submit"):
            self.assertIn(self.http.post(old, json={"correct_answer": "3"}).status_code, (404, 405, 410))
        with tutor.database(write=True) as db:
            db.execute("UPDATE questions SET content=?", (json.dumps(dict(self.question, answer="1")),))
        result = self.submit(attempt).json
        self.assertEqual([result[k] for k in ("correct", "incorrect", "unanswered", "total")], [1, 0, 1, 2])
        self.assertEqual(result["items"][0]["outcome"], "correct")
        self.assertEqual(result["items"][1]["outcome"], "unanswered")
        self.assertEqual(result["items"][0]["selected_option_id"], change["selected_option_id"])
        with tutor.database(write=True) as db:
            db.execute("DELETE FROM questions")
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE quiz_items SET correct_option_id='forged'")
        self.assertEqual(self.http.get(path + "/result").json, result)
        self.assertEqual(self.submit(attempt).json, result)
        self.assertEqual(self.save(attempt, [dict(change, selected_option_id=None)]).status_code, 409)

    def test_browser_ownership_and_cross_quiz_items(self):
        attempt = self.start()
        foreign = self.start()["items"][0]
        self.assertEqual(self.save(attempt, [{"item_id": foreign["id"], "flagged": True}]).status_code, 400)
        other = tutor.app.test_client()
        self.assertEqual(other.get("/api/history").status_code, 400)
        other.environ_base["HTTP_X_LEARNER_ID"] = "browser-b"
        path = "/api/attempts/" + attempt["id"]
        self.assertEqual(other.post("/api/attempts", json={"quiz_id": attempt["quiz_id"]}).status_code, 404)
        for method, suffix, body in [("GET", "", None), ("GET", "/result", None),
                                     ("PUT", "/answers", {"answers": []}), ("POST", "/submit", {})]:
            self.assertEqual(other.open(path + suffix, method=method, json=body).status_code, 404)
        self.submit(attempt)
        self.assertEqual(other.get(path + "/result").status_code, 404)
        item_id = attempt["items"][0]["id"]
        self.assertEqual(other.post(f"{path}/items/{item_id}/explanation").status_code, 404)
        self.assertEqual(other.get("/api/history").json, [])

    def race_requests(self, calls):
        start = Barrier(len(calls))
        def perform(call):
            method, path, body = call
            client = tutor.app.test_client()
            start.wait(timeout=5)
            return client.open(path, method=method, headers={"X-Learner-ID": "browser-a"}, json=body)
        with ThreadPoolExecutor(max_workers=len(calls)) as pool:
            return list(pool.map(perform, calls))

    def test_concurrent_submissions_store_one_result(self):
        attempt = self.start()
        path = "/api/attempts/" + attempt["id"] + "/submit"
        responses = self.race_requests([("POST", path, {})] * 6)
        for response in responses:
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json, responses[0].json)
        self.assertEqual(self.submit(attempt).json, responses[0].json)
        history = self.http.get("/api/history").json
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["status"], "submitted")
        self.assertEqual(history[0]["total"], 1)

    def test_save_submit_race_has_one_consistent_outcome(self):
        attempt = self.start()
        path = "/api/attempts/" + attempt["id"]
        item = attempt["items"][0]
        selection = item["options"][3]["id"]
        data = {"answers": [{"item_id": item["id"], "selected_option_id": selection}]}
        save, submit = self.race_requests([("PUT", path+"/answers", data), ("POST", path+"/submit", {})])
        self.assertIn(save.status_code, (204, 409))
        self.assertEqual(submit.status_code, 200)
        expected = selection if save.status_code == 204 else None
        self.assertEqual(submit.json["items"][0]["selected_option_id"], expected)
        self.assertEqual(submit.json["correct"], int(expected is not None))
        self.assertEqual(self.http.get(path).json["items"][0]["selected_option_id"], expected)
        self.assertEqual(self.http.put(path+"/answers", json=data).status_code, 409)
        self.assertEqual(self.submit(attempt).json, submit.json)


if __name__ == "__main__":
    unittest.main()
