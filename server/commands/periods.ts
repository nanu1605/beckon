/** "this month", "yesterday" and "2026-12-01..2026-12-07" as the first and the last day, as the PC understands them (desktop/core/src/act/when.rs). */
export const PERIODS = (said: string, today: string): [from: string, to: string] | undefined => {
  const day = (add: number): string => { const at = new Date(`${today}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + add); return at.toISOString().slice(0, 10); };
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(said.trim());
  if (range) return [range[1]!, range[2]!];
  if (/^\d{4}-\d{2}-\d{2}$/.test(said.trim())) return [said.trim(), said.trim()];
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  switch (said.trim().toLowerCase()) {
    case "today": return [today, today];
    case "yesterday": return [day(-1), day(-1)];
    case "this week": return [day(-weekday), today];
    case "last week": return [day(-weekday - 7), day(-weekday - 1)];
    case "this month": return [`${today.slice(0, 7)}-01`, today];
    case "last month": { const last = new Date(`${today.slice(0, 7)}-01T12:00:00Z`); last.setUTCDate(0); return [`${last.toISOString().slice(0, 7)}-01`, last.toISOString().slice(0, 10)]; }
    case "this year": return [`${today.slice(0, 4)}-01-01`, today];
    default: return undefined;
  }
};
