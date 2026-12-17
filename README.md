# Insight · AI Learning Tutor

A local quiz app built with **Flask, SQLite and vanilla JavaScript**. Choose a subject, save answers as you go, and submit the whole quiz once. Results explain what you missed and offer five more questions on those concepts. Saved practice, grading and answer review work without an API key.

## Screenshots

[![Insight AI Learning Tutor with the mobile quiz player](docs/screenshots/insight-cover.png)](docs/portfolio.md)

[Project story, website summary, and full screenshot gallery](docs/portfolio.md)

One disposable Chrome session produced these screenshots. The learner deliberately chose **Grant access to resources** for an authentication question. Flask scored the attempt **4/5** and identified one missed concept. The coaching and follow-up used a **mock provider**. The questions, selections, score and saved progress came from the running app and a temporary SQLite database.

| Question 3 of 5 | Results and next practice |
| --- | --- |
| [![Identity fundamentals quiz with a selected answer and a flagged question](docs/screenshots/quiz.png)](docs/screenshots/quiz.png) | [![Quiz results with the selected answer, rationale, labelled mock coaching and targeted practice](docs/screenshots/results-mock.png)](docs/screenshots/results-mock.png) |

[View the same question at mobile width](docs/screenshots/quiz-mobile.png)

## Run locally (PowerShell)

Use Python 3.11 or newer. From the repository root, create the virtual environment once and install the dependencies.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

Start the app with the following command. Stop any older server using port 8000 first.

```powershell
.\.venv\Scripts\python.exe backend/app.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Flask serves the UI and API together. Use the same browser profile and address to resume previous attempts. No Node build or separate frontend server is required.

### Optional AI configuration

Copy the template once. Edit the root `.env` locally and restart Flask. Keep credentials out of version control, screenshots and browser code.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

| Server variable | Purpose | Default |
| --- | --- | --- |
| `OPENAI_API_KEY` | Enables provider requests | Unset |
| `OPENAI_MODEL` | Coaching, generation, structured review and connection check | `gpt-4o` |
| `OPENAI_SEARCH_MODEL` | Hosted Responses web search with domain filters | `gpt-6-luna` |

[AI status](http://127.0.0.1:8000/api/ai/status) reads configuration locally. An inherited shell variable takes precedence over `.env`, even when empty. If necessary, run `Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue` in the launch terminal and restart Flask. **Settings → Check connection** makes one potentially billable request to the chat model. It has a 10-second timeout, eight output tokens and zero retries. Web search requires separate model and tool access.

## 90-second demo

Use a fresh browser profile for a walkthrough. To keep demo data entirely outside your own database, run the [disposable Chrome journey](#release-verification) instead. Question order varies. Whenever the authentication question appears, deliberately choose **Grant access to resources**.

| Time | Action and narration |
| --- | --- |
| 0–12 s | Open **Cybersecurity → Identity fundamentals**. Choose **Easy**, five questions. “I can practise from the saved bank with AI switched off.” |
| 12–30 s | Answer three questions, flag one, go back and return. “Each choice is saved by option ID. I can revisit any question before submitting.” |
| 30–42 s | Go back to Practice, reload, then **Resume quiz**. “The saved choices, flag and my place in this tab survived the reload.” |
| 42–56 s | Finish the set. Open **Review answers** and **Submit quiz**. “The server grades all five from its saved key in one transaction.” |
| 56–72 s | Open the mistake. “Verification establishes identity. Granting access is a permission decision. This count describes this attempt.” Point out the stored explanation and source. |
| 72–90 s | Use **Explain this answer** and **Generate follow-up**, or show the labelled mock capture. “The app saves coaching and links the next five questions to this attempt. If AI is unavailable, I can still review the result and use Saved practice.” |

## Architecture and data

| Module | Responsibility |
| --- | --- |
| [Frontend router](frontend/index.js) and [shared views](frontend/shared/) | Practice, player, review, results, history, Studio and settings. Browser storage holds the anonymous ID and preferences. Session storage retains pending changes and the current question in this tab. |
| [Flask application](backend/app.py) | Serves frontend HTML, JavaScript and CSS. Validates requests, scopes attempts to a browser, coordinates checks and returns safe provider errors. |
| [SQLite schema](backend/schema.sql) and [storage](backend/storage.py) | Import, migrations, immutable quiz snapshots, attempts, drafts, transactional submission, concept counts and saved follow-ups. |
| [AI service](backend/ai_service.py) | Strict Pydantic schemas, response validation, refusal and incomplete-output handling, coaching and question generation. |
| [Evidence](backend/evidence.py), [reviewer](backend/reviewer.py) and [catalogue](backend/catalog.py) | Restricted retrieval, local calculations, structured proposals, publication decisions, research reservations and question revisions. |

**Deterministic grading.** A saved quiz owns a private copy of the questions, option IDs, answer keys and available rationales. The learner API exposes only public items and draft state until submission. Flask validates item and option membership, acquires a SQLite write lock and grades the last committed selections. Unanswered items earn zero. Repeat and concurrent submissions return the stored result. Later draft writes return HTTP 409. Grading and result retrieval make no model requests.

**Optional AI.** Coaching uses the submitted wrong selection, stored correct choice and available rationale. Reloading Results reads saved coaching. Targeted practice uses up to five concepts, ordered by missed selections then name, with one saved follow-up per source attempt. Skips, untagged questions and items excluded after review contribute no missed-concept evidence. A perfect attempt suggests another level or topic. Custom practice accepts 1–10 questions at easy, medium or hard difficulty without prior history.

**Storage.** First startup makes byte-preserving backups in `backend/legacy-backups/` and imports the JSON bank and any legacy totals into `backend/tutor.sqlite3`. Legacy aggregates contribute to difficulty selection separately from actual attempts. Migrations run automatically. Back up the SQLite file with the server stopped. The original JSON backups only cover pre-migration data. Generated quizzes saved before the answer checks were introduced cannot be restarted or submitted. Historical scores remain available without the unchecked keys.

## Release verification

**13 December 2026 · 52 tests passed** on Windows using Python 3.14.7, Node 24.20.0, Playwright 1.62.1 and headless Chrome 158.0.8127.108.

| Suite | Result | Coverage |
| --- | --- | --- |
| Python `unittest` | 40 passed | Migration, private snapshots, tampering, access checks, save/submit races, concurrent submissions, provider failures, citations, correction history and static serving |
| Node draft tests | 2 passed | In-flight edits and recovery after failed saves |
| Playwright in Chrome | 10 passed | Saved practice, keyboard navigation, reload/resume, review, whole-quiz submission, mock coaching and follow-up, unavailable AI, Studio and reports |
| [Content fixture](backend/content_review.json) | 3 structural cases passed separately | Option uniqueness, stored keys, concept labels, levels, rationales and source domains. Human ratings remain pending. |

Browser tests covered desktop widths of 1,360 and 1,440 pixels and mobile widths of 375 and 390 pixels. Tab, Shift+Tab, arrows, Space, Enter and Escape exercised selection, review, navigation and mobile menu focus. The tests checked the public response fields on creation, resume and follow-up, and confirmed that result, feedback and evidence routes were blocked before submission.

Static delivery tests covered all frontend files and denied requests for configuration, backend code, databases, backups, answer-bearing JSON and traversal paths. A synthetic provider diagnostic stayed out of responses and captured application logs. A separate release scan found no matches for local credentials or common secret patterns in 17 frontend files and 13 captured logs. The personal database and original JSON file hashes were unchanged.

**Live AI checks.** On 12 December 2026, one live coaching request returned structured feedback from `gpt-4o-2024-08-06` in 2.95 seconds. The selected and correct choices matched. On 17 December, a live Football Players quiz generated five medium questions from FIFA and UEFA study notes. Flask saved the answers, graded the attempt, and returned the same score on reload. The screenshot journey uses a mock provider for coaching and follow-up generation.

### Reproduce the checks

Run the commands below after the Python setup. Browser tests also need Node 22.12+ and locally installed Google Chrome.

```powershell
.\.venv\Scripts\python.exe -m pip check
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
.\.venv\Scripts\python.exe -m backend.evaluate_content
node --test tests/quiz.test.cjs
npm install --prefix tests
node --test tests/workspace.browser.cjs
```

To replay just the portfolio journey and capture fresh PNGs outside the repository, use the following commands. The [test server](tests/serve_workspace.py) creates a temporary database and disables live provider access. The [browser test](tests/workspace.browser.cjs) uses a fresh profile and the real application routes. Question order can vary.

```powershell
$env:INSIGHT_CAPTURE_DIR = Join-Path $env:TEMP 'insight-demo'
node --test --test-name-pattern='release journey' tests/workspace.browser.cjs
Remove-Item Env:INSIGHT_CAPTURE_DIR
```

## Known limitations

- **Local access only.** The browser supplies a self-asserted `X-Learner-ID`. Anyone who knows it can impersonate it. This app has no authenticated multi-user access. Published Studio questions join the shared local bank.
- **Content quality varies.** All 76 originals are preserved. Thirteen have [supporting notes](backend/study_notes.json), 62 are labelled unreviewed and one ambiguous Identity item is withheld. Generating valid JSON and finding a citation do not guarantee accuracy. Duplicate checks can miss paraphrases.
- **Coverage and cost.** Hosted checks require provider access and suitable evidence. Unsupported sets can be withheld. AI requests may incur charges. Avoid private details in topics, options and explanations. The research cap applies only to hosted lookup.
- **Verification scope.** Mobile checks used Chrome viewports. Physical devices, other browser engines, production-scale traffic and learning gains were not evaluated.

## Resume bullets

- Built a Flask and SQLite quiz application with resumable drafts, private question snapshots and transactional grading that handles concurrent submissions.
- Implemented structured AI coaching and five-question follow-ups from missed concepts, with cached feedback, source checks and offline saved practice.
- Tested the learning workflow with Python, Node.js and Playwright, covering grading races, answer-key privacy, content revisions and desktop and mobile browser journeys.

## Implementation reference

<details>
<summary>Studio, evidence policy, content review and request limits</summary>

### Question studio

Open **Question studio** to enter a topic, concept, difficulty, prompt, four choices, correct option and rationale. An optional HTTPS link from an approved publisher stays in the local draft as a suggestion. The app never fetches that link or accepts it as proof. Review the live preview and save. **Practise this question** opens the published question through the normal server-graded player. **Open a question** lists this browser's authored questions, including drafts that need more evidence. Save changes to create a version. Validation errors preserve the form.

For an offline example, choose Mathematics and enter “What is 6 + 1?” with choices 6, 7, 8, 9. Select B and explain how adding one gives seven. Integer addition, subtraction, multiplication and simple even/odd questions have local checks. Other new claims may require hosted search. Keep personal information out of questions and explanations.

Studio is local. This browser's ID scopes its editor. Published questions join the shared bank on this machine. A Studio save can initiate a paid check when an API key is configured. The check can send the study text, options, rationale and prior evidence. Report notes, browser IDs and suggested links stay local. Questions without adequate support remain saved for editing and are withheld from practice.

### Evidence and corrections

After submission, open **Question review and reports** under an answer. The review shows the original key, check state, explanation and any available sources. A report records a concern and requests a check. The in-quiz flag only marks a question to revisit.

- New factual material is checked before publication. Selecting practice can recheck one due question, including an inconsistent legacy calculation. Web checks expire after 30 days and curated references after 180 days. Unresolved checks can be retried on use after 12 hours. Arithmetic proofs have no expiry. Opening Results, saving answers and grading never start a lookup.
- SQLite limits hosted evidence research across this installation to 12 reservations per rolling 24 hours, including unsuccessful requests. Each review allows one search request with at most two tool calls, 2,600 output tokens, 35 seconds and zero retries. One tool-free structured review can use up to 500 output tokens and the remaining portion of a 55-second budget, capped at 20 seconds. The application rejects late reviews. These are SDK timeouts and application limits. The research cap does not cover ordinary generation, coaching or the explicit connection check.
- The [source policy](backend/evidence.py) restricts the hosted tool by subject and checks citation URLs against completed search results. The installed SDK transport is exercised offline against the [Responses web search contract](https://developers.openai.com/api/docs/guides/tools-web-search). Search text and model conclusions can be wrong. Research has no shell, browser automation, arbitrary URL fetcher or database tools.
- The [publication policy](backend/catalog.py) requires a unique supported option. Web-based replacements of a proposed key or rationale require two supporting publisher domains. Sensitive advice remains provisional. Ambiguous questions, missing valid choices, conflicts and insufficient evidence are withheld. Unreviewed legacy material is separately labelled. Studio edits, review proposals, source summaries, retrieval times, model and policy versions are stored locally.
- Correcting an item creates a new version. Earlier attempts retain the selected option, original snapshot and score. A notice identifies an affected item and excludes it from coaching, difficulty totals and missed-concept counts. If the item is withdrawn before submission it is excluded from that quiz's scoring denominator. No second submission or retroactive score is created. The application updates its local records without training a model.

### Cybersecurity demo review

The [review fixture](backend/content_review.json) covers three Identity fundamentals questions. The easy item tests the purpose of authentication. Two medium items distinguish authorization from authentication and apply Zero Trust to a network scenario. The checks use [Authentication vs. authorization](https://learn.microsoft.com/en-us/entra/identity-platform/authentication-vs-authorization) and [Microsoft's Zero Trust overview](https://learn.microsoft.com/en-us/security/zero-trust/zero-trust-overview). Some distractors are weak, particularly internet access on the authentication item. The fixture records the limitations.

The fourth Identity item combines authentication and authorization into one identity-provider answer without specifying where access decisions happen. The retained original is excluded from practice. See [Microsoft's tokens and claims overview](https://learn.microsoft.com/en-us/entra/identity-platform/security-tokens).

Run the following command to repeat the structural checks. It compares the stored keys and labels against the fixture and checks option uniqueness, rationale presence and source domains. The separate human ratings for correctness, distractor plausibility and concept coverage are pending and recorded as `null`.

```powershell
.\.venv\Scripts\python.exe -m backend.evaluate_content
```

### What is checked

- [The AI service](backend/ai_service.py) requests strict structured output and validates the requested size and difficulty, four distinct options, one valid option ID, a rationale and a concept per question. Follow-ups require the supplied concepts and exclude the source prompts. Duplicate detection normalizes Unicode, case and whitespace. Paraphrases may still overlap.
- A separate check solves the items without the proposed key field and evaluates the rationale, topic, ambiguity and supporting evidence. It cannot replace the key. Simple integer calculations are checked in Python. Identity follow-ups can use the reviewed notes. The custom topic **Football Players** (or **Soccer Players**) uses [FIFA and UEFA study notes](backend/football_players.json) for association football. Other claims require a bounded [hosted search](backend/evidence.py). A failed check withholds the entire set before it can be graded.
- The optional `OPENAI_SEARCH_MODEL` defaults to `gpt-6-luna` and needs Responses web search access. The connection check only tests `OPENAI_MODEL`. Search uses a topic-specific domain list. A citation must be an HTTPS annotation matching a returned search source on an approved domain. The database stores a supporting summary, URL, publisher, search model and retrieval time. Search summaries are generated text. Automated checks can miss factual errors. Topics without adequate coverage may fail.
- Each explicit generation uses one batch, one consistency review and at most one search request with two tool calls. SDK timeouts are 30 seconds per chat request and 35 seconds for search, with zero automatic retries. Output limits are 4,040 tokens for a ten-question batch, 1,560 for its review, 2,600 for search and 480 for one explanation. Smaller sets use lower batch and review caps. Coaching sends the question, the selected and expected option texts and any stored rationale. Generation sends the topic and, for follow-ups, target concepts and excluded prompts. Keep private information out of study material. Browser and attempt IDs are omitted from model requests.

</details>

<details>
<summary>Local API routes</summary>

### Local quiz API

| Request | Behavior |
| --- | --- |
| `GET /api/topics` | List saved topics and current bank counts. |
| `GET /api/questions` | List local Studio entries authored by this browser. |
| `POST /api/questions` | Save `topic`, `concept`, `difficulty`, `question`, `options`, `answer`, `rationale` and optional `source_url`. A saved draft can have a withheld state. |
| `PUT /api/questions/{id}` | Send the same fields with the current `version` to edit. Stale writes return HTTP 409. |
| `GET /api/attempts/{id}/items/{item}/review` | Read this submitted question's explanation, status, sources and any report. |
| `POST /api/attempts/{id}/items/{item}/reports` | Submit `reason` (`incorrect`, `ambiguous`, `none` or `unclear`) and an optional local `note` of up to 500 characters. |
| `POST /api/quizzes` | Target one bank item with optional `question_id` or create a private saved quiz with `topic` and `source` (`bank` or `generated`). Bank selection fills from other difficulties if needed and caps the count at available questions. Generated quizzes accept a topic up to 300 characters, `count` from 1 to 10 and `difficulty` of `easy`, `medium` or `hard`. Omitting both uses five easy questions. No history is required. |
| `POST /api/attempts` | Start a quiz with `{"quiz_id":"…"}`. The response contains the attempt ID and public items with opaque option IDs. |
| `GET /api/attempts/{id}` | Resume the attempt with its saved selections and review flags. |
| `PUT /api/attempts/{id}/answers` | Save a batch such as `{"answers":[{"item_id":"…","selected_option_id":"…","flagged":true}]}`. Omitted fields keep their prior values. A null selection clears the answer. An invalid item rejects the whole batch. |
| `POST /api/attempts/{id}/submit` | Submit the saved draft with an empty body or `{}`. The server grades by option ID and releases the result. |
| `GET /api/attempts/{id}/result` | Read a submitted result, including available rationales and `missed_concepts`. An unfinished attempt returns HTTP 409. |
| `GET /api/attempts/{id}/feedback` | Read saved explanations by item ID and the linked `follow_up`, if any. This uses SQLite only. |
| `POST /api/attempts/{id}/feedback` | Send `{"item_id":"…"}` for an incorrect selection. Returns cached coaching or requests it on demand. |
| `POST /api/attempts/{id}/follow-up` | Supply an optional difficulty (default `medium`). Returns a saved quiz and `attempt_id` for the five-question follow-up. Repeated requests return the existing link. |
| `GET /api/history` | List this browser's resumable and submitted attempts. |
| `POST /api/attempts/{id}/items/{item_id}/explanation` | Compatibility route for the same saved explanation. The stored score is independent of coaching. |

The current pages use these routes in place of the old `/quiz`, `/submit` and `/generate` contracts (including their `/api` aliases).

</details>
