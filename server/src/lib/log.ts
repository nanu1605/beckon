import type { FastifyBaseLogger } from "fastify";
import { type DestinationStream, pino } from "pino";

/**
 * Logs hold ids, times, sizes and codes, and never any content, token or key (spec 5.5). So a line is filtered at the very
 * last step, where nothing gets around it: only the fields below may appear, and only with the kind of value named here.
 */
const matches = (pattern: RegExp) => (value: unknown): boolean => typeof value === "string" && pattern.test(value);
const UUID = matches(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const ALLOWED: Record<string, (value: unknown) => boolean> = {
  level: matches(/^[a-z]{4,5}$/),
  time: matches(/^[\dT:.Z-]{20,30}$/),
  msg: matches(/^[a-z_]+(\.[a-z_]+)+$/),
  reqId: UUID,
  user: UUID,
  device: UUID,
  task: UUID,
  route: matches(/^[\w/:.*-]{1,80}$/),
  method: matches(/^[A-Z]{3,7}$/),
  code: matches(/^[\w.-]{1,60}$/),
  status: Number.isInteger,
  ms: Number.isFinite,
  bytes: Number.isInteger,
  count: Number.isInteger,
  err: (value) => typeof value === "object" && value !== null, // made by describe() below, and by nothing else
};

/** What kind of error it was, and where. Never its message, because messages quote content, tokens and database rows. */
const describe = (error: unknown): object => {
  if (!(error instanceof Error)) return { type: "not_an_error" };
  const code = (error as { code?: unknown }).code;
  const at = (error.stack ?? "").split("\n").filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)).slice(0, 4).map((line) => /([\w.-]+:\d+):\d+\)?$/.exec(line)?.[1] ?? "?");
  return { type: error.constructor.name, ...(typeof code === "string" && /^[\w.-]{1,60}$/.test(code) ? { code } : {}), at };
};

export const onlyAllowed = (line: string): string => {
  const kept: Record<string, unknown> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(JSON.parse(line) as Record<string, unknown>)) {
    if (ALLOWED[key]?.(value)) kept[key] = value;
    else dropped += 1;
  }
  return `${JSON.stringify(dropped ? { ...kept, dropped } : kept)}\n`;
};

/** The names of events look like "auth.code_sent". Everything else goes into the fields above. */
export type Log = FastifyBaseLogger;

export const createLog = (to?: DestinationStream): Log =>
  pino(
    {
      level: "info",
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      serializers: { err: describe },
      formatters: { level: (label) => ({ level: label }) },
      hooks: { streamWrite: onlyAllowed },
    },
    ...((to ? [to] : []) as [DestinationStream]),
  );
