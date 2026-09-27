// Demo mode: canned but realistic data so the whole flow runs without API keys.
// Each sample is what a recognizer typically returns for dysarthric or
// stuttered speech, paired with what the speaker meant.

import type { HeardWord, Reconstruction, Transcript } from "../types";
import { instantReplies } from "../replies";

interface Sample {
  heard: [string, number][];
  meant: Reconstruction;
}

const SAMPLES: Sample[] = [
  {
    heard: [["I", 0.91], ["I", 0.62], ["wan", 0.38], ["to", 0.81], ["mo", 0.29], ["the", 0.77], ["meeting", 0.72], ["to", 0.84], ["thurs", 0.41], ["day", 0.55]],
    meant: {
      candidates: [
        { text: "I want to move the meeting to Thursday.", uncertain: ["move"] },
        { text: "I want to hold the meeting on Thursday.", uncertain: ["hold"] },
        { text: "I want the meeting moved to Thursday.", uncertain: ["moved"] },
      ],
      unclear: false,
    },
  },
  {
    heard: [["c", 0.22], ["can", 0.64], ["you", 0.88], ["s", 0.2], ["say", 0.35], ["that", 0.79], ["slow", 0.46], ["er", 0.31]],
    meant: {
      candidates: [
        { text: "Can you say that slower?", uncertain: [] },
        { text: "Can you say that slowly?", uncertain: ["slowly"] },
        { text: "Could you say that again, slower?", uncertain: ["again"] },
      ],
      unclear: false,
    },
  },
  {
    heard: [["my", 0.83], ["meh", 0.24], ["dis", 0.33], ["in", 0.4], ["are", 0.58], ["in", 0.62], ["the", 0.86], ["kit", 0.45], ["chin", 0.39], ["draw", 0.52]],
    meant: {
      candidates: [
        { text: "My medicines are in the kitchen drawer.", uncertain: ["medicines"] },
        { text: "My medications are in the kitchen drawer.", uncertain: ["medications"] },
        { text: "My glasses are in the kitchen drawer.", uncertain: ["glasses"] },
      ],
      unclear: false,
    },
  },
  {
    heard: [["I", 0.9], ["d", 0.18], ["d", 0.21], ["don't", 0.61], ["agree", 0.74], ["we", 0.69], ["should", 0.71], ["wait", 0.5], ["one", 0.44], ["more", 0.66], ["quar", 0.37], ["ter", 0.42]],
    meant: {
      candidates: [
        { text: "I don't agree. We should wait one more quarter.", uncertain: [] },
        { text: "I don't agree that we should wait one more quarter.", uncertain: [] },
        { text: "I don't agree. We should wait until next quarter.", uncertain: ["until next quarter"] },
      ],
      unclear: false,
    },
  },
];

let cursor = 0;

export function mockTranscript(): Transcript {
  const sample = SAMPLES[cursor % SAMPLES.length];
  cursor++;
  const words: HeardWord[] = sample.heard.map(([text, confidence]) => ({ text, confidence }));
  const confidence = words.reduce((a, w) => a + (w.confidence ?? 0), 0) / words.length;
  return { text: words.map((w) => w.text).join(" "), words, confidence, language: "en" };
}

export function mockReconstruction(transcriptText: string): Reconstruction {
  const hit = SAMPLES.find((s) => s.heard.map(([t]) => t).join(" ") === transcriptText.trim());
  if (hit) return hit.meant;
  return basicCleanup(transcriptText);
}

/**
 * No-model fallback: drop fillers, stutter fragments and repeated words.
 * Used in demo mode and whenever the language model is unreachable.
 */
export function basicCleanup(transcriptText: string): Reconstruction {
  const fillers = new Set(["um", "uh", "er", "erm", "ah", "hmm"]);
  const out: string[] = [];
  for (const raw of transcriptText.split(/\s+/)) {
    const w = raw.replace(/-+$/, "");
    const lw = w.toLowerCase();
    if (!w || fillers.has(lw)) continue;
    if (out.length && out[out.length - 1].toLowerCase() === lw) continue;
    if (/^[b-df-hj-np-tv-z]$/i.test(w)) continue; // lone consonant = stutter onset
    out.push(w);
  }
  let text = out.join(" ") || "I'm not sure what I said.";
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.?!]$/.test(text)) text += ".";
  return {
    candidates: [
      { text, uncertain: [] },
      { text: text.replace(/\.$/, "?"), uncertain: [] },
    ],
    unclear: true,
  };
}

/** Demo-mode (and fallback) quick replies: from the question itself, or friendly generic ones. */
export function mockReplies(partner: string): string[] {
  const quick = instantReplies(partner);
  return quick.length ? quick : ["Yes, that sounds good.", "Can you say that again?", "Let me think."];
}
