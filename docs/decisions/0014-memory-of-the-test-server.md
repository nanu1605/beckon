# 0014: How much memory the test server may take

**Date:** 31 December 2026
**Decided by:** the owner

The test server runs on a machine that it shares with other things (12.12), so the owner has lowered its limits.

| | Until now | From now on |
|---|---|---|
| Beckon's server | 3 GB | **768 MB** |
| Its database | 2 GB | **448 MB** |

This replaces the numbers of 12.12, which were provisional, and those of [decision 0009](0009-gate-1.md). The processor cores stay: 2 for the server and 1 for the database. The limits count from the next run of `set-up.sh` on.

## It fits

Measured on 31 December in the real containers with these limits, in five runs. The last one was at GitHub, on the same kind of system as the test server. The table has the highest value of all of them. A stand-in played the voice models. The database held 1.4 million lines, which is far more than it holds now.

| Highest need in MB | Server, of 768 | Database, of 448 |
|---|---|---|
| At rest | 89 | 139 |
| The server starts anew, with a full database | 113 | 130 |
| A new version starts, and makes the last three changes in the full database | 114 | 130 |
| 5 conversations at once | 137 | 183 |
| 20 conversations at once | 140 | 157 |
| 1 document of 30,000 words in Hindi, the longest that the app reads | 141 | 156 |
| 5 of them at once | 170 | 157 |
| The database is copied, and the copy is put back | | 218 |
| The largest table is written anew, with its indexes | | 214 |
| Everything at once: 40 people, documents, a minute of speech without a pause, the copy and a clean-up | 343 | 178 |
| The same with 100 people | 458 | 178 |
| 10 pictures of the screen of 3 MB in the same moment | **528** | 158 |

No container has reached its limit, and none was started anew.

"Needed" is what a container cannot do without. The files that the database keeps in memory on top of it are given back as soon as the room is needed, so they are left out here. `docker stats` counts a part of them, and shows up to 385 MB for the database.

## The settings of the database

Its standard settings would not have fitted for sure: if everything happened at once, they allow it about 630 MB. They stand in `infra/staging/compose.yml` now.

| Setting | Standard | Now | Why |
|---|---|---|---|
| `shared_buffers` | 128 MB | 96 MB | With what belongs to it, all connections share 112 MB instead of 153 |
| `max_connections` | 100 | 30 | The server opens 10. The copies and checks need a few more |
| `work_mem` | 4 MB | 4 MB | For each step of a question |
| `maintenance_work_mem` | 64 MB | 32 MB | For a new index |
| `autovacuum_work_mem` | 64 MB | 16 MB | Up to three clean-ups run in the background |
| Parallel programs for one question | 2 | none | It has one processor core, so they only cost memory |
| `effective_cache_size` | 4 GB | 256 MB | Only an estimate, for planning a question |

They are planned for 112 + 10 × 16 + 3 × 16 + 32 = 352 MB, and about 30 MB for its own programs. PostgreSQL knows no fixed limit for one connection: `work_mem` counts for each step of a question. The largest question so far, the one of `times.sh`, took 36 MB with 300,000 turns in the database. So the measurement counts, and not the sum.

The server itself adapts to its limit. Node.js takes 408 MB for its own data at most, and leaves the rest for sound, documents and pictures.

## Found on the way

**The database was cut off at every stop,** instead of being told to finish. A small program in front of it had no right to pass the signal on. Nothing was lost, because PostgreSQL repairs itself at the next start. Now it gets the signal itself, and `try.sh` checks that it says "database system is shut down".

## What to keep in mind

- **`infra/staging/test/memory.mts` repeats this measurement** at GitHub whenever the server or its set-up changes. It fails when a container needs more than 80 % of its limit.
- **What takes the most memory are large pictures of the screen.** The app sends 0.1 to 0.3 MB for one. The server takes up to 3 MB, and each such picture needs about 43 MB for the few seconds in which a model looks at it. So about 15 of the largest in the same moment would be too much. Then the server would start anew, and be away for some seconds.
- **100 conversations at once,** the first target for the launch (12.12), fit into the memory of today's version. Whether the processor cores and the companies behind the voice allow them too is for the test before the launch.
- **The nightly copy** runs in a container of its own for a moment, with a limit of 1 GB. It takes about 60 MB now, and grows with the database: about six times the size of the copy.
