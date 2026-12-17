# Insight · AI Learning Tutor

[![Insight AI Learning Tutor with a mobile quiz in progress](screenshots/insight-cover.png)](screenshots/insight-cover.png)

## Website project card

I built Insight, a quiz app that saves your place and helps you decide what to study next. After each quiz, you can see why you missed a question and generate five more on the same concept.

**Stack** · Python, Flask, SQLite, vanilla JavaScript, OpenAI API

[View the project on GitHub](https://github.com/Odunsegun/AI-learning-Tutor)

## Project story

A learner finishes a five-question quiz with four correct answers. The one they missed asks what authentication does. They chose “Grant access to resources.” Insight shows their choice beside “Verify user identity,” explains the difference between signing in and granting permission, and offers five more questions about authentication.

I built the quiz player in vanilla JavaScript and the backend in Python with Flask and SQLite. The app saves each choice as you go, so you can leave mid-quiz and resume it later. On submission, Flask grades the exact version of the quiz you answered. You can reopen that result even if someone later edits a question.

I used the OpenAI API to draft custom quizzes, explain a mistake using the answer the learner actually selected, and create follow-up practice from missed concepts. Generated questions go through an answer check before anyone sees them. The saved question library, grading, and answer review also work locally without an API key.

## GitHub repository description

A local Flask and SQLite quiz tutor with resumable practice, saved answer explanations, and optional AI-generated quizzes and follow-ups based on missed concepts.

## Screenshot gallery

Use the cover on the project card and lead the detail page with **Quiz results**. It shows the learner’s mistake, the explanation, and the next practice option in one screen. Each image below opens at full resolution and includes alt text.

| Screenshot | Caption |
| --- | --- |
| [<img src="screenshots/results-mock.png" alt="A score of four out of five, an expanded authentication mistake, and a targeted practice form" width="330">](screenshots/results-mock.png) | **Quiz results.** One wrong answer reveals a mix-up between authentication and authorization. The learner can review the explanation and practise that concept again. The AI coaching text shown here comes from a labelled mock provider. |
| [<img src="screenshots/practice.png" alt="Practice home with a custom quiz form, three subject cards, and an Identity fundamentals quiz to resume" width="330">](screenshots/practice.png) | **Practice home.** Start with a saved subject, enter a custom topic, or pick up the quiz you left after answering three questions. |
| [<img src="screenshots/quiz.png" alt="Desktop identity quiz with an answer selected and three of five questions answered" width="330">](screenshots/quiz.png) | **Desktop quiz player.** The navigator shows which questions have answers and which one the learner flagged to revisit. |
| [<img src="screenshots/review.png" alt="Review table listing five identity questions, their selected answers, status, and edit links" width="330">](screenshots/review.png) | **Before submission.** Check all five choices together and jump directly to any answer you want to change. |
| [<img src="screenshots/quiz-mobile.png" alt="The same identity question on a phone-width screen with options and question navigation stacked vertically" width="150">](screenshots/quiz-mobile.png) | **Mobile quiz player.** The same saved attempt fits a narrow screen, with the selected answer and navigation available in one column. |
| [<img src="screenshots/history.png" alt="Quiz history with centered status filters, a completed four-out-of-five attempt, and a follow-up ready to resume" width="330">](screenshots/history.png) | **History.** Reopen the original score or continue the five-question follow-up. Search and status filters help find an earlier attempt. |
| [<img src="screenshots/studio.png" alt="Question Studio with an authorization question, four answer choices, a rationale, and a live preview" width="330">](screenshots/studio.png) | **Question Studio.** An author writes the question and its explanation, selects the correct option, and previews what a learner will see. |

The screenshots follow one staged learner through the running app in Chrome. Flask and SQLite saved the selections and produced the 4/5 score. The demo used a mock provider for AI coaching and follow-up generation. The [cover image](screenshots/insight-cover.png) incorporates the actual mobile capture.
