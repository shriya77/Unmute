// Shared between the browser and the API routes.

/** One recognized word, with the recognizer's confidence (0–1) when it gave one. */
export interface HeardWord {
  text: string;
  confidence: number | null;
}

/** What the speech recognizer heard, normalized from deAPI's result. */
export interface Transcript {
  text: string;
  words: HeardWord[];
  /** Mean of the known word confidences, or null if none were reported. */
  confidence: number | null;
  language: string | null;
}

/** One guess at what the person meant to say. */
export interface Candidate {
  text: string;
  /** Substrings of `text` the model inferred with low certainty. */
  uncertain: string[];
}

export interface Reconstruction {
  candidates: Candidate[];
  /** True when the transcript was too garbled to recover meaning with confidence. */
  unclear: boolean;
  /** True when the language model was unreachable and this is a basic cleanup instead. */
  degraded?: boolean;
}

/** A past correction: what the recognizer heard vs. what the person confirmed. */
export interface Correction {
  heard: string;
  meant: string;
  at: number;
}

export interface ReconstructRequest {
  transcript: Transcript;
  topic?: string;
  recent?: string[];
  corrections?: Correction[];
  /** Names and words this person uses often: family, medications, places. */
  vocabulary?: string[];
  /** Sentences they've confirmed before that sound like this transcript, closest first. */
  likely?: string[];
  /** In conversation mode: what the other person just said, most recent last. */
  partner?: string[];
}

/** One turn in conversation mode. */
export interface Turn {
  who: "me" | "them";
  text: string;
}

export interface RepliesRequest {
  /** What the other person just said. */
  partner: string;
  /** The conversation so far, oldest first. */
  recent?: Turn[];
  topic?: string;
  vocabulary?: string[];
}

export interface ServiceStatus {
  /** True when that service is running on canned demo data instead of the real API. */
  mock: { deapi: boolean; gemini: boolean };
  /** Development: transcription runs on local Whisper instead of deAPI. */
  localWhisper?: boolean;
}

export interface ApiError {
  error: string;
  /** Seconds to wait before retrying, when the upstream rate-limited us. */
  retryAfter?: number;
  /** Refused by the safety check (not a failure; trying again won't help). */
  blocked?: boolean;
}
