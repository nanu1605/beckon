/** The name of a result file. It sorts by date, and its end keeps two runs apart that began in the same second. */
export const runId = (startedAt: Date, name: string, candidate: string): string => {
  const at = startedAt.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-");
  return `${at}-${name}-${candidate}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
};
