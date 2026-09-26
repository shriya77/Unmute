// Server-only: turns a messy transcript into what the person meant to say.
// deAPI has no text models, so this step uses Gemini's REST API directly.

import type { Candidate, Reconstruction, ReconstructRequest } from "../types";

// Tried in order. Popular models return 503 under load, so a busy primary
// falls through to the next one instead of failing the request.
const MODELS = [
  process.env.GEMINI_MODEL || "gemini-3.8-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.5-flash,gemini-3.1-flash-lite").split(","),
]
  .map((m) => m.trim())
  .filter((m, i, all) => m && all.indexOf(m) === i);

const endpoint = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const TRANSIENT = new Set([429, 500, 502, 503, 504]);
const PER_REQUEST_MS = 12_000;
const TOTAL_MS = 25_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function geminiConfigured(): boolean {
  return !!process.env.GEMINI_API_KEY && process.env.UNMUTE_MOCK !== "1";
}

export class GeminiError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

const SYSTEM = `You help a person with a speech disability be understood. They may have dysarthria (from Parkinson's, ALS, stroke, MS or cerebral palsy), a stutter, or aphasia. A speech recognizer transcribed what they just said. Recognizers are trained on typical speech, so the transcript may contain misheard words, fragments, repeated sounds, fillers or blocks.

Your job is to recover the sentence they most likely intended to say.

Rules:
1. Restore their words; never write new ones. Do not add ideas, facts, politeness, or detail that the transcript does not support. When unsure, stay closer to the transcript.
2. Remove disfluencies: repeated sounds or words ("I I I w-want"), prolongations, fillers (um, uh), and false starts. When they correct themselves, keep the corrected version.
3. Fix words that were probably misheard when the fix sounds similar and fits the context.
4. The personal corrections list shows how the recognizer has misheard THIS person before. It is your strongest evidence; apply the same patterns. Their personal words list holds names and terms they use often; when a transcript word sounds like one of them, use that spelling.
5. "Sounds like things they've said before" lists sentences this person has confirmed in the past whose recognizer transcripts sound like this one. People repeat themselves, so when the transcript plausibly matches one, include it as a candidate, usually first. Do not force a match when the meaning clearly differs.
6. Words in [brackets] with a score were low-confidence in the recognizer and are the likeliest errors.
7. Keep their voice: first person, their register, and roughly their length. Casual stays casual.
8. Return exactly 3 candidates, most likely first. Where the transcript is ambiguous, make them meaningfully different readings, not punctuation variants. Where it is clear, candidates 2 and 3 may be small variants.
9. For each candidate, list in "uncertain" the exact substrings, copied verbatim from that candidate's text, that you inferred with low certainty, so the speaker can check them. Use an empty list when confident.
10. If the transcript is empty or too garbled to recover meaning, still give your best 3 guesses and set "unclear" to true.

Respond with JSON only, in this shape:
{"candidates":[{"text":"...","uncertain":["..."]}],"unclear":false}`;

function buildPrompt(req: ReconstructRequest): string {
  const lines: string[] = [];
  if (req.topic?.trim()) lines.push(`Conversation topic: ${req.topic.trim()}`);
  if (req.recent?.length) {
    lines.push("Things they said earlier in this conversation (most recent last):");
    for (const r of req.recent.slice(-3)) lines.push(`- ${r}`);
  }
  if (req.vocabulary?.length) {
    lines.push(`Their personal words: ${req.vocabulary.slice(0, 100).join(", ")}`);
  }
  if (req.corrections?.length) {
    lines.push("Personal corrections (recognizer heard → they meant):");
    for (const c of req.corrections.slice(-25)) lines.push(`- "${c.heard}" → "${c.meant}"`);
  }
  if (req.likely?.length) {
    lines.push("Sounds like things they've said before (closest first):");
    for (const l of req.likely.slice(0, 3)) lines.push(`- ${l}`);
  }
  const annotated = req.transcript.words
    .map((w) => (w.confidence !== null && w.confidence < 0.6 ? `[${w.text} ${w.confidence.toFixed(2)}]` : w.text))
    .join(" ");
  lines.push(`Transcript: ${annotated || req.transcript.text || "(empty)"}`);
  return lines.join("\n");
}

function parseReply(text: string): Reconstruction {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const parsed = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned) as {
    candidates?: unknown;
    unclear?: unknown;
  };

  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const c of Array.isArray(parsed.candidates) ? parsed.candidates : []) {
    const t = typeof c === "string" ? c : typeof c?.text === "string" ? c.text : "";
    const textClean = t.trim();
    if (!textClean || seen.has(textClean.toLowerCase())) continue;
    seen.add(textClean.toLowerCase());
    const uncertain = Array.isArray(c?.uncertain)
      ? (c.uncertain as unknown[]).filter((u): u is string => typeof u === "string" && !!u.trim() && textClean.toLowerCase().includes(u.trim().toLowerCase()))
      : [];
    candidates.push({ text: textClean, uncertain });
  }
  if (!candidates.length) throw new GeminiError("The model returned no usable sentence.", 502);
  return { candidates: candidates.slice(0, 3), unclear: parsed.unclear === true };
}

async function callModel(model: string, req: ReconstructRequest, withThinking: boolean): Promise<Response> {
  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    temperature: 0.4,
  };
  // Low thinking keeps latency down; this is a short, well-specified task.
  if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  return fetch(endpoint(model), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: buildPrompt(req) }] }],
      generationConfig,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(PER_REQUEST_MS),
  });
}

async function tryModel(model: string, req: ReconstructRequest): Promise<Reconstruction> {
  let res = await callModel(model, req, true);
  // Older models reject thinkingLevel; retry once without it.
  if (res.status === 400 && /thinking/i.test(await res.clone().text())) res = await callModel(model, req, false);

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new GeminiError(`${model} ${res.status}: ${detail}`, res.status, res.status === 429 ? 10 : undefined);
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new GeminiError(`${model} returned an empty reply.`, 502);
  return parseReply(text);
}

export async function reconstruct(req: ReconstructRequest): Promise<Reconstruction> {
  const started = Date.now();
  let last: unknown = null;

  for (const model of MODELS) {
    // One retry on the same model for a brief overload; rate limits move straight on.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - started > TOTAL_MS) break;
      try {
        return await tryModel(model, req);
      } catch (err) {
        last = err;
        const status = err instanceof GeminiError ? err.status : 0; // 0 = timeout, network, or bad JSON
        const transient = status === 0 || TRANSIENT.has(status);
        if (!transient) throw err; // bad key, bad request: another model won't help
        console.warn(`[gemini] ${model} attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
        if (status === 429 || attempt === 1) break;
        await sleep(700);
      }
    }
  }
  if (last instanceof GeminiError) throw last;
  throw new GeminiError("The language model didn't respond.", 503);
}
