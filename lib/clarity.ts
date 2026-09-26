// The clarity log: how clearly the speech recognizer understood each sentence,
// grouped by day or week. This is a log of recognizer confidence, not a
// clinical measure. Pure functions only, so it's easy to test.

export interface ClarityEntry {
  at: number;
  /** Mean recognizer confidence for the sentence, 0–1 (null if not reported). */
  clarity: number | null;
  words: number;
  /** Was the first guess right, did they pick another, or did they edit it? */
  outcome: "first" | "alt" | "edited";
}

export type Granularity = "day" | "week";

export interface Bucket {
  start: number;
  /** Short axis label, e.g. "Sep 21". */
  label: string;
  /** Full label, e.g. "Week of Sep 21" or "Fri, Sep 26". */
  longLabel: string;
  count: number;
  clarity: number | null;
  firstRate: number | null;
}

const DAY = 86_400_000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Weeks start on Monday. */
function startOfWeek(t: number): number {
  const d = new Date(startOfDay(t));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

function addDays(t: number, n: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() + n); // calendar math, safe across daylight saving changes
  return d.getTime();
}

const fmt = (t: number, opts: Intl.DateTimeFormatOptions) => new Date(t).toLocaleDateString("en-US", opts);

function stats(list: ClarityEntry[]) {
  const scored = list.filter((e) => e.clarity !== null);
  return {
    count: list.length,
    clarity: scored.length ? scored.reduce((a, e) => a + (e.clarity as number), 0) / scored.length : null,
    firstRate: list.length ? list.filter((e) => e.outcome === "first").length / list.length : null,
  };
}

/** Days if the log is young, weeks once there are three or more weeks of history. */
export function autoGranularity(entries: ClarityEntry[], now = Date.now()): Granularity {
  if (!entries.length) return "day";
  const earliest = Math.min(...entries.map((e) => e.at));
  return now - earliest > 21 * DAY ? "week" : "day";
}

/** The last 14 days or last 12 weeks, oldest first, empty periods included. */
export function buckets(entries: ClarityEntry[], g: Granularity, now = Date.now()): Bucket[] {
  const span = g === "day" ? 14 : 12;
  const step = g === "day" ? 1 : 7;
  const last = g === "day" ? startOfDay(now) : startOfWeek(now);
  const out: Bucket[] = [];
  for (let i = span - 1; i >= 0; i--) {
    const start = addDays(last, -i * step);
    const end = addDays(start, step);
    const s = stats(entries.filter((e) => e.at >= start && e.at < end));
    out.push({
      start,
      label: fmt(start, { month: "short", day: "numeric" }),
      longLabel: g === "day" ? fmt(start, { weekday: "short", month: "short", day: "numeric" }) : `Week of ${fmt(start, { month: "short", day: "numeric" })}`,
      ...s,
    });
  }
  return out;
}

export interface Summary {
  last7: ReturnType<typeof stats>;
  prev7: ReturnType<typeof stats>;
  /** Change in clarity, in percentage points, vs the 7 days before. */
  deltaPts: number | null;
  total: number;
}

export function summarize(entries: ClarityEntry[], now = Date.now()): Summary {
  const cut = startOfDay(now) + DAY - 7 * DAY;
  const last7 = stats(entries.filter((e) => e.at >= cut && e.at <= now));
  const prev7 = stats(entries.filter((e) => e.at >= cut - 7 * DAY && e.at < cut));
  const deltaPts = last7.clarity !== null && prev7.clarity !== null ? Math.round((last7.clarity - prev7.clarity) * 100) : null;
  return { last7, prev7, deltaPts, total: entries.length };
}

export const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);

const OUTCOME_LABEL = { first: "first guess", alt: "picked another guess", edited: "edited" } as const;

export function toCsv(entries: ClarityEntry[]): string {
  const rows = [...entries]
    .sort((a, b) => a.at - b.at)
    .map((e) => [new Date(e.at).toISOString(), e.clarity === null ? "" : Math.round(e.clarity * 100), e.words, OUTCOME_LABEL[e.outcome]].join(","));
  return ["time,clarity_percent,words,how_it_was_confirmed", ...rows].join("\n") + "\n";
}

/** Plain text a person can paste into an email to their speech therapist. */
export function summaryText(entries: ClarityEntry[], g: Granularity, now = Date.now()): string {
  const rows = buckets(entries, g, now).filter((b) => b.count > 0);
  const first = rows[0]?.longLabel ?? "";
  const lines = [
    "Unmute clarity log",
    !rows.length ? "No entries yet" : rows.length === 1 ? first : `${first} to ${rows[rows.length - 1].longLabel}`,
    "",
    "This is a log of how clearly a speech recognizer understood my speech in everyday use. It is not a medical measurement.",
    "",
    ...rows
      .slice()
      .reverse()
      .map((b) => `${b.longLabel}: ${b.count} ${b.count === 1 ? "sentence" : "sentences"}, ${pct(b.clarity)} clarity, ${pct(b.firstRate)} understood on the first guess`),
  ];
  return lines.join("\n");
}

/** Believable example data, clearly labeled as such in the UI. Deterministic. */
export function exampleEntries(now = Date.now()): ClarityEntry[] {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const out: ClarityEntry[] = [];
  for (let day = 69; day >= 0; day--) {
    if (rand() < 0.3) continue; // not every day
    const trend = 0.5 + (69 - day) * 0.0021; // gradual, modest change
    const n = 2 + Math.floor(rand() * 6);
    for (let i = 0; i < n; i++) {
      const clarity = Math.max(0.2, Math.min(0.95, trend + (rand() - 0.5) * 0.22));
      const r = rand();
      out.push({
        at: startOfDay(now) - day * DAY + (9 + rand() * 11) * 3_600_000,
        clarity,
        words: 4 + Math.floor(rand() * 10),
        outcome: r < 0.45 + (69 - day) * 0.004 ? "first" : r < 0.85 ? "alt" : "edited",
      });
    }
  }
  return out.filter((e) => e.at <= now);
}
