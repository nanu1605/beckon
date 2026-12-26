/**
 * The nightly copy of the database (spec 12.12). infra/staging/backup.sh pipes the copy in:
 *
 *   node src/backup/main.ts save       locks it and puts it into the storage
 *   node src/backup/main.ts open       opens a copy from the storage again, with BACKUP_SECRET_KEY
 *   node src/backup/main.ts new-key    makes the two keys
 */
import { buffer } from "node:stream/consumers";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { lock, namesFor, open, store } from "./backup.ts";

const need = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`The setting ${name} is missing`);
  return value;
};

const work: Record<string, () => Promise<void>> = {
  async save() {
    const storage = { endpoint: new URL(need("BACKUP_ENDPOINT")), bucket: need("BACKUP_BUCKET"), keyId: need("BACKUP_KEY_ID"), secret: need("BACKUP_SECRET") };
    const copy = await buffer(process.stdin);
    if (copy.length === 0) throw new Error("there is no copy to save");
    const locked = await lock(copy, need("BACKUP_PUBLIC_KEY"));
    for (const name of namesFor(new Date())) {
      await store(storage, name, locked);
      console.log(`saved ${name}, ${locked.length} bytes`);
    }
    // Only now, because a copy that has not arrived is no copy. If this call does not come, the owner gets an email.
    const watcher = process.env["BACKUP_PING_URL"]?.trim();
    if (watcher) {
      const response = await fetch(watcher, { method: "POST", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`the copy is saved, but the service that watches over it answered ${response.status}`);
    }
  },
  async open() {
    process.stdout.write(await open(await buffer(process.stdin), need("BACKUP_SECRET_KEY")));
  },
  async "new-key"() {
    const secret = await generateX25519Identity();
    console.log(`${await identityToRecipient(secret)}\n${secret}`);
  },
};

const wanted = work[process.argv[2] ?? ""];
if (!wanted) throw new Error("say what to do: save, open or new-key");
await wanted().catch((error: unknown) => {
  console.error(`beckon backup: ${error instanceof Error ? error.message : "it did not work"}`);
  process.exitCode = 1;
});
