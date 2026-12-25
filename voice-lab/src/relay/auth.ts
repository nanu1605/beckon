/**
 * Who may talk to the relay. The page has a temporary address on the internet, or is opened as
 * http://localhost. The password keeps strangers out. The checks of names and origins are about other
 * websites that are open in the same browser: they can reach both addresses, with the owner's login.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { HttpError } from "./http.ts";

const COOKIE = "voice_lab";
const LOGIN_LASTS_S = 7 * 24 * 60 * 60;
const TRIES = 5;
const WAIT_MS = 60_000;
/** Far more than one owner needs. Whoever has this many addresses to guess from only makes it forget the oldest. */
const MOST_VISITORS = 1000;

/** `localhost:8787` to `localhost`. Null for anything that is not a plain name. */
const hostName = (value: string | undefined): string | null =>
  /^([a-z0-9.-]+)(:\d{1,5})?$/i.exec(value?.trim() ?? "")?.[1]?.toLowerCase() ?? null;

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** How the browser asked. Cloudflare says it, and passes everything on by http. */
export const schemeOf = (request: IncomingMessage): "http" | "https" => (request.headers["x-forwarded-proto"] === "https" ? "https" : "http");
/** Cloudflare says who asks. Without it, somebody on the server itself does. */
const visitor = (request: IncomingMessage): string => String(request.headers["cf-connecting-ip"] ?? "here");

export class Guard {
  readonly #password: Buffer;
  readonly #hosts: Set<string>;
  /** Ends of names: ".example.com" stands for every name below it. */
  readonly #ends: string[];
  readonly #now: () => number;
  readonly #locked: () => void;
  /** The value of each login cookie, with the time it stops working. A restart forgets them all. */
  readonly #logins = new Map<string, number>();
  /** Wrong passwords of each visitor. One who guesses must not keep the owner out. */
  readonly #guesses = new Map<string, { failures: number; lockedUntil: number }>();

  /** `locked` is told when somebody has guessed too often. */
  constructor(password: string, extraHosts: string, now: () => number, locked: () => void) {
    this.#password = digest(password);
    this.#locked = locked;
    const extra = extraHosts.split(",").map(hostName).filter((name) => name !== null);
    this.#ends = extra.filter((name) => name.startsWith("."));
    this.#hosts = new Set(["localhost", "127.0.0.1", ...extra.filter((name) => !name.startsWith("."))]);
    this.#now = now;
  }

  /** A website can point its own name at this computer and so pass as the same origin. Its name still shows here. */
  hostAllowed(request: IncomingMessage): boolean {
    const name = hostName(request.headers.host);
    return name !== null && (this.#hosts.has(name) || this.#ends.some((end) => name.endsWith(end) && !name.startsWith(".")));
  }

  /**
   * Browsers always say which website a WebSocket or a change comes from, and no page can prevent it.
   * The batch runner is not a browser and does not say it, so a request without this is accepted.
   */
  originAllowed(request: IncomingMessage): boolean {
    const { origin, host } = request.headers;
    const site = request.headers["sec-fetch-site"];
    if (origin === undefined) return site === undefined || site === "same-origin";
    try {
      return new URL(origin).host === host?.toLowerCase() && (schemeOf(request) === "http" || origin.startsWith("https:"));
    } catch {
      return false; // Browsers send the word "null" for a page that hides where it is from.
    }
  }

  loggedIn(request: IncomingMessage): boolean {
    return this.loginOf(request) !== null;
  }

  /** The login that this request belongs to. */
  loginOf(request: IncomingMessage): string | null {
    return this.#cookies(request).find((value) => (this.#logins.get(value) ?? 0) > this.#now()) ?? null;
  }

  /** Returns the cookie to set. One that was given over https never goes out over http. */
  login(password: unknown, request: IncomingMessage): string {
    const now = this.#now();
    const who = visitor(request);
    const guess = this.#guesses.get(who) ?? { failures: 0, lockedUntil: 0 };
    if (now < guess.lockedUntil) {
      const seconds = Math.ceil((guess.lockedUntil - now) / 1000);
      throw new HttpError(429, "Too many wrong passwords. Wait a minute, then try again.", { "retry-after": String(seconds) });
    }
    if (typeof password !== "string" || !timingSafeEqual(digest(password), this.#password)) {
      guess.failures++;
      if (guess.failures >= TRIES) {
        guess.failures = 0;
        guess.lockedUntil = now + WAIT_MS;
        this.#locked();
      }
      this.#guesses.delete(who);
      this.#guesses.set(who, guess);
      if (this.#guesses.size > MOST_VISITORS) this.#guesses.delete(this.#guesses.keys().next().value!);
      throw new HttpError(401, "That is not the password. Check it and try again.");
    }
    this.#guesses.delete(who);
    const value = randomBytes(32).toString("base64url");
    this.#logins.set(value, now + LOGIN_LASTS_S * 1000);
    const secure = schemeOf(request) === "https" ? "; Secure" : "";
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${LOGIN_LASTS_S}${secure}`;
  }

  /** Returns the cookie that clears the old one. */
  logout(request: IncomingMessage): string {
    for (const value of this.#cookies(request)) this.#logins.delete(value);
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  #cookies(request: IncomingMessage): string[] {
    const all = (request.headers.cookie ?? "").split(";").map((part) => part.trim());
    return all.filter((part) => part.startsWith(`${COOKIE}=`)).map((part) => part.slice(COOKIE.length + 1));
  }
}
