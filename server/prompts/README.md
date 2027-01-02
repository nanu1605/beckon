# What the assistant is told

The texts of Appendix A of the specification, put together by `src/conversation/prompt.ts`. After a change here, the test set has to run again (18.3).

| File | What it is |
|---|---|
| `rules.txt` | The rules for both characters. They are the same for every user, so that the text model remembers them and charges less |
| `talking.txt` | What the assistant can do before there are actions on the PC (Phase 2) |
| `acting.txt` | The same with actions (from Phase 3 on) |
| `sterling.txt`, `vesper.txt` | The characters. A line that begins with `talking:` or `acting:` belongs only to that case |
| `context.txt` | What changes from one conversation to the next. A line without a value is left out |
| `greeting.txt`, `greeting-ideas.txt` | The order for a greeting, and ideas for its end. One of them is picked at random, because the text model alone asks nearly the same question every day |
| `greeting-first-run.txt`, `greeting-first-run-ideas.txt` | The very first greeting, right after the app was set up, and what it suggests to try. Only things that the actions can do may stand there. A line that begins with `talking:` is for a server or an app without actions |
| `weather.txt` | How another model takes the weather for a greeting out of web pages: one line with fixed fields, which the server checks. No other word of a page gets any further |
| `headline.txt` | How another model picks one headline of today for a greeting. It is the text of a stranger, and the conversation is marked for it |
| `summary.txt` | The order for the summary of what was said earlier |
| `announcements.txt` | The orders for what the assistant says without being asked: a reminder, a timer, and how something has ended |
| `look-up.txt` | How another model answers from web pages |
| `look.txt` | How another model describes the screen |
| `read.txt` | How another model reads a document |
| `task.txt`, `task-context.txt` | What a planner is told that does a longer task (Appendix D) |
| `extract.txt` | How another model takes out of a document what a task needs |
| `research-search.txt`, `research-pick.txt`, `research-read.txt`, `research-write.txt` | The four steps of a report from the web |
