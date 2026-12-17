"""Shared deterministic AI responses for offline tests."""
import json
from types import SimpleNamespace


def reply(data, finish="stop", refusal=None):
    message = SimpleNamespace(content=json.dumps(data), refusal=refusal)
    return SimpleNamespace(model="mock-model", choices=[SimpleNamespace(message=message, finish_reason=finish)])


def batch(count=5, difficulty="medium"):
    return [dict(question=f"What is {n} + 7?", options=dict(A=str(n+7), B="2", C="3", D="4"),
                 correct_option_id="A", concept="Addition", difficulty=difficulty,
                 rationale=f"Counting seven forward from {n} gives {n+7}.") for n in range(20, 20+count)]


def review(count=5, **overrides):
    checks = [dict(number=n, answer="A", topic_and_concept_match=True, rationale_consistent=True,
                   support="supported", reference=1) for n in range(1, count+1)]
    checks[-1].update(overrides)
    return reply({"checks": checks})


URL = "https://docs.python.org/3/glossary.html#term-decorator"


def search_response(url=URL, cited=URL, basis="A decorator transforms a function using another callable."):
    basis = "1. " + basis
    text = basis + " [source]"
    return dict(status="completed", model="search-test", output=[
        dict(type="web_search_call", status="completed", id="ws_test",
             action=dict(type="search", query="Python decorators", sources=[dict(type="url", url=url)])),
        dict(type="message", status="completed", id="msg_test", role="assistant", content=[
            dict(type="output_text", text=text, annotations=[
                dict(type="url_citation", start_index=len(basis)+1, end_index=len(text), title="Python", url=cited)])])
    ])
