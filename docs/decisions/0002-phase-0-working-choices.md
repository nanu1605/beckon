# 0002: Working choices for the voice test

**Date:** 25 December 2026
**Decided by:** Claude Code, as defaults the owner was told about and can change

The specification leaves these open, or two parts of it disagree. None of them settles a decision that belongs to the owner. Numbers in brackets are sections of the specification.

| Choice | Why |
|---|---|
| Reply time is measured from the user's last sound **and** from the moment the turn is ended | The specification does not say which one its 1.0 second target starts from (6.5, 8.3, 8.8). The target itself is for the owner to decide |
| A reply is timed until the first moment that can be heard | Voices begin with silence, the backup chain's with up to half a second, and the user is still waiting then. The very first results counted the arrival of the first piece of sound instead |
| Every test loads the full prompt and all 40 tools | The provider charges for the whole conversation on every reply, so a short tool list would hide a real cost |
| The test set is also played with ten commands in one conversation | The specification tests each command alone (6.4). In a longer talk, a model can start to say that something is done without doing it, and only this shows it |
| Each command has a prepared answer, and the aim is no false action at all | "2% or less" (6.5) is less than one of the chit-chat items |
| The draft prompts carry three corrections | The planner rules of 9.2 were shortened, opening a program with approval was left out (10.3), and two examples broke the shared rules (Appendix A) |
| The action list is written now, in `shared/actions/` | The models have to choose from the real list for the test to mean anything. It is data, not product code |
| Plan limits use the prices that start on 1 January 2027 | Google doubles its prices that day, before any customer pays |
| The backup chain speaks with two Kokoro voices, George for Sterling and Isabella for Vesper | They are the cheapest voices that got at least 4 of 5 points from the owner. The test starts with them. Which voices Beckon gets is for the owner to decide at Gate 0 |
| Voices that got fewer than 4 points on average are no longer in the lists of B and C | The owner rated 30 voices in two rounds, without knowing which was which. Google's Vindemiatrix stays with 5 and 3 points. Six voices of B that nobody has rated were left out as well, and the voices of A have not been rated |
| One Kokoro voice speaks both languages | A Kokoro voice is made for one language. The host Together blends two voices, and the first one decides the language. With a tenth of a Hindi voice, a British voice reads Hindi correctly and still sounds like itself. It costs four times as much as Kokoro elsewhere, but only for Hindi and Hinglish. A second person for the Hindi was tried too, and the owner did not like the change |
| For Kokoro and HeyGen, the model writes Hindi words in Devanagari | In Roman letters, these voices read them as if they were English. The instructions and their examples ask for one script only, the one that the voice can read. Captions are to be in Roman letters (7.3), so the product will have to convert them for these voices |
| HeyGen's quick voice stays in the list for Vesper | Four of its women got 5 points. It costs about a quarter of the Gemini voice and speaks both languages. Its only host keeps the text it is sent, though OpenRouter says that it does not train on it. Its terms have to be read before anyone chooses it |
| The backup chain leaves out the silence before each sentence, all but 0.04 seconds | It is the only thing the user waits for at that moment. The end of the sentence before is pause enough |
| The backup chain keeps three connections to OpenRouter open, for a minute after they were last used | Node closes them after four seconds. Then almost every step of a turn has to open a new one, which cost 0.23 seconds each time in the cloud session. The product's server should do the same |
| The backup chain asks three hosts for the text model, always in the same order, and no others | OpenRouter lists 30 offers from 18 hosts, for $0.03 to $0.58 per million tokens read. Of the 12 hosts that were timed, 10 were about equally quick. The host that is asked every time still has the beginning of the text in memory. A new one has to read everything, and such a turn cost ₹0.22 instead of ₹0.05 |
| For the backup chain, everything that changes comes after the list of actions: the time, the PC, what is remembered | A host remembers a text only up to the first word that is different, and the time of day stood before the 40 actions. So the first answer of every conversation read them all again, for ₹0.07 instead of ₹0.01. A conversation ends after a minute of silence (8.4), so somebody who gives one command at a time paid this every time. Ten such commands now cost ₹0.31 a voice minute. With the old order it would have been ₹0.79. The words of Appendix A and their order are the same |
| The backup chain starts to write down what the user said after a pause of 0.16 seconds, while the app still waits for the end of the turn | It saves about half a second. A pause inside a sentence costs one more request, about half a paisa |
| No provider's own web search is used | With Qwen it cannot be combined with the PC tools, and web text must be labelled before a model sees it (17.2) |
| The test page gets a temporary address from Cloudflare, only when the owner starts it | Many servers do not allow tunnels through ssh. This way needs none, opens no port and touches no website or domain. The page stays behind the one password of 6.2. The sound goes through Cloudflare on the way, and what that adds to the delay is part of the measurement |
| Two events are added to the voice interface of 8.6: `interrupted` and `closed` | The test has to time how fast a model stops, and count lost sessions |
