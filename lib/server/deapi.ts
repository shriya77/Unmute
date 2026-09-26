// Server-only client for deAPI (https://docs.deapi.ai).
// Every inference call is async: POST returns a request_id, then we poll
// GET /jobs/{id} until it is done. Never import this from a client component —
// it reads the secret key.

import { normalizeTranscript } from "../transcript";
import type { Transcript } from "../types";

const BASE = (process.env.DEAPI_BASE_URL || "https://api.deapi.ai/api/v2").replace(/\/$/, "");
const TRANSCRIBE_MODEL = process.env.DEAPI_TRANSCRIBE_MODEL || "WhisperLargeV3Ct2";
const TTS_MODEL = process.env.DEAPI_TTS_MODEL || "Qwen3_TTS_12Hz_1_7B_Base";
const DESIGN_MODEL = process.env.DEAPI_DESIGN_MODEL || "Qwen3_TTS_12Hz_1_7B_VoiceDesign";
const VIDEO_MODEL = process.env.DEAPI_VIDEO_MODEL || "Ltx2_5_22B_Dist_INT8";

export class DeapiError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "DeapiError";
  }
}

export function deapiConfigured(): boolean {
  return !!process.env.DEAPI_API_KEY && process.env.UNMUTE_MOCK !== "1";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Json = Record<string, unknown>;

async function call(path: string, init: RequestInit, attempt = 0): Promise<Json> {
  const key = process.env.DEAPI_API_KEY;
  if (!key) throw new DeapiError("DEAPI_API_KEY is not set.", 500);

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...init.headers },
    cache: "no-store",
  });

  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after")) || 6;
    // One quiet retry for short waits; otherwise tell the user how long.
    if (attempt === 0 && wait <= 8) {
      await sleep(wait * 1000);
      return call(path, init, 1);
    }
    throw new DeapiError(`The voice service is busy. Try again in ${wait} seconds.`, 429, wait);
  }

  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }

  if (!res.ok) {
    const b = (body && typeof body === "object" ? body : {}) as Json;
    const detail =
      (typeof b.message === "string" && b.message) ||
      (typeof b.error === "string" && b.error) ||
      (typeof body === "string" && body.slice(0, 200)) ||
      res.statusText;
    throw new DeapiError(`deAPI ${res.status}: ${detail}`, res.status);
  }
  return (body && typeof body === "object" ? body : { raw: body }) as Json;
}

function requestIdOf(body: Json): string {
  const data = (body.data ?? body) as Json;
  const id = data.request_id ?? data.requestId;
  if (typeof id !== "string") throw new DeapiError("deAPI did not return a request id.", 502);
  return id;
}

/**
 * Poll a job until it finishes. Backs off gradually: the jobs endpoint counts
 * against the (small, on the free tier) daily request quota.
 */
async function waitForJob(id: string, timeoutMs: number): Promise<Json> {
  const started = Date.now();
  const schedule = [900, 900, 1200, 1500, 2000, 2500, 3000];
  for (let i = 0; ; i++) {
    await sleep(schedule[Math.min(i, schedule.length - 1)]);
    const body = await call(`/jobs/${encodeURIComponent(id)}`, { method: "GET" });
    const data = (body.data ?? body) as Json;
    const status = String(data.status ?? "").toLowerCase();
    if (status === "done" || status === "completed") return data;
    if (status === "error" || status === "failed") {
      const reason = data.error_reason ?? data.error_code ?? data.error ?? "unknown error";
      throw new DeapiError(`The voice service couldn't finish that (${String(reason)}).`, 502);
    }
    if (Date.now() - started > timeoutMs) {
      throw new DeapiError("The voice service took too long. Try again.", 504);
    }
  }
}

// ---- Model metadata (cached per server process) -------------------------

interface ModelLanguage {
  slug: string;
  name: string;
}
interface Model {
  slug: string;
  languages?: ModelLanguage[];
  info?: { limits?: Record<string, unknown>; defaults?: Record<string, unknown> } | [];
}

/** A model's published limits and defaults (empty if the list is unavailable). */
async function modelInfo(slug: string): Promise<{ limits: Record<string, unknown>; defaults: Record<string, unknown> }> {
  try {
    const model = (await listModels()).find((m) => m.slug === slug);
    const info = model?.info && !Array.isArray(model.info) ? model.info : undefined;
    return { limits: info?.limits ?? {}, defaults: info?.defaults ?? {} };
  } catch {
    return { limits: {}, defaults: {} };
  }
}

const numOr = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

let modelsCache: { at: number; models: Model[] } | null = null;

async function listModels(): Promise<Model[]> {
  if (modelsCache && Date.now() - modelsCache.at < 60 * 60 * 1000) return modelsCache.models;
  const models: Model[] = [];
  for (let page = 1; page <= 6; page++) {
    const body = await call(`/models?limit=50&page=${page}`, { method: "GET" });
    const data = Array.isArray(body.data) ? (body.data as Model[]) : [];
    models.push(...data);
    const meta = (body.meta ?? {}) as Json;
    const last = typeof meta.last_page === "number" ? meta.last_page : page;
    if (page >= last || data.length === 0) break;
  }
  modelsCache = { at: Date.now(), models };
  return models;
}

const langCache = new Map<string, string>();

/** The `lang` slug a TTS model expects for English (e.g. "en-us" or "English"). */
async function englishSlug(modelSlug: string): Promise<string> {
  if (process.env.DEAPI_TTS_LANG) return process.env.DEAPI_TTS_LANG;
  const cached = langCache.get(modelSlug);
  if (cached) return cached;
  let slug = "English";
  try {
    const model = (await listModels()).find((m) => m.slug === modelSlug);
    const en = model?.languages?.find((l) => /^en/i.test(l.slug) || /english/i.test(l.name));
    if (en) slug = en.slug;
  } catch {
    /* keep the default */
  }
  langCache.set(modelSlug, slug);
  return slug;
}

/**
 * TTS models reject very short text (Qwen3 needs 10+ characters), which would
 * break "Yes." or "No.". Pad with a trailing pause, which is spoken as silence.
 */
async function speakable(text: string, modelSlug: string): Promise<string> {
  const min = numOr((await modelInfo(modelSlug)).limits.min_text, 10);
  let out = text;
  while (out.length < min) out += " ...";
  return out;
}

// ---- Public operations -----------------------------------------------------

async function readResult(job: Json): Promise<unknown> {
  if (job.result != null && job.result !== "") return job.result;
  if (typeof job.result_url === "string") {
    const res = await fetch(job.result_url, { cache: "no-store" });
    if (!res.ok) throw new DeapiError(`Couldn't download the result (${res.status}).`, 502);
    return res.text();
  }
  return null;
}

/** Speech → text with per-word confidence. */
export async function transcribe(audio: Blob, filename = "speech.wav"): Promise<Transcript> {
  const build = (tsLevel: "word" | "segment") => {
    const form = new FormData();
    form.append("model", TRANSCRIBE_MODEL);
    form.append("source_file", audio, filename);
    form.append("include_ts", "true");
    form.append("ts_level", tsLevel);
    form.append("lang", "en");
    form.append("return_result_in_response", "true");
    return form;
  };

  let submitted: Json;
  try {
    submitted = await call("/audio/transcriptions", { method: "POST", body: build("word") });
  } catch (err) {
    // A model that doesn't publish word-level timestamps rejects ts_level=word.
    if (err instanceof DeapiError && err.status === 422) {
      submitted = await call("/audio/transcriptions", { method: "POST", body: build("segment") });
    } else {
      throw err;
    }
  }

  const job = await waitForJob(requestIdOf(submitted), 60_000);
  return normalizeTranscript(await readResult(job));
}

/** Text → speech in the user's cloned voice. Returns the audio bytes. */
export async function speakInVoice(opts: {
  text: string;
  refAudio: Blob;
  refText?: string;
}): Promise<{ audio: ArrayBuffer; contentType: string }> {
  const form = new FormData();
  form.append("model", TTS_MODEL);
  form.append("mode", "voice_clone");
  form.append("text", await speakable(opts.text, TTS_MODEL));
  form.append("lang", await englishSlug(TTS_MODEL));
  form.append("format", "mp3");
  form.append("speed", "1");
  form.append("sample_rate", "24000");
  form.append("ref_audio", opts.refAudio, "voice.wav");
  if (opts.refText) form.append("ref_text", opts.refText);

  const submitted = await call("/audio/speech", { method: "POST", body: form });
  const job = await waitForJob(requestIdOf(submitted), 90_000);

  const url = typeof job.result_url === "string" ? job.result_url : null;
  if (!url) throw new DeapiError("The voice service returned no audio.", 502);

  // Proxied through our server so the browser gets same-origin audio it can
  // analyse for the waveform (cross-origin audio plays silent in Web Audio).
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new DeapiError(`Couldn't download the audio (${res.status}).`, 502);
  return { audio: await res.arrayBuffer(), contentType: res.headers.get("content-type") || "audio/mpeg" };
}

/**
 * Text → speech in a brand-new voice made from a description. Used to create
 * a voice for someone who has no earlier recording to clone. The result then
 * becomes their voice sample, so every later sentence sounds the same.
 */
export async function designVoice(opts: { description: string; text: string }): Promise<{ audio: ArrayBuffer; contentType: string }> {
  const form = new FormData();
  form.append("model", DESIGN_MODEL);
  form.append("mode", "voice_design");
  form.append("instruct", opts.description);
  form.append("text", await speakable(opts.text, DESIGN_MODEL));
  form.append("lang", await englishSlug(DESIGN_MODEL));
  form.append("format", "mp3");
  form.append("speed", "1");
  form.append("sample_rate", "24000");

  const submitted = await call("/audio/speech", { method: "POST", body: form });
  const job = await waitForJob(requestIdOf(submitted), 90_000);
  const url = typeof job.result_url === "string" ? job.result_url : null;
  if (!url) throw new DeapiError("The voice service returned no audio.", 502);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new DeapiError(`Couldn't download the audio (${res.status}).`, 502);
  return { audio: await res.arrayBuffer(), contentType: res.headers.get("content-type") || "audio/mpeg" };
}

// ---- Video messages (lip-synced video from a photo + the spoken audio) -----

export class VideoTooLong extends DeapiError {}

/** Fit width × height into the model's size rules, keeping the aspect ratio. */
function fitDims(w: number, h: number, lim: Record<string, unknown>): { width: number; height: number } {
  const mult = numOr(lim.dimension_multiple, 64);
  const minSide = numOr(lim.min_side ?? lim.min_width, 512);
  const maxSide = numOr(lim.max_side ?? lim.max_width, 1344);
  const maxPx = numOr(lim.max_pixels, 1_032_192);
  let W = w;
  let H = h;
  const up = Math.max(1, minSide / Math.min(W, H));
  W *= up;
  H *= up;
  const down = Math.min(1, maxSide / Math.max(W, H), Math.sqrt(maxPx / (W * H)));
  W *= down;
  H *= down;
  const snap = (v: number) => Math.max(minSide, Math.floor(v / mult) * mult);
  return { width: snap(W), height: snap(H) };
}

/**
 * Start a lip-synced video: the photo is the first frame, the audio (the
 * sentence in the person's cloned voice) drives the mouth. Returns the job id;
 * the browser polls for it, because generation can take minutes.
 */
export async function startVideo(opts: { audio: Blob; image: Blob; seconds: number; width: number; height: number }): Promise<string> {
  const { limits, defaults } = await modelInfo(VIDEO_MODEL);
  const fps = numOr(defaults.fps ?? limits.max_fps, 24);
  const maxAudio = numOr(limits.max_ref_audio_duration, 10);
  if (opts.seconds > maxAudio + 0.25) {
    throw new VideoTooLong(`Video messages can be up to ${maxAudio} seconds. This one is ${opts.seconds.toFixed(1)}.`, 413);
  }
  const minFrames = numOr(limits.min_frames, 49);
  const maxFrames = numOr(limits.max_frames, 241);
  const frames = Math.min(maxFrames, Math.max(minFrames, Math.ceil(opts.seconds * fps) + 2));
  const { width, height } = fitDims(opts.width, opts.height, limits);

  const form = new FormData();
  form.append("model", VIDEO_MODEL);
  form.append(
    "prompt",
    "A close-up of the person in the photo speaking directly to the camera. Warm, natural expression, subtle head movement, lips moving in sync with the speech. Steady camera, soft natural light.",
  );
  form.append("negative_prompt", "distorted face, warped mouth, extra teeth, blurry, flicker, text, watermark, sudden camera movement");
  form.append("width", String(width));
  form.append("height", String(height));
  form.append("frames", String(frames));
  form.append("fps", String(fps));
  form.append("seed", String(Math.floor(Math.random() * 2_147_483_647)));
  form.append("audio", opts.audio, "speech.mp3");
  form.append("first_frame_image", opts.image, "face.jpg");

  const submitted = await call("/videos/audio-syncs", { method: "POST", body: form });
  return requestIdOf(submitted);
}

export interface VideoStatus {
  status: "working" | "done" | "error";
  /** 0–100 when deAPI reports it. */
  progress: number | null;
  resultUrl: string | null;
  message?: string;
}

/** One look at a video job. The browser calls this repeatedly. */
export async function videoStatus(id: string): Promise<VideoStatus> {
  const body = await call(`/jobs/${encodeURIComponent(id)}`, { method: "GET" });
  const d = (body.data ?? body) as Json;
  const s = String(d.status ?? "").toLowerCase();
  if (s === "done" || s === "completed") {
    return { status: "done", progress: 100, resultUrl: typeof d.result_url === "string" ? d.result_url : null };
  }
  if (s === "error" || s === "failed") {
    const reason = String(d.error_reason ?? d.error_code ?? d.error ?? "unknown error");
    return { status: "error", progress: null, resultUrl: null, message: `The video couldn't be made (${reason}).` };
  }
  return { status: "working", progress: typeof d.progress === "number" ? d.progress : null, resultUrl: null };
}
