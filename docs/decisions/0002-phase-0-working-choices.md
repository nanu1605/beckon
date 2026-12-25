# 0002: Working choices for the voice test

**Date:** 25 December 2026
**Decided by:** Claude Code, as defaults the owner was told about and can change

The specification leaves these open, or two parts of it disagree. None of them settles a decision that belongs to the owner. Numbers in brackets are sections of the specification.

| Choice | Why |
|---|---|
| Reply time is measured from the user's last sound **and** from the moment the turn is ended | The specification does not say which one its 1.0 second target starts from (6.5, 8.3, 8.8). The target itself is for the owner to decide |
| Every test loads the full prompt and all 40 tools | The provider charges for the whole conversation on every reply, so a short tool list would hide a real cost |
| The test set is also played with ten commands in one conversation | The specification tests each command alone (6.4). In a longer talk, a model can start to say that something is done without doing it, and only this shows it |
| Each command has a prepared answer, and the aim is no false action at all | "2% or less" (6.5) is less than one of the chit-chat items |
| The draft prompts carry three corrections | The planner rules of 9.2 were shortened, opening a program with approval was left out (10.3), and two examples broke the shared rules (Appendix A) |
| The action list is written now, in `shared/actions/` | The models have to choose from the real list for the test to mean anything. It is data, not product code |
| Plan limits use the prices that start on 1 January 2027 | Google doubles its prices that day, before any customer pays |
| The backup chain speaks with a Gemini voice first, Kokoro second | One Gemini voice speaks English, Hindi and a mix of both |
| Kokoro voices come in pairs, one for English and one for Hindi | A Kokoro voice is made for one language. The Hindi ones read a mix of both well once the Hindi words are in Devanagari, so the model is told to write them that way. The voice never changes in the middle of a reply to Hindi |
| Qwen's speaking voice can be tried in the backup chain as well | It costs about a tenth of the Gemini voice. Its only host, Alibaba, does not promise to keep nothing. It does agree not to train on what it is sent |
| The backup chain starts to write down what the user said after a pause of 0.16 seconds, while the app still waits for the end of the turn | It saves about half a second. A pause inside a sentence costs one more request, about half a paisa |
| No provider's own web search is used | With Qwen it cannot be combined with the PC tools, and web text must be labelled before a model sees it (17.2) |
| The test page is reached through an SSH tunnel | Nothing has to be opened to the internet, and no web address is needed |
| Two events are added to the voice interface of 8.6: `interrupted` and `closed` | The test has to time how fast a model stops, and count lost sessions |
