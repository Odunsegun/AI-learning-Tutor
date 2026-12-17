"""Loopback fixture for the Playwright journey. Exit when the test closes stdin."""
import os
import logging
import sys
from unittest.mock import Mock
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from werkzeug.serving import make_server

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["OPENAI_API_KEY"] = ""
logging.getLogger("werkzeug").setLevel(logging.ERROR)
from backend import app
from backend.tests.learning_fixtures import batch, reply, review
from flask import request


def identity_demo():
    """Provider stand-in only. Flask still validates, persists and grades each set."""
    client = Mock()
    if request.path.endswith("/feedback"):
        client.chat.completions.create.return_value = reply(dict(
            selected="Grant access to resources", correct="Verify user identity",
            explanation="Mock response · “Grant access to resources” describes authorization. "
                        "“Verify user identity” describes authentication. Ask who is signing in "
                        "before asking what they can open."))
    elif request.path.endswith("/follow-up"):
        prompts = [
            "What does a sign-in challenge try to establish?",
            "What does successful authentication confirm about a request?",
            "What does a service check when authenticating a user?",
            "What does the identity check at sign-in establish?",
            "What is verified before a service checks a user's permissions?",
        ]
        questions = [dict(question=prompt, concept="Authentication", difficulty="medium",
                          options=dict(A="The user's identity", B="The user's permissions",
                                       C="The resource owner's policy", D="The file's sensitivity"),
                          correct_option_id="A", rationale="Authentication verifies the identity making a request.")
                     for prompt in prompts]
        client.chat.completions.create.side_effect = [reply(dict(questions=questions)), review()]
    else:
        raise app.MissingAIKey()
    return client


def test_client():
    if request.headers.get("X-Test-Provider") == "identity":
        return identity_demo()
    if request.headers.get("X-Test-Provider") != "arithmetic":
        raise app.MissingAIKey()
    client = Mock()
    coaching = dict(selected="3", correct="4", explanation="You chose 3. Count two steps past 2 to reach 4.")
    client.chat.completions.create.side_effect = (
        [reply(coaching)] if request.path.endswith("/feedback") else
        [reply(dict(questions=batch(difficulty="hard"))), review()]
    )
    return client


app.get_client = test_client
app.ai_configured = lambda: request.headers.get("X-Test-Provider") == "identity"

with TemporaryDirectory() as temp:
    app.DATABASE = Path(temp) / "test.sqlite3"
    app.USER_DATA_FILE = Path(temp) / "unused.json"
    with make_server("127.0.0.1", 0, app.app, threaded=True) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        try:
            sys.stdin.read()
        finally:
            server.shutdown()
            worker.join()
