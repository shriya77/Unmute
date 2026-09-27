// Instant recall: match a new transcript against sentences this person has
// said and confirmed before.
//
// A recognizer trained on typical speech mishears a given person in fairly
// consistent ways. So what it heard the last time someone said "I need my
// inhaler" is the best predictor of what it will hear next time, even if that
// transcript is nonsense. Matching is phonetic and runs entirely in the
// browser: no language model, no network, a few milliseconds.
//
// Pure functions only, so it's easy to test.

import type { Reconstruction, Transcript } from "./types";

export interface Learned {
  /** The sentence the person confirmed. */
  meant: string;
  /** Distinct transcripts that turned out to mean `meant`, most recent last. */
  heard: string[];
  /** How many times it has been confirmed. */
  count: number;
  lastAt: number;
  /** Taught on purpose, rather than learned from use. */
  taught?: boolean;
}

export interface RecallMatch {
  meant: string;
  score: number;
  count: number;
  taught: boolean;
}

export const MAX_HEARD = 8;

const FILLERS = new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "eh", "hmm", "hm", "mm", "mmm"]);

/**
 * Lowercase words with disfluencies removed: fillers, cut-off fragments ("w-"),
 * stuttered starts ("w-w-want"), lone consonants, and immediate repeats.
 */
export function cleanWords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\- ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (const raw of tokens) {
    if (/^[a-z]+-$/.test(raw)) continue; // cut off: "w-"
    let t = raw.replace(/^[-']+|[-']+$/g, "");
    const parts = t.split("-").filter(Boolean);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      // "w-w-want" / "wa-want" → "want"; otherwise join a compound ("ice-cream").
      t = parts.slice(0, -1).every((p) => last.startsWith(p)) ? last : parts.join("");
    }
    if (!t || FILLERS.has(t)) continue;
    if (t.length === 1 && !/[aio0-9]/.test(t)) continue;
    if (out[out.length - 1] === t) continue;
    out.push(t);
  }
  return out;
}

/**
 * A rough sound code for one word. Spelling variants collapse ("know"/"no",
 * "phone"/"fone"), vowels after the first sound are dropped, and voiced and
 * unvoiced pairs (b/p, d/t, g/k, v/f, z/s) are merged on purpose: blurred
 * voicing is one of the most common features of dysarthric speech.
 */
export function soundCode(word: string): string {
  let s = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!s) return "";
  s = s
    .replace(/^(kn|gn|pn)/, "n")
    .replace(/^wr/, "r")
    .replace(/^x/, "s")
    .replace(/^wh/, "w")
    .replace(/mb$/, "m")
    .replace(/x/g, "ks")
    .replace(/sch/g, "SK")
    .replace(/tch|ch|sh/g, "X")
    .replace(/th/g, "0")
    .replace(/ph/g, "F")
    .replace(/gh(?![aeiou])/g, "")
    .replace(/ck/g, "K")
    .replace(/c(?=[eiy])/g, "S")
    .replace(/c|q/g, "K")
    .replace(/dg(?=[eiy])/g, "X");

  const MAP: Record<string, string> = {
    b: "P", p: "P", d: "T", t: "T", g: "K", k: "K", v: "F", f: "F", s: "S", z: "S",
    j: "X", m: "M", n: "N", l: "L", r: "R",
  };
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    let code: string;
    if (/[A-Z0]/.test(ch) || /[0-9]/.test(ch)) code = ch;
    else if ("aeiou".includes(ch)) code = i === 0 ? "A" : "";
    else if (ch === "y") code = i === 0 ? "Y" : "";
    else if (ch === "w") code = i === 0 ? "W" : "";
    else if (ch === "h") code = "";
    else code = MAP[ch] ?? "";
    if (code && out[out.length - 1] !== code) out += code;
  }
  return out || "A"; // all vowels and h: "hey", "a"
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const ratio = (a: string, b: string) => (!a.length && !b.length ? 1 : 1 - levenshtein(a, b) / Math.max(a.length, b.length));

/** A prepared form of a sentence, so each stored phrase is only encoded once per search. */
export interface Encoded {
  /** Consonant skeleton with word breaks removed: recognizers split words
   *  unpredictably ("I need" / "and eat"), but the consonants survive. */
  skeleton: string;
  sound: string;
  letters: string;
}

export function encode(text: string): Encoded {
  const words = cleanWords(text);
  const sound = words.map(soundCode).join("");
  return { skeleton: sound.replace(/[AWY]/g, "").replace(/(.)\1+/g, "$1"), sound, letters: words.join("") };
}

/** How alike two sentences sound, 0–1. Mostly by consonant shape, partly by spelling. */
export function similarity(a: string | Encoded, b: string | Encoded): number {
  const ea = typeof a === "string" ? encode(a) : a;
  const eb = typeof b === "string" ? encode(b) : b;
  if (!ea.letters || !eb.letters) return 0;
  return 0.5 * ratio(ea.skeleton, eb.skeleton) + 0.25 * ratio(ea.sound, eb.sound) + 0.25 * ratio(ea.letters, eb.letters);
}

/**
 * Strong enough to show first without asking the language model. Very short
 * utterances ("yes", "no") need a closer match, since there's less to go on.
 */
export function isConfident(match: RecallMatch, heard: string): boolean {
  return match.score >= (encode(heard).skeleton.length < 4 ? 0.9 : 0.8);
}

/** Learned sentences that sound like `heard`, best first. */
export function recall(heard: string, learned: Learned[], opts: { min?: number; limit?: number } = {}): RecallMatch[] {
  const { min = 0.5, limit = 5 } = opts;
  const target = encode(heard);
  if (!target.letters) return [];
  const out: RecallMatch[] = [];
  for (const l of learned) {
    let score = similarity(target, encode(l.meant));
    for (const h of l.heard) score = Math.max(score, similarity(target, encode(h)));
    if (score >= min) out.push({ meant: l.meant, score, count: l.count, taught: !!l.taught });
  }
  // Ties go to what they say more often.
  return out.sort((a, b) => b.score - a.score || b.count - a.count).slice(0, limit);
}

const key = (s: string) => cleanWords(s).join(" ");

/** Add one confirmed (heard → meant) pair. Returns a new list. */
export function addLearned(list: Learned[], heard: string, meant: string, opts: { taught?: boolean; now?: number; max?: number } = {}): Learned[] {
  const { taught = false, now = Date.now(), max = 300 } = opts;
  const m = meant.trim();
  if (!key(m)) return list;
  const h = heard.trim();
  const i = list.findIndex((l) => key(l.meant) === key(m));
  const prev = i >= 0 ? list[i] : null;
  const heardList = prev ? prev.heard.filter((x) => key(x) !== key(h)) : [];
  if (key(h)) heardList.push(h);
  const entry: Learned = {
    meant: prev?.meant ?? m,
    heard: heardList.slice(-MAX_HEARD),
    count: (prev?.count ?? 0) + 1,
    lastAt: now,
    taught: taught || prev?.taught || undefined,
  };
  const rest = list.filter((_, j) => j !== i);
  const next = [...rest, entry];
  if (next.length <= max) return next;
  // Over the cap: drop the least recently used, keeping taught phrases longest.
  const order = [...next].sort((a, b) => Number(!!a.taught) - Number(!!b.taught) || a.lastAt - b.lastAt);
  const drop = new Set(order.slice(0, next.length - max));
  return next.filter((l) => !drop.has(l));
}

/** True when two sentences are the same words, ignoring case, punctuation and disfluencies. */
export const sameSentence = (a: string, b: string) => key(a) === key(b);

/** Make sure a close remembered sentence is offered, even if the model didn't suggest it. */
export function offerRecalled(result: Reconstruction, match: RecallMatch | undefined): Reconstruction {
  if (!match || match.score < 0.7 || result.candidates.some((c) => sameSentence(c.text, match.meant))) return result;
  const [first, ...rest] = result.candidates;
  return { ...result, candidates: [first, { text: match.meant, uncertain: [] }, ...rest].slice(0, 3) };
}

const FILLER_WORDS = /^(um+|uh+|uhm|erm?|ah+|hmm+|mm+)[,.!?]*$/i;

/**
 * The transcript as a sentence to offer: fillers, cut-off fragments ("w-") and
 * immediate repeats removed, original spelling and capitals kept.
 */
export function tidyTranscript(text: string): string {
  const out: string[] = [];
  for (const raw of text.trim().split(/\s+/)) {
    if (!raw || FILLER_WORDS.test(raw) || /^[a-z]+-$/i.test(raw)) continue;
    const bare = raw.toLowerCase().replace(/[^a-z0-9']/g, "");
    const prev = out.length ? out[out.length - 1].toLowerCase().replace(/[^a-z0-9']/g, "") : null;
    if (bare && bare === prev) continue;
    out.push(raw);
  }
  let t = out.join(" ").replace(/^[,.;:\s]+/, "");
  if (!t) return "";
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?]$/.test(t)) t = t.replace(/[,;:]$/, "") + ".";
  return t;
}

/** Recognizer confidence at or above which its transcript is trusted over the model's rewrite. */
export const TRUST_TRANSCRIPT = 0.85;
/** Below this, the transcript is too garbled to be worth offering as a choice. */
export const OFFER_TRANSCRIPT = 0.6;

/**
 * Keep the language model honest about what was actually heard. On real
 * dysarthric speech the model sometimes "fixes" a transcript that was already
 * right (dropping a word it took for a stutter, or inventing one), and never
 * offered the original as an alternative. So:
 * - a high-confidence transcript goes first;
 * - a middling one is always among the three choices;
 * - a low-confidence one is left to the model.
 */
export function anchorTranscript(result: Reconstruction, heard: Transcript): Reconstruction {
  const tidy = tidyTranscript(heard.text);
  if (!tidy) return result;
  const conf = heard.confidence;
  const cands = result.candidates;
  const at = cands.findIndex((c) => sameSentence(c.text, tidy));
  const mine = { text: tidy, uncertain: [] as string[] };

  if (conf !== null && conf >= TRUST_TRANSCRIPT) {
    const rest = cands.filter((_, i) => i !== at);
    return { ...result, candidates: [at >= 0 ? cands[at] : mine, ...rest].slice(0, 3) };
  }
  if (at >= 0 || (conf !== null && conf < OFFER_TRANSCRIPT)) return result;
  return { ...result, candidates: [...cands.slice(0, 2), mine] };
}
