# Licences

Every outside package, model and other work that Beckon uses, with its licence (spec 17.9). Nothing with a non-commercial licence may ship. Each line was read from the package itself.

**No package below has a non-commercial licence.** The first part is about Phase 1, the app and its server, read on 26 December 2026. The rest is about the voice lab, the test tool of Phase 0. That runs on the owner's own server and is not given to customers.

## The Windows app

The installer holds 265 parts, nearly all of them packages for Rust. `node scripts/licences.ts --list` in `desktop/` counts them, puts all licence texts into the file `licences.txt` beside the program, and fails if one appears that a paid product cannot use. Nearly all are under MIT or Apache-2.0, some under BSD, ISC, Zlib or Unicode-3.0. Five are under MPL-2.0. Nothing in them was changed, so Beckon's own code can stay closed. But everybody who gets the app has to be told where the source of these five is, so `licences.txt` begins with their addresses.

These are used directly:

| Name | Version | Licence | What it does |
|---|---|---|---|
| `tauri` | 2.13.1 | Apache-2.0 or MIT | The windows and the tray icon |
| `tauri-plugin-single-instance` | 2.5.5 | Apache-2.0 or MIT | A second start brings the first one to the front |
| `global-hotkey` | 0.11.0 | Apache-2.0 or MIT | The shortcuts |
| `windows` | 0.62.2 | MIT or Apache-2.0 | Windows itself |
| `reqwest`, `tokio-tungstenite`, `url` | 0.13.5, 0.30.0, 2.5.9 | MIT or Apache-2.0, MIT | The connection to the server |
| `tokio`, `futures-util` | 1.55.0, 0.3.34 | MIT, MIT or Apache-2.0 | Doing several things at the same time |
| `rusqlite` with SQLite | 0.44.0 | MIT, SQLite is in the public domain | The settings on the PC |
| `serde`, `serde_json`, `base64`, `sha2`, `getrandom` | 1.0.230, 1.0.157, 0.23.1, 0.11.3, 0.4.4 | MIT or Apache-2.0 | Messages and random numbers |
| `preact` | 11.3.0 | MIT | The pages |
| `@tauri-apps/api` | 2.13.0 | Apache-2.0 or MIT | The pages talk to the program |
| Outfit, a font | 6.0.0 of `@fontsource/outfit` | OFL-1.1 | All texts |
| Lucide, icons | 1.96.0 | ISC | Two icons: the letter and the warning |
| Shortcut lists of Microsoft PowerToys | commit 22ea44f | MIT | The recorder warns of known shortcuts |
| Loader of Microsoft WebView2 | 1.0.3800.47, in `webview2-com-sys` 0.39.1 | BSD-3-Clause | Starts the browser part of Windows |

Google's coloured G on the sign-in button is Google's trademark. Its rules allow it for exactly this button. Before Google checks the app (Phase 6), the button has to be replaced by the newest one from Google's own page.

The installer is made with NSIS 3.13 (zlib licence).

## The server

| Name | Version | Licence | What it does |
|---|---|---|---|
| `fastify` with `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/websocket` | 5.12.10, 13.2.1, 11.3.1, 11.3.8 | MIT | Answers the apps |
| `ajv`, `ajv-formats` | 8.20.0, 3.0.1 | MIT | Check every message |
| `jose` | 6.3.1 | MIT | Checks the sign-in of Google and makes the access tokens |
| `pg` | 8.23.1 | MIT | The database |
| `pino` | 10.4.0 | MIT | The log |
| `age-encryption` | 0.4.0 | BSD-3-Clause | Locks the nightly copies |
| List of throwaway email addresses | commit a7b03dbc | CC0-1.0 | No trial for these addresses |

The image holds 87 packages: 74 under MIT, 7 under ISC and 6 under BSD-3-Clause. All but one bring their licence text: `abstract-logging` only names its licence, MIT. Node.js (MIT) and the parts of Debian that it needs are the same as in the image of the voice lab below. PostgreSQL 19 runs beside it in an image of its own (PostgreSQL licence).

## The voice lab

Everything from here on is only about the test tool of Phase 0.

## On the page

| Name | Version | Licence | What it does |
|---|---|---|---|
| Silero VAD, `silero_vad_16k_op15.onnx` | 6.3 | MIT | Notices when somebody speaks. The spec asked to check this licence (8.3): commercial use is allowed |
| `onnxruntime-web` | 1.31.1 | MIT | Runs that model in the browser |
| `onnxruntime-common` | 1.31.1 | MIT | Part of `onnxruntime-web` |
| `fflate` | 0.8.4 | MIT | Packs and unpacks the zip file with the recordings |

The page shows the fonts of the PC. No font, icon or sound of anybody else is in it.

The `.wasm` file of `onnxruntime-web` holds parts of other projects, all free for commercial use: Eigen (MPL-2.0), ONNX, Abseil and FlatBuffers (Apache-2.0), Protocol Buffers and RE2 (BSD-3-Clause), nlohmann/json, SafeInt and Microsoft GSL (MIT). The npm package does not carry their notices. ONNX Runtime's Python package of the same version does, in `ThirdPartyNotices.txt`. If this runtime ships in Phase 2, those notices belong in Settings > General (17.9).

## The voices of the backup chain

These run at other companies and are not part of Beckon. The spec asks whether their terms allow commercial use (6.5).

| Voices | From | May a paid product use them? |
|---|---|---|
| George and Isabella, with the Hindi of Omega and Alpha | Kokoro-82M, at DeepInfra and Together | **Yes.** The maker's own package `kokoro-js` 1.2.1 holds all four voices under the licence Apache-2.0 |
| Schedar, Charon, Vindemiatrix and Sulafat | Google, Gemini 3.8 Flash-Lite TTS | **Yes, but not for people under 18** ([terms of 23 March 2026](https://ai.google.dev/gemini-api/terms)). See decision 18 in `spec-review.md` |
| Tabitha, Felicity, Iona, Elowen, Cecily, Bram, Soren, Simon, Gareth and Vincent | HeyGen Voice Turbo | **Not settled yet.** Yes for those who pay HeyGen itself. But Beckon pays OpenRouter, and some topics are not allowed. See [HeyGen's rules](#heygens-rules) |

### HeyGen's rules

Read on 26 December 2026. Whoever uses a model through OpenRouter also has to keep to the rules of its maker ([OpenRouter's terms](https://openrouter.ai/terms), 5.1). For these voices OpenRouter names HeyGen's own [terms](https://www.heygen.com/terms) of 22 December 2026. The [voice terms](https://www.heygen.com/voice-terms), the [moderation policy](https://www.heygen.com/moderation-policy) and the [privacy policy](https://www.heygen.com/privacy) belong to them. HeyGen's [guide](https://www.heygen.com/blog/can-i-use-ai-video-commercially) explains them for products that are sold.

| Point | What the rules say | For Beckon |
|---|---|---|
| Selling | Whoever pays HeyGen for a plan owns the speech and may use it commercially (terms, 3b). The guide says the same of the paid API, also inside a product that is sold. The voices that HeyGen supplies may be used without asking the speaker (voice terms, 2) | **Open:** Beckon pays OpenRouter, not HeyGen, and the rules do not say whether that counts. An account of its own at HeyGen would settle it |
| Customers | Nobody outside the company may use its access, and nobody may offer the service under another name, unless HeyGen opens it for that (terms, 2). By the guide, the paid API is meant for exactly this, as long as only the app's own server talks to HeyGen. Speech should be reviewed before it is used (voice terms, 5) | **Open,** but the guide points to a yes. Only Beckon's server has a key. Nobody can review a live answer first, and the letter to HeyGen says so |
| Politics and religion | "Content related to political matters" is not allowed at all. Religious content is allowed only with a custom voice, not with HeyGen's ready-made ones. This also covers speech that is made through other services (moderation policy, 1, 3.1 and 3.2). The guide is milder: it forbids campaigning, and calls neutral information for citizens "a different case worth confirming" | **Open:** customers will ask about the news, elections and festivals, and the daily greeting can read a headline (7.4). For neutral news a yes is possible. For religion no page points to one |
| Training | HeyGen may train its models with the texts and the speech of paying customers, unless they object by e-mail. It may also use them to promote its service (terms, 3b). OpenRouter lists HeyGen as not training, but gives no guarantee | **Open:** the specification wants providers that do not train on the texts (12.10). The lab asks OpenRouter with every request to use only such companies, and the letter objects to training |
| Storage | HeyGen keeps the texts "as long as we need" them. After a request it tries to delete them within 72 hours, and copies in backups go after 60 days (privacy policy, 8). Deletion after a fixed time is only for large customers with a contract of their own | **Open:** how long that is, and whether HeyGen can find Beckon's texts among those of OpenRouter. It has to be in Beckon's privacy policy |
| Age | Users have to be 18 or older (terms, "General"). OpenRouter asks for the same (its terms, 2), and Beckon has to bind its customers to the rules of the makers (5.1 and 5.2) | Settled: Beckon is only for people of 18 or older ([decision 0005](decisions/0005-only-adults.md)) |
| Honesty | Nobody may be told that the speech comes from a person. One has to say that it was made by AI where the law asks for it, or where people could be misled (terms, 2, and voice terms, 5) | Beckon never says that it is human (Appendix A). The sign-up and Beckon's terms should also say that the voice is made by AI |
| Also not allowed | Copies of HeyGen's voices, and of anybody's voice without permission. A product that competes with HeyGen. Hate, violence, sex, fraud, false claims, and texts of others without permission. Sex education only with a custom voice (terms, 2 and 3a, voice terms, 2, and moderation policy, 3.1 and 3.2) | Mostly fine, because Beckon declines harmful requests (Appendix A). But it can be wrong, and it sums up documents and web pages of others. Beckon's own terms have to bind its customers to these rules |
| Ending | HeyGen may stop the service at once and without a reason (terms, 4). New rules count from the day they are on its page. Whoever breaks them also breaks OpenRouter's rules, and OpenRouter may then block every model (its terms, 5.5) | The second company of [decision 0004](decisions/0004-gate-0-the-voice.md) needs an account outside OpenRouter. HeyGen's pages are read again before Phase 2 and before the launch |

**Until HeyGen has agreed to the open points in writing, its voices are provisional.** An exception to its rules counts only if somebody signs it who may do so for HeyGen (terms, 15). The voices are one setting, so others can take their place.

## In the server image

### Packages of the tool

44 packages, as `npm ci` and `npm prune --omit=dev` leave them.

| Package | Version | Licence | Why it is there |
|---|---|---|---|
| `@google/genai` | 3.12.0 | Apache-2.0 | Gemini Live, candidate B |
| `fflate` | 0.8.4 | MIT | The backup as one zip file |
| `ws` | 8.23.4 | MIT | The connections to the page and to the models |
| `undici` | 8.14.1 | MIT | Keeps the backup chain's connections open |
| `yaml` | 2.9.1 | ISC | Reads the test commands |
| `@protobufjs/aspromise` | 1.1.2 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/base64` | 1.1.2 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/codegen` | 2.0.5 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/eventemitter` | 1.1.1 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/fetch` | 1.1.1 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/float` | 1.0.2 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/path` | 1.1.2 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/pool` | 1.1.0 | BSD-3-Clause | Part of `@google/genai` |
| `@protobufjs/utf8` | 1.1.2 | BSD-3-Clause | Part of `@google/genai` |
| `@types/node` | 22.20.8 | MIT | Part of `@google/genai` |
| `@types/retry` | 0.12.0 | MIT | Part of `@google/genai` |
| `agent-base` | 7.1.4 | MIT | Part of `@google/genai` |
| `base64-js` | 1.5.1 | MIT | Part of `@google/genai` |
| `bignumber.js` | 9.3.1 | MIT | Part of `@google/genai` |
| `buffer-equal-constant-time` | 1.0.1 | BSD-3-Clause | Part of `@google/genai` |
| `data-uri-to-buffer` | 4.0.1 | MIT | Part of `@google/genai` |
| `debug` | 4.4.3 | MIT | Part of `@google/genai` |
| `ecdsa-sig-formatter` | 1.0.11 | Apache-2.0 | Part of `@google/genai` |
| `extend` | 3.0.2 | MIT | Part of `@google/genai` |
| `fetch-blob` | 3.2.0 | MIT | Part of `@google/genai` |
| `formdata-polyfill` | 4.0.10 | MIT | Part of `@google/genai` |
| `gaxios` | 7.3.1 | Apache-2.0 | Part of `@google/genai` |
| `gcp-metadata` | 8.1.2 | Apache-2.0 | Part of `@google/genai` |
| `google-auth-library` | 10.9.1 | Apache-2.0 | Part of `@google/genai` |
| `google-logging-utils` | 1.1.3 | Apache-2.0 | Part of `@google/genai` |
| `https-proxy-agent` | 7.0.6 | MIT | Part of `@google/genai` |
| `json-bigint` | 1.0.0 | MIT | Part of `@google/genai` |
| `jwa` | 2.0.2 | MIT | Part of `@google/genai` |
| `jws` | 4.0.1 | MIT | Part of `@google/genai` |
| `long` | 5.3.2 | Apache-2.0 | Part of `@google/genai` |
| `ms` | 2.1.3 | MIT | Part of `@google/genai` |
| `node-domexception` | 1.0.0 | MIT | Part of `@google/genai` |
| `node-fetch` | 3.3.2 | MIT | Part of `@google/genai` |
| `p-retry` | 4.6.2 | MIT | Part of `@google/genai` |
| `protobufjs` | 7.6.6 | BSD-3-Clause | Part of `@google/genai` |
| `retry` | 0.13.1 | MIT | Part of `@google/genai` |
| `safe-buffer` | 5.2.1 | MIT | Part of `@google/genai` |
| `undici-types` | 6.21.0 | MIT | Part of `@google/genai` |
| `web-streams-polyfill` | 3.3.3 | MIT | Part of `@google/genai` |

### Base image

`node:26.15.1-slim`, as published on 19 December 2026.

| Name | Version | Licence |
|---|---|---|
| Node.js | 26.15.1 | MIT. The parts it includes, such as OpenSSL (Apache-2.0), V8 (BSD-3-Clause) and ICU (Unicode), are listed in `/usr/local/LICENSE` in the image |
| npm, not used by the tool | 11.21.3 | Artistic-2.0 |
| Debian 13.8 "trixie" | see below | 80 system packages, each under its own free licence |

The Debian packages, by the source they are built from. The licence is that of the main files; the full text of each is in `/usr/share/doc/PACKAGE/copyright` in the image. GPL programs like these may run on any server. If an image is ever handed to somebody else, their source code has to be offered with it.

| Source | Version | Licence | Packages, where the names differ |
|---|---|---|---|
| acl | 2.3.2-2+b1 | LGPL-2+ (library), GPL-2+ (the rest) | libacl1 |
| adduser | 3.152 | GPL-2+ |  |
| apt | 3.0.4 | GPL-2+ | apt, libapt-pkg7.0 |
| attr | 1:2.5.2-3 | LGPL-2+ (library), GPL-2+ (the rest) | libattr1 |
| audit | 1:4.0.2-2+deb13u1 | LGPL-2.1 (library), GPL-2 (the rest) | libaudit-common, libaudit1 |
| base-files | 13.8+deb13u8 | GPL-2+ |  |
| base-passwd | 3.6.7 | GPL-2 |  |
| bash | 5.2.37-2+b10 | GPL-3+ |  |
| bzip2 | 1.0.8-6 | BSD style | libbz2-1.0 |
| cdebconf | 0.280 | BSD-2-Clause | libdebconfclient0 |
| coreutils | 9.7-3 | GPL-3+ |  |
| dash | 0.5.12-12 | BSD-3-Clause |  |
| db5.3 | 5.3.28+dfsg2-9 | Sleepycat and BSD-3-Clause | libdb5.3t64 |
| debconf | 1.5.91 | BSD-2-Clause |  |
| debian-archive-keyring | 2025.1 | GPL-2+; the keys themselves have no copyright |  |
| debianutils | 5.23.2 | GPL-2+ |  |
| diffutils | 1:3.10-4 | GPL-3+ |  |
| dpkg | 1.22.22 | GPL-2+ |  |
| findutils | 4.10.0-3 | GPL-3+; the manual GFDL-1.3+ |  |
| gcc-14 | 14.2.0-19 | GPL-3+ with the GCC Runtime Library Exception | gcc-14-base, libatomic1, libgcc-s1, libstdc++6 |
| glibc | 2.41-12+deb13u6 | LGPL-2.1+ | libc-bin, libc6 |
| gmp | 2:6.3.0+dfsg-3 | GPL-2+ or LGPL-3+ | libgmp10 |
| grep | 3.11-4 | GPL-3+ |  |
| gzip | 1.13-1+deb13u1 | GPL-3+ |  |
| hostname | 3.25 | GPL-2 |  |
| init-system-helpers | 1.69~deb13u1 | BSD-3-Clause |  |
| libbsd | 0.12.2-2 | BSD-3-Clause | libbsd0 |
| libcap-ng | 0.8.5-4+b1 | LGPL-2.1+ | libcap-ng0 |
| libcap2 | 1:2.75-10+deb13u1+b3 | BSD-3-Clause or GPL-2 |  |
| libmd | 1.1.0-2+b1 | BSD-3-Clause | libmd0 |
| libseccomp | 2.6.0-2 | LGPL-2.1 | libseccomp2 |
| libselinux | 3.8.1-1 | Public domain | libselinux1 |
| libsemanage | 3.8.1-1 | LGPL-2.1+ | libsemanage-common, libsemanage2 |
| libsepol | 3.8.1-1 | LGPL-2.1+ | libsepol2 |
| libxcrypt | 1:4.4.38-1 | LGPL-2.1+ | libcrypt1 |
| libzstd | 1.5.7+dfsg-1+deb13u1 | BSD-3-Clause or GPL-2 | libzstd1 |
| lz4 | 1.10.0-4 | BSD-2-Clause (library), GPL-2+ (the rest) | liblz4-1 |
| mawk | 1.3.4.20250131-1 | GPL-2 |  |
| ncurses | 6.5+20250216-2 | MIT/X11 | libtinfo6, ncurses-base, ncurses-bin |
| nettle | 3.10.1-1 | LGPL-3+ or GPL-2+ | libhogweed6t64, libnettle8t64 |
| openssl | 3.5.10-1~deb13u1 | Apache-2.0 | libssl3t64, openssl-provider-legacy |
| pam | 1.7.0-5 | BSD-3-Clause or GPL | libpam-modules, libpam-modules-bin, libpam-runtime, libpam0g |
| pcre2 | 10.46-1~deb13u3 | BSD-3-Clause, with an exception for binaries | libpcre2-8-0 |
| perl | 5.40.1-6+deb13u1 | GPL-1+ or Artistic | perl-base |
| rust-sequoia-sqv | 1.3.0-3+b2 | LGPL-2.0+ | sqv |
| sed | 4.9-2+deb13u1 | GPL-3+ |  |
| shadow | 1:4.17.5-0+deb13u1 | BSD-3-Clause | login.defs, passwd |
| sqlite3 | 3.46.1-7+deb13u2 | Public domain | libsqlite3-0 |
| systemd | 257.13-1~deb13u1 | LGPL-2.1+ | libsystemd0, libudev1 |
| sysvinit | 3.14-4 | GPL-2+ | sysvinit-utils |
| tar | 1.35+dfsg-3.1 | GPL-3+ |  |
| tzdata | 2026f-0+deb13u1 | Public domain |  |
| util-linux | 2.41.5-0+deb13u1 | GPL-2+ | bsdutils, libblkid1, liblastlog2-2, libmount1, libsmartcols1, libuuid1, login, mount, util-linux |
| xxhash | 0.8.3-2 | BSD-2-Clause | libxxhash0 |
| xz-utils | 5.8.1-1+deb13u2 | 0BSD | liblzma5 |
| zlib | 1:1.3.dfsg+really1.3.1-1+deb13u1 | zlib | zlib1g |

## Only for building and testing

These are in nothing that anybody gets.

| Name | Version | Licence |
|---|---|---|
| `esbuild` | 0.28.2 | MIT |
| `typescript` | 7.1.2 | Apache-2.0 |
| `@types/ws` | 8.18.2 | MIT |
| `actions/checkout` | 7.0.1 | MIT |
| `actions/setup-node` | 7.2.0 | MIT |
| `actions/upload-artifact` | 7.0.2 | MIT |
| `Swatinem/rust-cache` | 2.9.3 | LGPL-3.0 |
| `@tauri-apps/cli` | 2.13.1 | Apache-2.0 or MIT |
| Playwright | 1.66.1 | Apache-2.0 |
| rclone, only in the trial of the server setup | 1.76.1 | MIT |
