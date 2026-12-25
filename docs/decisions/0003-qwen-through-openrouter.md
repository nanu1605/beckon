# 0003: Test the Qwen voice through OpenRouter

**Date:** 25 December 2026
**Decided by:** the owner

The specification connects to Qwen3.8 Omni Flash Realtime directly at Alibaba Cloud, and rules out OpenRouter's realtime service (3.3, 6.3). Alibaba refuses Indian accounts, so the direct route is closed. For the voice test, candidate A is therefore reached through OpenRouter, which serves the same model from the same Alibaba site in Singapore at the same price.

**This covers the test only.** Whether Beckon itself uses this route is decided at Gate 0.

**What is different from the direct route** (read in OpenRouter's documentation on 25 December 2026)

| Point | Effect |
|---|---|
| The service is an early "alpha" | Addresses, prices and limits can change without notice |
| 50 conversations at once per account | The specification's first target is 100 (12.12). A higher limit has to be asked for |
| 20 new connections a minute, 30 minutes a session | A session closes after 60 seconds if the user has said nothing, and after 5 quiet minutes |
| $0.50 of the balance is reserved for every open conversation | About $1 of prepaid balance is needed for each conversation at the same time |
| It does not say what the user said | The captions need a separate speech-to-text step, about $0.10 for an hour of speech. It is counted in the cost |
| Buying credit by card costs 5.5% extra | Counted in the plan limits |

**Open before Beckon depends on it**

- OpenRouter's terms (5.7) forbid using a model whose maker does not allow users in a country. Alibaba's published terms for this service do not exclude India, but Alibaba does turn Indian accounts away. Ask OpenRouter in writing whether an Indian company may use this model in a paid product for users in India. The owner sent this question on 25 December 2026, and the answer is still to come.
- Alibaba still runs the model, so it could close this route as well.

**Not an option:** opening an Alibaba account with a false country. It breaks the terms, and the account could be closed with paying customers on it.

The direct connection stays in the code. If a direct account becomes possible, setting its two keys on the server is enough. The model then appears a second time in the lab, as candidate D.
