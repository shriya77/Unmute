// Measures how well Unmute understands real dysarthric speech, using the
// app's own code: the same deAPI transcription, the same Gemini prompt, and
// the same instant-recall matcher.
//
//   npm run bench:fetch            # once: download TORGO audio (see torgo-fetch.ts)
//   npm run bench -- --dry-run     # show the plan and the number of API calls
//   npm run bench                  # run it
//
// For each speaker with dysarthria, it finds sentences they recorded at least
// twice. The first recording is treated as history: what the recognizer heard,
// paired with the sentence they meant (as if they'd confirmed it once in the
// app). A few other sentences are added to that history as distractors. The
// second recording is the test, scored three ways:
//
//   1. Whisper alone                   the raw transcript
//   2. Unmute, first time              Gemini reconstruction, no history
//   3. Unmute, said once before        instant recall, then Gemini with history
//
// Transcripts and model replies are cached in bench/cache, so re-running
// (for example after changing the matcher) costs nothing for clips already done.
//
// Options:
//   --per-speaker N    sentence pairs per speaker (default 8)
//   --distractors N    extra sentences in each speaker's history (default 6)
//   --speakers A,B     only these speakers (e.g. F03,M05)
//   --min-words N      shortest sentence to use (default 3)
//   --rpm N            transcription requests per minute to deAPI (default 1, safe on
//                      the free tier; it slows down further by itself if deAPI pushes back)
//   --local            transcribe with Whisper large-v3 on this computer
//                      (python scripts/whisper_server.py) instead of deAPI
//   --dry-run          print the plan, call nothing

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Reconstruction, ReconstructRequest, Transcript } from "../lib/types";
import type { Learned } from "../lib/recall";

// ── Options ─────────────────────────────────────────────────────

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}
const PER_SPEAKER = Number(arg("per-speaker", "8"));
const DISTRACTORS = Number(arg("distractors", "6"));
const MIN_WORDS = Number(arg("min-words", "3"));
const RPM = Number(arg("rpm", "1"));
const ONLY = arg("speakers", "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const DRY = process.argv.includes("--dry-run");
const LOCAL = process.argv.includes("--local");

const ROOT = process.cwd();
const DATA = join(ROOT, "bench", "torgo");
const CACHE = join(ROOT, "bench", "cache");
const RESULTS = join(ROOT, "bench", "results");

// ── Text scoring ────────────────────────────────────────────────

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** "93" → "ninety three", so a recognizer writing digits isn't scored as wrong. */
function numberWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ""}`;
  return String(n);
}

/** Contractions count the same as their long forms: "he's" = "he is", "can't" = "cannot". */
const CONTRACTIONS: [RegExp, string][] = [
  [/\bcan't\b/g, "can not"],
  [/\bcannot\b/g, "can not"],
  [/\bwon't\b/g, "will not"],
  [/n't\b/g, " not"],
  [/'re\b/g, " are"],
  [/'m\b/g, " am"],
  [/'ll\b/g, " will"],
  [/'ve\b/g, " have"],
  [/'d\b/g, " would"],
  [/\b(he|she|it|that|there|what|who|where|here)'s\b/g, "$1 is"],
];

export function norm(s: string): string {
  let t = s
    .replace(/\d+/g, (d) => numberWords(Number(d)))
    .replace(/-/g, " ")
    .toLowerCase()
    .replace(/[’‘]/g, "'");
  for (const [re, long] of CONTRACTIONS) t = t.replace(re, long);
  return t
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Word error rate of `hyp` against `ref`, 0 = perfect. Can exceed 1. */
export function wer(hyp: string, ref: string): number {
  const h = norm(hyp).split(" ").filter(Boolean);
  const r = norm(ref).split(" ").filter(Boolean);
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, i) => i);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}

const right = (hyp: string | undefined, ref: string) => !!hyp && norm(hyp) === norm(ref);

// ── The data ────────────────────────────────────────────────────

interface Clip {
  speaker: string;
  session: string;
  id: string;
  prompt: string;
  wav: string;
  seconds: number;
}

function wavSeconds(path: string): number {
  const b = readFileSync(path);
  if (b.toString("ascii", 0, 4) !== "RIFF") return 0;
  const byteRate = b.readUInt32LE(28);
  // Find the data chunk.
  let o = 12;
  while (o + 8 <= b.length) {
    const id = b.toString("ascii", o, o + 4);
    const size = b.readUInt32LE(o + 4);
    if (id === "data") return byteRate ? Math.min(size, b.length - o - 8) / byteRate : 0;
    o += 8 + size + (size % 2);
  }
  return 0;
}

/** Prompts that are instructions or picture descriptions, not read sentences. */
const usable = (p: string) => !/[[\]/]|\.jpg|\.bmp|xxx/i.test(p) && norm(p).split(" ").length >= MIN_WORDS;

export function scan(dir: string): Clip[] {
  const clips: Clip[] = [];
  if (!existsSync(dir)) return clips;
  for (const speaker of readdirSync(dir).filter((d) => /^[FM]\d\d$/.test(d)).sort()) {
    if (ONLY.length && !ONLY.includes(speaker)) continue;
    for (const session of readdirSync(join(dir, speaker)).sort()) {
      const base = join(dir, speaker, session);
      const prompts = join(base, "prompts");
      if (!existsSync(prompts)) continue;
      for (const f of readdirSync(prompts).filter((x) => x.endsWith(".txt")).sort()) {
        const id = basename(f, ".txt");
        const prompt = readFileSync(join(prompts, f), "utf8").replace(/\s+/g, " ").trim();
        if (!usable(prompt)) continue;
        const wav = ["wav_headMic", "wav_arrayMic"].map((m) => join(base, m, `${id}.wav`)).find((p) => existsSync(p) && statSync(p).size > 2000);
        if (!wav) continue;
        const seconds = wavSeconds(wav);
        if (seconds < 0.5 || seconds > 25) continue;
        clips.push({ speaker, session, id, prompt, wav, seconds });
      }
    }
  }
  return clips;
}

/** Deterministic shuffle, so the same data always gives the same sample. */
function shuffled<T>(items: T[], seed: string): T[] {
  let x = parseInt(createHash("sha1").update(seed).digest("hex").slice(0, 8), 16) || 1;
  const rand = () => ((x = (x * 16807) % 2147483647) - 1) / 2147483646;
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface Plan {
  speaker: string;
  pairs: { first: Clip; second: Clip }[];
  distractors: Clip[];
}

export function plan(clips: Clip[]): Plan[] {
  const bySpeaker = new Map<string, Clip[]>();
  for (const c of clips) bySpeaker.set(c.speaker, [...(bySpeaker.get(c.speaker) ?? []), c]);
  const plans: Plan[] = [];
  for (const [speaker, list] of bySpeaker) {
    const groups = new Map<string, Clip[]>();
    for (const c of list) groups.set(norm(c.prompt), [...(groups.get(norm(c.prompt)) ?? []), c]);
    const repeated = shuffled([...groups.values()].filter((g) => g.length >= 2), speaker);
    const pairs = repeated.slice(0, PER_SPEAKER).map((g) => ({ first: g[0], second: g[1] }));
    const used = new Set(pairs.map((p) => norm(p.first.prompt)));
    const distractors = shuffled([...groups.values()].filter((g) => !used.has(norm(g[0].prompt))), `${speaker}-d`)
      .slice(0, DISTRACTORS)
      .map((g) => g[0]);
    if (pairs.length) plans.push({ speaker, pairs, distractors });
  }
  return plans;
}

// ── Cached, paced API calls ─────────────────────────────────────

type Cache<T> = Record<string, T>;
const load = <T>(name: string): Cache<T> => {
  try {
    return JSON.parse(readFileSync(join(CACHE, name), "utf8")) as Cache<T>;
  } catch {
    return {};
  }
};
const save = (name: string, data: unknown) => writeFileSync(join(CACHE, name), JSON.stringify(data, null, 1));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** deAPI stopped accepting requests: stop, keep what's cached, report what's done. */
class OutOfQuota extends Error {}

/** First line of an error, without a whole HTML page. */
const brief = (err: unknown) => {
  const m = err instanceof Error ? err.message : String(err);
  return /<!doctype|<html/i.test(m) ? `${m.slice(0, m.search(/<!doctype|<html/i)).trim()} (blocked page)` : m.split("\n")[0];
};

// ── Run ─────────────────────────────────────────────────────────

interface Row {
  speaker: string;
  prompt: string;
  clip: string;
  seconds: number;
  heard: string;
  heardConfidence: number | null;
  whisper: { right: boolean; wer: number };
  cold: { top: string; right: boolean; top3: boolean; wer: number } | null;
  history: { top: string; right: boolean; top3: boolean; wer: number; instant: boolean; score: number | null } | null;
  ms: { transcribe: number | null; cold: number | null; history: number | null; recall: number };
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

async function main(): Promise<void> {
  try {
    process.loadEnvFile(join(ROOT, ".env.local"));
  } catch {
    /* use the environment as-is */
  }
  process.env.DEAPI_SLOW_POLL = "1"; // poll jobs gently: the free tier counts every request
  if (LOCAL && !process.env.UNMUTE_LOCAL_WHISPER) process.env.UNMUTE_LOCAL_WHISPER = "1";
  // Local and deAPI transcripts are cached separately, so results never mix.
  const useLocal = !!process.env.UNMUTE_LOCAL_WHISPER && process.env.UNMUTE_LOCAL_WHISPER !== "0";
  const cacheKey = (wav: string) => (useLocal ? `local:${relative(ROOT, wav)}` : relative(ROOT, wav));
  // Imported after the environment is loaded: these read it at import time.
  const { transcribe, deapiConfigured, DeapiError } = await import("../lib/server/deapi");
  const { reconstruct, geminiConfigured, PROMPT_VERSION } = await import("../lib/server/gemini");
  const { addLearned, isConfident, offerRecalled, recall, sameSentence } = await import("../lib/recall");

  const clips = scan(DATA);
  if (!clips.length) {
    console.error("No TORGO audio found in bench/torgo. Run `npm run bench:fetch` first.");
    process.exit(1);
  }
  const plans = plan(clips);
  const nTranscribe = plans.reduce((a, p) => a + p.pairs.length * 2 + p.distractors.length, 0);
  const nTests = plans.reduce((a, p) => a + p.pairs.length, 0);
  const tCache = load<Transcript>("transcripts.json");
  const cached = plans.flatMap((p) => [...p.pairs.flatMap((x) => [x.first, x.second]), ...p.distractors]).filter((c) => tCache[cacheKey(c.wav)]).length;

  console.log(`TORGO: ${clips.length} usable recordings of sentences (${MIN_WORDS}+ words).`);
  for (const p of plans) console.log(`  ${p.speaker}: ${p.pairs.length} sentences said twice, ${p.distractors.length} distractors`);
  console.log(`\nPlan: ${nTests} test sentences. ${nTranscribe} transcriptions (${cached} cached), up to ${nTests * 3} Gemini calls.`);
  console.log(
    useLocal
      ? `Transcribing with local Whisper (${process.env.UNMUTE_LOCAL_WHISPER === "1" ? "http://127.0.0.1:8765" : process.env.UNMUTE_LOCAL_WHISPER}).\n`
      : `Pacing deAPI at ${RPM} transcriptions per minute: about ${Math.ceil((nTranscribe - cached) / RPM)} minutes.\n`,
  );
  if (DRY) return;
  if ((!useLocal && !deapiConfigured()) || !geminiConfigured()) {
    console.error(`Needs ${useLocal ? "" : "DEAPI_API_KEY and "}GEMINI_API_KEY in .env.local (and UNMUTE_MOCK unset).`);
    process.exit(1);
  }
  mkdirSync(CACHE, { recursive: true });
  mkdirSync(RESULTS, { recursive: true });

  let lastCall = 0;
  let gap = useLocal ? 0 : 60_000 / RPM; // grows when deAPI pushes back
  let firewallStreak = 0;
  const heardOf = async (c: Clip): Promise<{ t: Transcript; ms: number | null }> => {
    const key = cacheKey(c.wav);
    if (tCache[key]) return { t: tCache[key], ms: null };
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + gap - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      try {
        const started = Date.now();
        const t = await transcribe(new Blob([readFileSync(c.wav)], { type: "audio/wav" }), `${c.id}.wav`);
        tCache[key] = t;
        firewallStreak = 0;
        save("transcripts.json", tCache);
        return { t, ms: Date.now() - started };
      } catch (err) {
        if (err instanceof DeapiError && err.status === 429) {
          // Repeated refusals mean a longer cap (hourly or daily), not the per-minute one.
          if ((err.retryAfter ?? 0) > 300 || attempt >= 4) {
            throw new OutOfQuota("deAPI keeps refusing requests, so this looks like the free tier's longer-term cap. Everything done so far is cached: run the same command again later (an hour, or tomorrow) and it picks up where it stopped.");
          }
          gap = Math.min(gap * 2, 180_000);
          const s = Math.max(err.retryAfter ?? 0, 30) + 5;
          console.log(`    deAPI rate limit: waiting ${s}s, then slowing to 1 request every ${Math.round(gap / 1000)}s`);
          await sleep(s * 1000);
          continue;
        }
        if (err instanceof DeapiError && err.status === 403) {
          // One refused clip is usually that file's bytes tripping the firewall: skip it.
          // Two in a row means the connection itself is blocked: stop.
          if (++firewallStreak >= 2) {
            throw new OutOfQuota(`${err.message}\nEverything done so far is cached: run the same command again once deAPI answers (check with: npm run deapi:check).`);
          }
          throw err;
        }
        throw err;
      }
    }
  };

  const rCache = load<Reconstruction>("reconstructions.json");
  const think = async (req: ReconstructRequest): Promise<{ r: Reconstruction; ms: number | null }> => {
    const key = createHash("sha1").update(JSON.stringify({ v: PROMPT_VERSION, req })).digest("hex");
    if (rCache[key]) return { r: rCache[key], ms: null };
    for (let attempt = 0; ; attempt++) {
      try {
        const started = Date.now();
        const r = await reconstruct(req);
        rCache[key] = r;
        save("reconstructions.json", rCache);
        return { r, ms: Date.now() - started };
      } catch (err) {
        if (attempt >= 2) throw err;
        await sleep(15_000);
      }
    }
  };

  const rows: Row[] = [];
  let stopped: string | null = null;
  try {
    for (const p of plans) {
      // History: what the recognizer heard the first time, paired with what they meant.
      let learned: Learned[] = [];
      const corrections: { heard: string; meant: string; at: number }[] = [];
      const history = [...p.pairs.map((x) => x.first), ...p.distractors];
      for (const [i, c] of history.entries()) {
        try {
          const { t } = await heardOf(c);
          learned = addLearned(learned, t.text, c.prompt, { now: i });
          if (norm(t.text) !== norm(c.prompt)) corrections.push({ heard: t.text, meant: c.prompt, at: i });
          console.log(`[${p.speaker} history ${i + 1}/${history.length}] "${c.prompt}" heard as "${t.text}"`);
        } catch (err) {
          if (err instanceof OutOfQuota) throw err;
          console.log(`[${p.speaker} history ${i + 1}/${history.length}] skipped: ${brief(err)}`);
        }
      }

      for (const [i, { second: c }] of p.pairs.entries()) {
        const tag = `[${p.speaker} test ${i + 1}/${p.pairs.length}]`;
        let heard: Transcript;
        let tMs: number | null;
        try {
          ({ t: heard, ms: tMs } = await heardOf(c));
        } catch (err) {
          if (err instanceof OutOfQuota) throw err;
          console.log(`${tag} skipped: ${brief(err)}`);
          continue;
        }
        const row: Row = {
          speaker: p.speaker,
          prompt: c.prompt,
          clip: relative(ROOT, c.wav),
          seconds: Math.round(c.seconds * 10) / 10,
          heard: heard.text,
          heardConfidence: heard.confidence,
          whisper: { right: right(heard.text, c.prompt), wer: wer(heard.text, c.prompt) },
          cold: null,
          history: null,
          ms: { transcribe: tMs, cold: null, history: null, recall: 0 },
        };

        // 2. Unmute, first time: no history at all.
        try {
          const { r, ms } = await think({ transcript: heard });
          const top = r.candidates[0]?.text ?? "";
          row.cold = { top, right: right(top, c.prompt), top3: r.candidates.some((x) => right(x.text, c.prompt)), wer: wer(top, c.prompt) };
          row.ms.cold = ms;
        } catch (err) {
          console.log(`${tag} Gemini failed (first time): ${err instanceof Error ? err.message : err}`);
        }

        // 3. Unmute, said once before: exactly what the app does.
        try {
          const started = performance.now();
          const matches = recall(heard.text, learned);
          row.ms.recall = Math.round((performance.now() - started) * 10) / 10;
          const topMatch = matches[0];
          let candidates: string[];
          let instant = false;
          let ms: number | null = null;
          const context: ReconstructRequest = { transcript: heard, corrections: corrections.slice(-25) };
          if (topMatch && isConfident(topMatch, heard.text)) {
            instant = true;
            candidates = matches.filter((m) => m.score >= 0.65).slice(0, 3).map((m) => m.meant);
            if (candidates.length < 3) {
              // The app fills the alternatives in the background.
              const { r } = await think({ ...context, likely: candidates });
              candidates = [...candidates, ...r.candidates.map((x) => x.text).filter((t) => !candidates.some((k) => sameSentence(k, t)))].slice(0, 3);
            }
          } else {
            const likely = matches.filter((m) => m.score >= 0.6).slice(0, 3).map((m) => m.meant);
            const res = await think({ ...context, likely });
            ms = res.ms;
            candidates = offerRecalled(res.r, topMatch).candidates.map((x) => x.text);
          }
          const top = candidates[0] ?? "";
          row.history = {
            top,
            right: right(top, c.prompt),
            top3: candidates.some((x) => right(x, c.prompt)),
            wer: wer(top, c.prompt),
            instant,
            score: topMatch ? Math.round(topMatch.score * 1000) / 1000 : null,
          };
          row.ms.history = ms;
        } catch (err) {
          console.log(`${tag} Gemini failed (with history): ${err instanceof Error ? err.message : err}`);
        }

        rows.push(row);
        const mark = (b: boolean | undefined) => (b ? "✓" : "✗");
        console.log(
          `${tag} "${c.prompt}"\n    whisper ${mark(row.whisper.right)} "${row.heard}"\n    first time ${mark(row.cold?.right)} "${row.cold?.top ?? "—"}"\n    said before ${mark(row.history?.right)} "${row.history?.top ?? "—"}"${row.history?.instant ? " (instant recall)" : ""}`,
        );
      }
    }
  } catch (err) {
    if (!(err instanceof OutOfQuota)) throw err;
    stopped = err.message;
    console.log(`\n${stopped}`);
    if (!rows.length) return;
  }

  // ── Report ────────────────────────────────────────────────────
  const both = rows.filter((r) => r.cold && r.history);
  const line = (label: string, xs: { right: boolean; top3?: boolean; wer: number }[], top3: boolean) =>
    `| ${label} | ${pct(xs.filter((x) => x.right).length, xs.length)} | ${top3 ? pct(xs.filter((x) => x.top3).length, xs.length) : "—"} | ${Math.round(mean(xs.map((x) => Math.min(x.wer, 1))) * 100)}% |`;
  const instant = both.filter((r) => r.history?.instant);
  const speakers = [...new Set(both.map((r) => r.speaker))];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const ms = (xs: (number | null)[]) => {
    const m = median(xs.filter((x): x is number => x !== null));
    return m === null ? "—" : `${(m / 1000).toFixed(1)} s`;
  };

  const md = [
    `# Unmute on real dysarthric speech`,
    ``,
    `${both.length} sentences from ${speakers.length} speakers with dysarthria in the TORGO database (${speakers.join(", ")}). Each sentence had been recorded once before; that earlier recording is the history. Transcription: ${useLocal ? "Whisper large-v3 run locally (faster-whisper), the model deAPI serves" : "deAPI WhisperLargeV3"}. ${new Date().toISOString().slice(0, 10)}.`,
    ``,
    `| | Exactly right | Right in the top 3 | Word error rate |`,
    `| --- | --- | --- | --- |`,
    line("Whisper alone", both.map((r) => r.whisper), false),
    line("Unmute, first time", both.map((r) => r.cold!), true),
    line("Unmute, said once before", both.map((r) => r.history!), true),
    ``,
    ...(stopped ? [`*Partial run: deAPI stopped accepting requests partway. Re-run the same command later to finish.*`, ``] : []),
    `Instant recall fired on ${instant.length} of ${both.length} sentences (${pct(instant.length, both.length)}), and was right ${instant.filter((r) => r.history?.right).length} of ${instant.length} times. Those skip the language model and play from saved audio.`,
    ``,
    `Median time: transcription ${ms(both.map((r) => r.ms.transcribe))}, Gemini ${ms(both.map((r) => r.ms.cold))}, instant recall ${median(both.map((r) => r.ms.recall))?.toFixed(1) ?? "—"} ms.`,
    ``,
    `## By speaker`,
    ``,
    `| Speaker | Sentences | Whisper alone | Unmute, first time | Unmute, said once before |`,
    `| --- | --- | --- | --- | --- |`,
    ...speakers.map((s) => {
      const xs = both.filter((r) => r.speaker === s);
      return `| ${s} | ${xs.length} | ${pct(xs.filter((r) => r.whisper.right).length, xs.length)} | ${pct(xs.filter((r) => r.cold!.right).length, xs.length)} | ${pct(xs.filter((r) => r.history!.right).length, xs.length)} |`;
    }),
    ``,
    `"Exactly right" means the top guess matches the prompt word for word, ignoring case and punctuation. Word error rate is capped at 100% per sentence. TORGO: Rudzicz, Namasivayam & Wolff (2012), Language Resources and Evaluation 46(4).`,
    ``,
  ].join("\n");

  writeFileSync(join(RESULTS, `${stamp}.json`), JSON.stringify({ options: { PER_SPEAKER, DISTRACTORS, MIN_WORDS }, rows }, null, 1));
  writeFileSync(join(RESULTS, `${stamp}.md`), md);
  writeFileSync(join(RESULTS, "latest.md"), md);
  console.log(`\n${md}\nSaved to bench/results/${stamp}.md and .json`);
}

if (process.argv[1] && /benchmark\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack : err);
    process.exit(1);
  });
}
