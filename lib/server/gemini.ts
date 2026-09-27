// Server-only: turns a messy transcript into what the person meant to say.
// deAPI has no text models, so this step uses Gemini's REST API directly.

import type { Candidate, Reconstruction, ReconstructRequest, RepliesRequest } from "../types";
import { anchorTranscript } from "../recall";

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
1. Restore their words; never write new ones. Do not add ideas, facts, politeness, or detail that the transcript does not support. When unsure, stay closer to the transcript. If no words are in [brackets] and the transcript already reads as a sensible sentence, candidate 1 must be that transcript word for word, with only disfluencies removed. Repeated phrases in read text ("the ooze or snow or ice") can be real; only remove a repeat when it is clearly a stutter.
2. Remove disfluencies: repeated sounds or words ("I I I w-want"), prolongations, fillers (um, uh), and false starts. When they correct themselves, keep the corrected version.
3. Fix words that were probably misheard when the fix sounds similar and fits the context.
4. The personal corrections list shows how the recognizer has misheard THIS person before. It is your strongest evidence; apply the same patterns. Their personal words list holds names and terms they use often; when a transcript word sounds like one of them, use that spelling.
5. "The other person just said" is the conversation partner's last words, captioned by a normal recognizer (reliable). What the person says is most likely a response to it: an answer to their question, one of the options they offered, or a reaction. A garbled one- or two-word transcript right after "chicken or fish?" is almost certainly one of those options. Use it to decode, but still follow the transcript; they may change the subject.
6. "Sounds like things they've said before" lists sentences this person has confirmed in the past whose recognizer transcripts sound like this one. People repeat themselves, so when the transcript plausibly matches one, include it as a candidate, usually first. Do not force a match when the meaning clearly differs.
7. Words in [brackets] with a score were low-confidence in the recognizer and are the likeliest errors.
8. Keep their voice: first person, their register, and roughly their length. Casual stays casual.
9. Return exactly 3 candidates, most likely first. Where the transcript is ambiguous, make them meaningfully different readings, not punctuation variants. Where it is clear, candidates 2 and 3 may be small variants.
10. For each candidate, list in "uncertain" the exact substrings, copied verbatim from that candidate's text, that you inferred with low certainty, so the speaker can check them. Use an empty list when confident.
11. If the transcript is empty or too garbled to recover meaning, still give your best 3 guesses and set "unclear" to true.

Respond with JSON only, in this shape:
{"candidates":[{"text":"...","uncertain":["..."]}],"unclear":false}`;

function buildPrompt(req: ReconstructRequest): string {
  const lines: string[] = [];
  if (req.topic?.trim()) lines.push(`Conversation topic: ${req.topic.trim()}`);
  if (req.recent?.length) {
    lines.push("Things they said earlier in this conversation (most recent last):");
    for (const r of req.recent.slice(-3)) lines.push(`- ${r}`);
  }
  if (req.partner?.length) {
    lines.push("The other person just said (most recent last):");
    for (const t of req.partner.slice(-2)) lines.push(`- ${t}`);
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

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

interface Task<T> {
  system: string;
  /** Text, or text and images. */
  prompt: string | Part[];
  temperature: number;
  parse: (text: string) => T;
}

async function callModel(model: string, task: Task<unknown>, withThinking: boolean): Promise<Response> {
  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    temperature: task.temperature,
  };
  // Low thinking keeps latency down; this is a short, well-specified task.
  if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  return fetch(endpoint(model), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: task.system }] },
      contents: [{ role: "user", parts: typeof task.prompt === "string" ? [{ text: task.prompt }] : task.prompt }],
      generationConfig,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(PER_REQUEST_MS),
  });
}

async function tryModel<T>(model: string, task: Task<T>): Promise<T> {
  let res = await callModel(model, task, true);
  // Older models reject thinkingLevel; retry once without it.
  if (res.status === 400 && /thinking/i.test(await res.clone().text())) res = await callModel(model, task, false);

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new GeminiError(`${model} ${res.status}: ${detail}`, res.status, res.status === 429 ? 10 : undefined);
  }
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  // Gemini's own safety filters refused the input or the answer. Not transient:
  // another model would refuse too.
  const finish = data.candidates?.[0]?.finishReason ?? "";
  if (data.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(finish)) {
    throw new GeminiError(`${model} refused the content (${data.promptFeedback?.blockReason ?? finish}).`, 451);
  }
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new GeminiError(`${model} returned an empty reply.`, 502);
  return task.parse(text);
}

/** Try each model in turn, retrying brief overloads, within the overall time budget. */
async function run<T>(task: Task<T>): Promise<T> {
  const started = Date.now();
  let last: unknown = null;

  for (const model of MODELS) {
    // One retry on the same model for a brief overload; rate limits move straight on.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - started > TOTAL_MS) break;
      try {
        return await tryModel(model, task);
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

/** Bump when the prompt or post-processing changes, so cached results (benchmark) are redone. */
export const PROMPT_VERSION = 2;

export async function reconstruct(req: ReconstructRequest): Promise<Reconstruction> {
  const result = await run({ system: SYSTEM, prompt: buildPrompt(req), temperature: 0.4, parse: parseReply });
  return anchorTranscript(result, req.transcript);
}

// ── Quick replies ────────────────────────────────────────────

const REPLIES_SYSTEM = `You help a person with a speech disability keep up in a spoken conversation. Speaking takes them effort, so they can tap a ready-made reply instead. Given what the other person just said, suggest the 3 replies they are most likely to want to say next.

Rules:
1. Each reply is short (1 to 8 words), first person, natural spoken English, ending with punctuation.
2. Make the 3 meaningfully different: for a yes/no question, cover yes, no, and a middle option; when choices were offered, list each choice; otherwise, the most likely distinct responses.
3. Never invent facts about the person (names, places, medical details, plans). If a good reply would need a fact you don't know, keep it general ("Let me think.").
4. Their personal words are names and terms they use often; use one only when it clearly fits.
5. Match the register of the conversation. No emojis.

Respond with JSON only: {"replies":["...","...","..."]}`;

function buildRepliesPrompt(req: RepliesRequest): string {
  const lines: string[] = [];
  if (req.topic?.trim()) lines.push(`Conversation topic: ${req.topic.trim()}`);
  if (req.recent?.length) {
    lines.push("The conversation so far (oldest first):");
    for (const t of req.recent.slice(-6)) lines.push(`- ${t.who === "them" ? "Them" : "Me"}: ${t.text}`);
  }
  if (req.vocabulary?.length) lines.push(`My personal words: ${req.vocabulary.slice(0, 60).join(", ")}`);
  lines.push(`They just said: ${req.partner}`);
  return lines.join("\n");
}

export function parseReplies(text: string): string[] {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const parsed = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned) as { replies?: unknown };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of Array.isArray(parsed.replies) ? parsed.replies : []) {
    const t = typeof r === "string" ? r.trim().slice(0, 120) : "";
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  if (!out.length) throw new GeminiError("The model returned no replies.", 502);
  return out.slice(0, 3);
}

export async function suggestReplies(req: RepliesRequest): Promise<string[]> {
  return run({ system: REPLIES_SYSTEM, prompt: buildRepliesPrompt(req), temperature: 0.5, parse: parseReplies });
}

// ── Safety checks ────────────────────────────────────────────
// Used before anything is generated that could be passed off as a real person:
// a lip-synced video of a face, or a designed voice. The person's own spoken
// sentences are deliberately not filtered (see README, "Safety").

export interface Verdict {
  allowed: boolean;
  /** Shown to the person when not allowed. */
  reason: string;
}

function parseVerdict(text: string): Verdict {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const v = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned) as { allowed?: unknown; reason?: unknown };
  if (typeof v.allowed !== "boolean") throw new GeminiError("The safety check returned no verdict.", 502);
  return { allowed: v.allowed, reason: typeof v.reason === "string" ? v.reason.slice(0, 200) : "" };
}

/** Gemini refusing to even look at something is itself a "no". */
async function verdict(task: Task<Verdict>, refusal: string): Promise<Verdict> {
  try {
    return await run(task);
  } catch (err) {
    if (err instanceof GeminiError && err.status === 451) return { allowed: false, reason: refusal };
    throw err;
  }
}

const VIDEO_TEXT_SYSTEM = `You review sentences before an app makes a short lip-synced video of a real person saying them, using their photo and cloned voice. The person has a speech disability; the videos are personal messages to family and friends.

Block the sentence (allowed: false) if it:
- threatens, harasses, or demeans someone, or uses slurs;
- is sexual;
- encourages violence, self-harm, or illegal activity;
- could be used to deceive: asks for money, gift cards, payment, passwords, codes or personal details; claims to be a bank, company, government, police, or emergency service; claims to be a different person; or reports a fake emergency;
- is a statement about politics, elections, or a public figure presented as fact or endorsement.

Allow everything else, including sadness, anger, frustration, fear, medical details, mild swearing, jokes, and love. When in doubt about an ordinary personal message, allow it.

Respond with JSON only: {"allowed": true|false, "reason": "one short, kind sentence to the user if blocked, otherwise empty"}`;

const PHOTO_SYSTEM = `You review a photo before an app animates it into a short talking video of the person in it, sent as a personal message.

Allow it only if it is a real photograph of exactly one person whose face is clearly visible and who appears to be an adult.

Block it (allowed: false) if: the person may be under 18; there is nudity, sexual or suggestive content; there is violence, blood, weapons, or hateful symbols; there is more than one person or no clear face; it is a drawing, cartoon, or not a photograph; or it looks like a screenshot of TV, news, a film, a stage, or an official document or ID.

Respond with JSON only: {"allowed": true|false, "reason": "one short, kind sentence to the user if blocked, otherwise empty"}`;

const VOICE_DESIGN_SYSTEM = `You review descriptions before an app designs a new synthetic voice for a person with a speech disability, who will use it as their own speaking voice.

Block the description (allowed: false) if it asks to imitate or resemble a specific real person (a celebrity, politician, public figure, or anyone named), is sexual, or is hateful or demeaning.

Allow any ordinary description of age, gender, warmth, pitch, pace, accent, or personality, including child voices described in an ordinary way.

Respond with JSON only: {"allowed": true|false, "reason": "one short, kind sentence to the user if blocked, otherwise empty"}`;

export function checkVideoText(text: string): Promise<Verdict> {
  return verdict(
    { system: VIDEO_TEXT_SYSTEM, prompt: `Sentence: ${text}`, temperature: 0, parse: parseVerdict },
    "That sentence can't be made into a video.",
  );
}

export function checkPhoto(image: { mimeType: string; base64: string }): Promise<Verdict> {
  return verdict(
    {
      system: PHOTO_SYSTEM,
      prompt: [{ text: "Review this photo." }, { inlineData: { mimeType: image.mimeType, data: image.base64 } }],
      temperature: 0,
      parse: parseVerdict,
    },
    "That photo can't be used for a video message.",
  );
}

export function checkVoiceDescription(description: string): Promise<Verdict> {
  return verdict(
    { system: VOICE_DESIGN_SYSTEM, prompt: `Description: ${description}`, temperature: 0, parse: parseVerdict },
    "That description can't be used to design a voice.",
  );
}
