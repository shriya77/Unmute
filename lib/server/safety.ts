// Server-side safety screening for anything that could be passed off as a real
// person: lip-synced video messages and designed voices. Fails closed: if the
// check can't run, nothing is generated.
//
// Deliberately NOT screened: the sentences a person speaks in their own voice.
// Unmute is how they talk; filtering that would put words in (or out of) their
// mouth. Communication-aid practice is the same: the user's words are theirs.

import { checkPhoto, checkVideoText, checkVoiceDescription, geminiConfigured, type Verdict } from "./gemini";

export class Blocked extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Blocked";
  }
}

export class SafetyUnavailable extends Error {
  constructor(message = "The safety check couldn't run just now, so nothing was made. Try again in a moment.") {
    super(message);
    this.name = "SafetyUnavailable";
  }
}

// The classic voice-scam asks, caught instantly with no model involved.
const SCAM =
  /\b(gift ?cards?|itunes cards?|wire (me |the )?(money|funds)|western union|money ?gram|bitcoin|crypto(currency)?|zelle|venmo|cash ?app|social security (number)?|ssn|bank (account|details|login)|routing number|credit card|card number|pass(word|code)|verification code|one[- ]time code|otp|pin (number|code)|bail money|(send|transfer) (me )?(some )?(money|cash|funds|\$ ?\d+))\b/i;

/** Instant rules for a video sentence. Returns a reason if it's blocked. */
export function scamReason(text: string): string | null {
  return SCAM.test(text)
    ? "Video messages can't ask for money, payment, codes, or account details. That's how voice-cloning scams work, so Unmute won't make them."
    : null;
}

const fallback = (v: Verdict, generic: string) => v.reason?.trim() || generic;

async function guarded(check: () => Promise<Verdict>): Promise<Verdict> {
  if (!geminiConfigured()) throw new SafetyUnavailable("Video messages and voice design need the safety check, which uses Gemini. Add GEMINI_API_KEY to .env.local.");
  try {
    return await check();
  } catch (err) {
    console.warn("[safety] check failed:", err instanceof Error ? err.message : err);
    throw new SafetyUnavailable();
  }
}

/**
 * Screen a video message: the sentence the app says it contains, what the audio
 * actually says (so the text can't be swapped for something else), and the photo.
 */
export async function screenVideo(input: { text: string; spoken: string; image: Blob }): Promise<void> {
  for (const t of [input.text, input.spoken]) {
    const scam = scamReason(t);
    if (scam) throw new Blocked(scam);
  }
  const base64 = Buffer.from(await input.image.arrayBuffer()).toString("base64");
  const sentences = [...new Set([input.text.trim(), input.spoken.trim()].filter(Boolean))];
  const verdicts = await Promise.all([
    ...sentences.map((s) => guarded(() => checkVideoText(s))),
    guarded(() => checkPhoto({ mimeType: input.image.type || "image/jpeg", base64 })),
  ]);
  const photo = verdicts[verdicts.length - 1];
  if (!photo.allowed) throw new Blocked(fallback(photo, "That photo can't be used for a video message. Use a clear photo of your own face."));
  const text = verdicts.slice(0, -1).find((v) => !v.allowed);
  if (text) throw new Blocked(fallback(text, "That sentence can't be made into a video."));
}

/** Screen just a photo, so the person hears about a problem before they save it. */
export async function screenPhoto(image: Blob): Promise<void> {
  const base64 = Buffer.from(await image.arrayBuffer()).toString("base64");
  const v = await guarded(() => checkPhoto({ mimeType: image.type || "image/jpeg", base64 }));
  if (!v.allowed) throw new Blocked(fallback(v, "That photo can't be used for a video message. Use a clear photo of your own face."));
}

export async function screenVoiceDescription(description: string): Promise<void> {
  const v = await guarded(() => checkVoiceDescription(description));
  if (!v.allowed) throw new Blocked(fallback(v, "That description can't be used to design a voice."));
}
