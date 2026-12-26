import { createHash, createHmac } from "node:crypto";
import { Decrypter, Encrypter } from "age-encryption";

/** A storage outside the server that speaks the language of Amazon S3, as most of them do. */
export interface Storage {
  /** Such as https://s3.eu-central-003.backblazeb2.com */
  endpoint: URL;
  bucket: string;
  keyId: string;
  secret: string;
}

/** Locks a copy with the owner's public key. Only the secret key opens it, and that is not on the server. */
export const lock = async (copy: Uint8Array, publicKey: string): Promise<Uint8Array> => {
  const encrypter = new Encrypter();
  encrypter.addRecipient(publicKey);
  return encrypter.encrypt(copy);
};

export const open = async (locked: Uint8Array, secretKey: string): Promise<Uint8Array> => {
  const decrypter = new Decrypter();
  decrypter.addIdentity(secretKey);
  return decrypter.decrypt(locked);
};

/** The region is part of the address: s3.REGION.amazonaws.com, s3.REGION.backblazeb2.com. Cloudflare has only one. */
const regionOf = ({ hostname }: URL): string => /^s3[.-]([a-z]+-[a-z]+-\d+)\./.exec(hostname)?.[1] ?? "auto";

const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, text: string): Buffer => createHmac("sha256", key).update(text).digest();

/** The headers that prove who sends a file (AWS Signature Version 4). */
export const signPut = ({ endpoint, bucket, keyId, secret }: Storage, name: string, data: Uint8Array, now: Date): { url: URL; headers: Record<string, string> } => {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = time.slice(0, 8);
  const url = new URL(`/${bucket}/${name}`, endpoint);
  const headers: Record<string, string> = {
    // Storages that lock files against deletion want this one. It also makes them refuse a file that was damaged on the way.
    "content-md5": createHash("md5").update(data).digest("base64"),
    host: url.host,
    "x-amz-content-sha256": sha256(data),
    "x-amz-date": time,
  };
  const names = Object.keys(headers).join(";");
  const request = ["PUT", url.pathname, "", ...Object.entries(headers).map(([header, value]) => `${header}:${value}`), "", names, headers["x-amz-content-sha256"]].join("\n");
  const scope = `${day}/${regionOf(endpoint)}/s3/aws4_request`;
  const key = [day, regionOf(endpoint), "s3", "aws4_request"].reduce<Buffer | string>((from, part) => hmac(from, part), `AWS4${secret}`) as Buffer;
  const signature = hmac(key, ["AWS4-HMAC-SHA256", time, scope, sha256(request)].join("\n")).toString("hex");
  return { url, headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names}, Signature=${signature}` } };
};

/** Where tonight's copy goes. The storage deletes the daily ones after 14 days and the weekly ones after 28 (spec 12.12, spec-review). */
export const namesFor = (now: Date): string[] => {
  const name = `beckon-${now.toISOString().slice(0, 16).replace(":", "")}Z.dump.age`;
  return [`daily/${name}`, ...(now.getUTCDay() === 0 ? [`weekly/${name}`] : [])];
};

/** Puts a file into the storage. It throws if the storage does not confirm that it has all of it. */
export const store = async (storage: Storage, name: string, data: Uint8Array, now = new Date()): Promise<void> => {
  const { url, headers } = signPut(storage, name, data, now);
  const { host: _, ...given } = headers; // fetch sets this one itself
  const response = await fetch(url, { method: "PUT", headers: given, body: data as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(300_000), redirect: "error" });
  if (response.ok) return;
  // Only the code: the rest of the answer can repeat what was sent.
  const code = /<Code>(\w+)<\/Code>/.exec(await response.text())?.[1] ?? "no reason given";
  throw new Error(`the storage refused the copy: ${response.status} ${code}`);
};
