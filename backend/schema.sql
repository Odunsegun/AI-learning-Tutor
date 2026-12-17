CREATE TABLE questions (
    id TEXT PRIMARY KEY, topic TEXT NOT NULL, difficulty TEXT NOT NULL,
    content TEXT NOT NULL
);
CREATE INDEX questions_topic ON questions(topic);

CREATE TABLE legacy_totals (
    owner TEXT NOT NULL, topic TEXT NOT NULL, correct INTEGER NOT NULL, total INTEGER NOT NULL,
    PRIMARY KEY(owner, topic), CHECK (correct BETWEEN 0 AND total)
);
CREATE TABLE quizzes (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, topic TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('bank', 'generated'))
);
CREATE TABLE quiz_items (
    id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL REFERENCES quizzes(id),
    position INTEGER NOT NULL, question_id TEXT NOT NULL, prompt TEXT NOT NULL,
    options TEXT NOT NULL, correct_option_id TEXT NOT NULL, rationale TEXT,
    UNIQUE (quiz_id, position)
);
CREATE TRIGGER immutable_item BEFORE UPDATE ON quiz_items
BEGIN SELECT RAISE(ABORT, 'Quiz snapshots are immutable'); END;
CREATE TRIGGER preserve_item BEFORE DELETE ON quiz_items
BEGIN SELECT RAISE(ABORT, 'Quiz snapshots are immutable'); END;

CREATE TABLE attempts (
    id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL REFERENCES quizzes(id),
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    submitted_at TEXT, result TEXT,
    CHECK ((submitted_at IS NULL) = (result IS NULL))
);
CREATE INDEX attempts_quiz ON attempts(quiz_id);
CREATE TABLE drafts (
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    item_id TEXT NOT NULL REFERENCES quiz_items(id),
    selected_option_id TEXT, flagged INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(attempt_id, item_id)
);
CREATE TRIGGER immutable_result BEFORE UPDATE ON attempts WHEN OLD.result IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'Attempt is already submitted'); END;
