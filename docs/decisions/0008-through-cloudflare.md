# 0008: The test server goes through Cloudflare

**Date:** 26 December 2026
**Decided by:** Claude Code, as a default the owner is told about and can change. The specification does not name an address for the test server

## What happened

At the owner's first try, the server ran, but nobody reached it. The guide had led the web address straight to the machine. That machine does not answer strangers on port 443: a look from outside met only silence for 12 seconds, while a refused connection comes back in 0.2 seconds. So the authority that gives out certificates, the app and the outside check all stood before a closed door. The second try on the same day, through Cloudflare, worked at once. So the machine lets in Cloudflare, but no strangers.

## The choice

| Choice | Why |
|---|---|
| Beckon goes through Cloudflare too | Nothing has to be opened. The other way would be to let everybody in on port 443, and with it to the owner's other projects |
| The address is `beckon-staging.jainavinfotech.in`, no longer `staging.beckon.jainavinfotech.in` | Cloudflare's free certificate covers one level below the domain, not two |
| The set-up uses the certificate that the web server already has for Cloudflare. If there is none, Caddy makes one of its own | No other setting of the web server changes |
| The server counts the tries of each visitor by the address that Cloudflare names, and believes it only if the request comes from Cloudflare | Otherwise all visitors would count as one, or anybody could make up an address. Another customer of Cloudflare could still do that, and would gain only more tries |

## What it means

- **Cloudflare can read what passes through it.** It has to open the encryption on the way. For tests that is acceptable. Before the first customers, the privacy policy has to name it (17.7).
- **It can be slower for some users in India.** Several reports of December 2026 say that providers such as Airtel lead free domains of Cloudflare through Europe, which adds about 0.2 seconds each way and back. For the voice that is much. Phase 2 measures it on the owner's connection. *28 December 2026:* on the owner's PC, the way to the server and back took about 0.35 seconds ([decision 0012](0012-gate-2.md)). The server now notes the place of Cloudflare that it goes through.
- **The live server needs a decision before Phase 6.** The specification calls it `api.beckon.jainavinfotech.in` (3.1), and that name has two levels. It is in the [spec review](../spec-review.md).
