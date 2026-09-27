import type { ApiError, Correction, Reconstruction, ServiceStatus, Transcript, Turn } from "../types";
import type { VoiceProfile } from "./store";

export class ApiFailure extends Error {
  constructor(
    message: string,
    public retryAfter?: number,
    /** Refused by the safety check: trying again won't help. */
    public blocked = false,
  ) {
    super(message);
  }
}

async function fail(res: Response): Promise<never> {
  let body: Partial<ApiError> = {};
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  throw new ApiFailure(body.error || `Something went wrong (${res.status}).`, body.retryAfter, body.blocked === true);
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) await fail(res);
  return res.json() as Promise<T>;
}

export async function fetchStatus(): Promise<ServiceStatus> {
  return json(await fetch("/api/status", { cache: "no-store" }));
}

export async function transcribeAudio(wav: Blob): Promise<Transcript> {
  const form = new FormData();
  form.append("audio", wav, "speech.wav");
  return json(await fetch("/api/transcribe", { method: "POST", body: form }));
}

export async function reconstructSentence(input: {
  transcript: Transcript;
  topic?: string;
  recent?: string[];
  corrections?: Correction[];
  vocabulary?: string[];
  likely?: string[];
  partner?: string[];
}): Promise<Reconstruction> {
  return json(
    await fetch("/api/reconstruct", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
}

/** Three likely replies to what the other person just said. */
export async function suggestReplies(input: { partner: string; recent?: Turn[]; topic?: string; vocabulary?: string[] }): Promise<string[]> {
  const { replies } = await json<{ replies: string[] }>(
    await fetch("/api/replies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
  return replies;
}

/**
 * What is said in a voice sample, for cloning. Kept only if the recognizer was
 * confident: a wrong script is worse than none, since the model will say
 * whatever the script claims is in the audio.
 */
export async function sampleScript(wav: Blob): Promise<string> {
  try {
    const t = await transcribeAudio(wav);
    return t.confidence === null || t.confidence >= 0.75 ? t.text : "";
  } catch {
    return "";
  }
}

/** Audio in the person's voice, or `null` in demo mode (use the browser voice). */
export async function synthesize(text: string, voice: VoiceProfile): Promise<Blob | null> {
  const form = new FormData();
  form.append("text", text);
  form.append("ref_audio", voice.wav, "voice.wav");
  if (voice.refText) form.append("ref_text", voice.refText);
  const res = await fetch("/api/speak", { method: "POST", body: form });
  if (res.status === 204 || res.headers.get("X-Unmute-Mock") === "1") return null;
  if (!res.ok) await fail(res);
  return res.blob();
}

/** Create a new voice from a description; returns the sample audio. */
export async function designVoice(description: string, text: string): Promise<Blob> {
  const res = await fetch("/api/design-voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ description, text }),
  });
  if (!res.ok) await fail(res);
  return res.blob();
}

/** Start a lip-synced video message. Returns the job id to poll. */
export async function startVideo(input: { text: string; audio: Blob; image: Blob; seconds: number; width: number; height: number }): Promise<string> {
  const form = new FormData();
  form.append("text", input.text);
  form.append("audio", input.audio, "speech.mp3");
  form.append("image", input.image, "face.jpg");
  form.append("seconds", String(input.seconds));
  form.append("width", String(input.width));
  form.append("height", String(input.height));
  const { id } = await json<{ id: string }>(await fetch("/api/video", { method: "POST", body: form }));
  return id;
}

/** Safety check for a photo before it's saved for video messages. Throws ApiFailure (blocked) if refused. */
export async function checkPhoto(image: Blob): Promise<void> {
  const form = new FormData();
  form.append("image", image, "face.jpg");
  await json(await fetch("/api/check-photo", { method: "POST", body: form }));
}

export interface VideoProgress {
  status: "working" | "done" | "error";
  progress: number | null;
  message?: string;
  /** Same-origin URL of the finished video. */
  file: string | null;
}

export async function videoProgress(id: string): Promise<VideoProgress> {
  return json(await fetch(`/api/video/${encodeURIComponent(id)}`, { cache: "no-store" }));
}
