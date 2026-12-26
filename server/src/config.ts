/** All settings come from environment variables (spec 5.4). A missing or wrong one stops the start with its name. */
export interface Config {
  environment: "local" | "staging" | "production";
  /** Which build this is: the commit that it was made from. */
  build: string;
  port: number;
  databaseUrl: string;
  /** Signs the access tokens and the codes. At least 32 random bytes. */
  tokenKey: Buffer;
  google: { clientId: string; clientSecret: string } | undefined;
  mail: MailConfig;
}

export interface MailConfig {
  /** "folder" writes every e-mail into a folder instead of sending it. Only for local use. */
  how: { kind: "resend"; key: string } | { kind: "folder"; folder: string } | { kind: "none" };
  from: string;
  replyTo: string | undefined;
  /** Codes that may be sent in 24 hours, all users together. */
  perDay: number;
}

type Env = Record<string, string | undefined>;

export const readConfig = (env: Env): Config => {
  const need = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`The setting ${name} is missing`);
    return value;
  };
  const number = (name: string, fallback: number): number => {
    const value = env[name]?.trim();
    if (!value) return fallback;
    if (!/^\d+$/.test(value)) throw new Error(`The setting ${name} has to be a number`);
    return Number(value);
  };

  const environment = need("BECKON_ENV");
  if (environment !== "local" && environment !== "staging" && environment !== "production") throw new Error("The setting BECKON_ENV has to be local, staging or production");

  const tokenKey = Buffer.from(need("TOKEN_KEY"), "base64");
  if (tokenKey.length < 32) throw new Error("The setting TOKEN_KEY has to hold at least 32 random bytes in base64");

  const clientId = env["GOOGLE_CLIENT_ID"]?.trim();
  const provider = env["MAIL_PROVIDER"]?.trim() || "none";
  if (provider === "folder" && environment !== "local") throw new Error("MAIL_PROVIDER=folder is only for local use, because the codes lie open in it");
  if (provider !== "resend" && provider !== "folder" && provider !== "none") throw new Error("The setting MAIL_PROVIDER has to be resend, folder or none");

  return {
    environment,
    build: env["BECKON_BUILD"]?.trim() || "unknown",
    port: number("PORT", 8080),
    databaseUrl: need("DATABASE_URL"),
    tokenKey,
    google: clientId ? { clientId, clientSecret: need("GOOGLE_CLIENT_SECRET") } : undefined,
    mail: {
      how: provider === "resend" ? { kind: "resend", key: need("MAIL_API_KEY") } : provider === "folder" ? { kind: "folder", folder: need("MAIL_FOLDER") } : { kind: "none" },
      from: provider === "none" ? "" : need("MAIL_FROM"),
      replyTo: env["MAIL_REPLY_TO"]?.trim() || undefined,
      perDay: number("MAIL_DAILY_LIMIT", 100),
    },
  };
};
