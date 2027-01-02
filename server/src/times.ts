/**
 * Says how long the users have waited for the assistant, and what it has cost, without any content (spec 8.8, 8.9, 18.4).
 * infra/staging/times.sh shows it to the owner.
 */
import { readConfig } from "./config.ts";
import { type Database, openDatabase } from "./db/database.ts";

const seconds = (ms: number | null): string => (ms === null ? "-" : `${(ms / 1000).toFixed(2)} s`);
/** Half of the answers were at least as quick, and all but one of twenty. */
const both = (half: number | null, most: number | null): string => (half === null ? "nothing measured yet" : `${seconds(half)} for half of them, ${seconds(most)} for 19 of 20`);

/** `goals` are those of decision 0004, for half of the answers. */
export const timesOf = async (database: Database, hours: number): Promise<string[]> => {
  /** The app names the time of the answer only if something ready-made came first. If not, the first sound was the answer. */
  const measured = (column: string): string => (column === "heard_answer_ms" ? "coalesce(heard_answer_ms, CASE WHEN answer_ms = first_sound_ms THEN heard_first_ms END)" : column);
  const among = (column: string): string => `percentile_cont(0.5) WITHIN GROUP (ORDER BY ${measured(column)}) AS ${column}_half, percentile_cont(0.95) WITHIN GROUP (ORDER BY ${measured(column)}) AS ${column}_most`;
  const since = "at > now() - make_interval(hours => $1)";
  // While the assistant does something, its sound pauses by itself. That is no break.
  const missing = "CASE WHEN acted_ms IS NULL THEN gaps ELSE 0 END";
  const [{ rows: [voice] }, { rows: [all] }, { rows: [paid] }, { rows: speakers }, { rows: failures }, { rows: places }, { rows: actions }, { rows: [alone] }] = await Promise.all([
    database.query<Record<string, number | null>>(
      `SELECT count(*)::int AS turns, ${["heard_first_ms", "heard_answer_ms", "words_ms", "first_sound_ms", "answer_ms", "way_ms", "acted_ms", "heard_acted_ms"].map(among).join(", ")} FROM turns WHERE how = 'voice' AND failed IS NULL AND ${since}`, [hours]),
    database.query<{ voice: number; typed: number; greetings: number; interrupted: number; minutes: number; counted: number; broke: number; lowered: number; paused: number; gaps: number }>(
      `SELECT count(*) FILTER (WHERE how = 'voice')::int AS voice, count(*) FILTER (WHERE how = 'typed')::int AS typed, count(*) FILTER (WHERE how = 'greeting')::int AS greetings,
         count(*) FILTER (WHERE interrupted)::int AS interrupted, count(gaps)::int AS counted, count(*) FILTER (WHERE lowered + paused + ${missing} > 0)::int AS broke,
         coalesce(sum(lowered), 0)::int AS lowered, coalesce(sum(paused), 0)::int AS paused, coalesce(sum(${missing}), 0)::int AS gaps, coalesce(sum(voice_in_ms + voice_out_ms), 0)::float / 60000 AS minutes FROM turns WHERE ${since}`, [hours]),
    // What is paid for without a user is no part of the price of talking: health checks, and words that are spoken once for everybody.
    database.query<{ all: number; talking: number; others: number }>(
      `SELECT coalesce(sum(cost_inr), 0)::float AS all, coalesce(sum(cost_inr) FILTER (WHERE kind IN ('voice', 'greeting', 'summary')), 0)::float AS talking,
         coalesce(sum(cost_inr) FILTER (WHERE kind = 'service'), 0)::float AS others FROM usage_events WHERE ${since}`, [hours]),
    database.query<{ provider: string; turns: number; backup: boolean }>(`SELECT provider, backup, count(*)::int AS turns FROM turns WHERE ${since} GROUP BY provider, backup ORDER BY turns DESC`, [hours]),
    database.query<{ failed: string; turns: number }>(`SELECT failed, count(*)::int AS turns FROM turns WHERE failed IS NOT NULL AND ${since} GROUP BY failed ORDER BY turns DESC LIMIT 6`, [hours]),
    database.query<{ through: string }>(`SELECT way_through AS through FROM turns WHERE way_through IS NOT NULL AND ${since} GROUP BY way_through ORDER BY count(*) DESC LIMIT 4`, [hours]),
    database.query<{ action: string; done: number; all: number }>(`SELECT action, count(*) FILTER (WHERE code = 'done')::int AS done, count(*)::int AS all FROM activity WHERE ${since} GROUP BY action ORDER BY count(*) DESC, action`, [hours]),
    // It fell silent because somebody seemed to speak, and then there was not a single word: a cough, or its own voice.
    database.query<{ stops: number }>(
      `SELECT count(*)::int AS stops FROM (SELECT failed, lag(interrupted) OVER (PARTITION BY user_id ORDER BY at) AS stopped FROM turns WHERE how = 'voice' AND ${since}) AS one WHERE stopped AND failed = 'nothing_heard.nothing_heard'`, [hours]),
  ]);
  const of = (name: string): string => both(voice![`${name}_half`]!, voice![`${name}_most`]!);
  const { voice: spoken, typed, greetings, interrupted, minutes, counted, broke, lowered, paused, gaps } = all!;
  const breaks = [[lowered, "quieter"], [paused, "silent for a moment"], [gaps, "no sound"]].filter(([count]) => count).map(([count, what]) => `${count} x ${what}`).join(", ");
  return [
    `Answers         ${spoken} spoken, ${typed} typed, ${greetings} greetings, ${interrupted} interrupted`,
    `First sound     ${of("heard_first_ms")} (the goal is 1.00 s for half)`,
    `The answer      ${of("heard_answer_ms")} (the goal is 4.00 s for half)`,
    `An action       ${of(voice!["heard_acted_ms_half"] === null ? "acted_ms" : "heard_acted_ms")} (the goal is 2.00 s for half)`,
    `At the server   words known after ${seconds(voice!["words_ms_half"]!)}, first sound after ${seconds(voice!["first_sound_ms_half"]!)}, answer after ${seconds(voice!["answer_ms_half"]!)}`,
    `Breaks          ${counted === 0 ? "not counted yet" : broke === 0 ? `none in ${counted} answers` : `in ${broke} of ${counted} answers: ${breaks}`}${alone!.stops ? `, and ${alone!.stops} x it stopped although nobody said a word` : ""}`,
    `Actions         ${actions.map(({ action, done, all: every }) => `${action} ${done === every ? done : `${done} of ${every}`}`).join(", ") || "none"}`,
    `The way         ${voice!["way_ms_half"] === null ? "not measured yet" : `${seconds(voice!["way_ms_half"]!)} to the app and back${places.length ? `, through Cloudflare in ${places.map(({ through }) => through).join(", ")}` : ""}`}`,
    `Voice minutes   ${minutes.toFixed(1)}`,
    `Cost            ₹${paid!.all.toFixed(2)} in all${minutes >= 1 ? `, ₹${(paid!.talking / minutes).toFixed(2)} for a voice minute` : ""}, ₹${paid!.others.toFixed(2)} for checks and ready-made words`,
    `Voices          ${speakers.map(({ provider, turns, backup }) => `${provider}${backup ? " (reserve)" : ""} ${turns}`).join(", ") || "none"}`,
    `Failed          ${failures.map(({ failed, turns }) => `${failed} ${turns}`).join(", ") || "none"}`,
  ];
};

if (import.meta.main) {
  const hours = Number(process.argv[2] ?? 24);
  const database = openDatabase(readConfig(process.env).databaseUrl, () => undefined);
  for (const line of await timesOf(database, hours)) console.log(`  ${line}`);
  await database.end();
}
