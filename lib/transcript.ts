import type { HeardWord, Transcript } from "./types";

// deAPI's transcription result arrives in one of several shapes depending on
// the model and flags: a JSON object with `text` + `segments[].words[]`
// (word `score` is the confidence), a JSON string of that object, or plain
// text with optional "[00:00.000 --> 00:01.200]" timestamps. This turns any of
// them into one Transcript so the rest of the app never has to care.

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** Whisper reports log-probabilities (≤ 0) at segment level; convert to 0–1. */
function toConfidence(v: unknown): number | null {
  const n = num(v);
  if (n === null) return null;
  return n <= 0 ? clamp01(Math.exp(n)) : clamp01(n);
}

function stripTimestamps(text: string): string {
  return text
    .replace(/\[\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitWords(text: string, confidence: number | null): HeardWord[] {
  return text
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => ({ text: w, confidence }));
}

function findSegments(o: Obj): Obj[] | null {
  for (const candidate of [o.segments, (o.transcription as Obj | undefined)?.segments, (o.result as Obj | undefined)?.segments]) {
    if (Array.isArray(candidate)) return candidate.filter(isObj);
  }
  return null;
}

function fromObject(o: Obj): Transcript {
  // Some responses nest the payload one level down.
  for (const key of ["result", "transcription", "data"]) {
    const inner = o[key];
    if (isObj(inner) && (typeof inner.text === "string" || Array.isArray(inner.segments))) {
      return fromObject(inner);
    }
    if (typeof inner === "string" && !("text" in o) && !("segments" in o)) {
      return normalizeTranscript(inner);
    }
  }

  const segments = findSegments(o) ?? [];
  const words: HeardWord[] = [];

  for (const seg of segments) {
    const segWords = Array.isArray(seg.words) ? seg.words.filter(isObj) : [];
    if (segWords.length > 0) {
      for (const w of segWords) {
        const text = String(w.word ?? w.text ?? "").trim();
        if (!text) continue;
        words.push({ text, confidence: toConfidence(w.score ?? w.probability ?? w.confidence) });
      }
    } else {
      const segConf = toConfidence(seg.confidence ?? seg.avg_logprob);
      words.push(...splitWords(String(seg.text ?? ""), segConf));
    }
  }

  let text = typeof o.text === "string" ? stripTimestamps(o.text) : "";
  if (!text && segments.length) text = segments.map((s) => String(s.text ?? "").trim()).join(" ").trim();
  if (words.length === 0 && text) words.push(...splitWords(text, null));

  return finish(text, words, typeof o.language === "string" ? o.language : null);
}

function finish(text: string, words: HeardWord[], language: string | null): Transcript {
  const known = words.map((w) => w.confidence).filter((c): c is number => c !== null);
  const confidence = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  return { text: text || words.map((w) => w.text).join(" "), words, confidence, language };
}

export function normalizeTranscript(raw: unknown): Transcript {
  if (raw == null) return finish("", [], null);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return normalizeTranscript(JSON.parse(trimmed));
      } catch {
        /* fall through: plain text that happens to start with a bracket */
      }
    }
    const text = stripTimestamps(trimmed);
    return finish(text, splitWords(text, null), null);
  }
  if (Array.isArray(raw)) return fromObject({ segments: raw });
  if (isObj(raw)) return fromObject(raw);
  return finish(String(raw), splitWords(String(raw), null), null);
}
