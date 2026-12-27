# Shared definitions

What the apps and the server have in common is defined here once (spec 5.3). Types for TypeScript, Rust and Dart are made from it, and nobody writes them by hand.

| Path | What it is |
|---|---|
| `app-identity.json` | The names, the app ID and the addresses. Nothing else may hold them (5.4) |
| `protocol/` | The messages between the apps and the server (Appendix C), as JSON Schema |
| `protocol/samples/` | One made-up example of every message, what the server has to refuse, and what a newer or an older server may send to an app |
| `actions/` | The 36 actions and the 4 helpers (section 10) |
| `tools/` | Makes the types |
| `generated/` | The types. In `rust/` and `dart/` only the package files and the tests are written by hand |

## Changing a message

1. Change the schema in `protocol/`, and the sample that belongs to it.
2. Run `npm run generate` and commit everything.
3. Run the tests: `npm test`, `npm run typecheck`, `cargo test` in `generated/rust`, and `dart test` in `generated/dart`.

The generator knows only a small part of JSON Schema, and it stops with a message when it meets anything else.

## Rules for the messages

- Every message has `id`, `type`, `v` (the version of the protocol) and `ts` (when it was sent, in UTC).
- **The server is strict.** It refuses unknown messages, unknown fields and wrong values.
- **The apps are lenient.** They skip a message, a field or a value that they do not know, because the server may be newer than they are.
- **The server can also be older than an app,** because the owner can go back to the version before. So a new field in a message of the server is optional, and the app knows what counts without it.
- A new optional field does not change the version. The version in `protocol/version.json` goes up when an older app would misunderstand something. The server then speaks both versions until nobody uses the older one.
- A message that is printed into a log shows its type and its id, and never its content (5.5).

## Sound

Sound travels in binary frames on the same connection (8.2). The layout is in `protocol/sound-frame.json`, and the code that packs and reads a frame is generated for all three languages. In a number, the highest byte comes first.

| Bytes | What |
|---|---|
| 0 | Version of this layout: 1 |
| 1 | How the sound is packed: 1 for `pcm16`, 2 for `opus` |
| 2 | Flags. 1: nobody speaks in this piece, as far as the app can tell. 2: these are ready-made first words, and the answer itself still follows |
| 3 | Free |
| 4 to 19 | The id of the conversation, a UUID in 16 bytes |
| 20 to 23 | The number of the turn |
| 24 to 27 | The number of the frame in this conversation, counted from 0 |
| from 28 on | The sound of 20 ms |
