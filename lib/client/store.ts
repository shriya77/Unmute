// Everything personal stays in this browser, in IndexedDB: the voice sample
// and the list of corrections that teaches the app how this person speaks.
// Nothing here is ever stored on a server.

import type { Correction } from "../types";
import type { ClarityEntry } from "../clarity";
import { addLearned, type Learned } from "../recall";

export interface VoiceProfile {
  wav: Blob;
  /** What is said in the sample; improves cloning accuracy. */
  refText: string;
  seconds: number;
  peaks: number[];
  source: "recorded" | "uploaded" | "designed";
  /** For a designed voice: the description it was made from. */
  description?: string;
  createdAt: number;
  /** Set once refText is known to match the audio (see needsScriptRepair). */
  scriptChecked?: boolean;
}

/**
 * Voices saved before the sample limit went from 12 s to ~14 s: a long reading
 * was cut to exactly 12 s but kept the whole passage as its script, which makes
 * the clone speak the missing words. Such a voice needs its script redone.
 */
export function needsScriptRepair(v: VoiceProfile): boolean {
  return !v.scriptChecked && v.source !== "uploaded" && !!v.refText && Math.abs(v.seconds - 12) < 0.01;
}

const DB_NAME = "unmute";
const STORE = "kv";
const memory = new Map<string, unknown>(); // fallback when IndexedDB is unavailable

let dbPromise: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

async function get<T>(key: string): Promise<T | undefined> {
  const d = await db();
  if (!d) return memory.get(key) as T | undefined;
  return new Promise((resolve) => {
    const req = d.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => resolve(memory.get(key) as T | undefined);
  });
}

async function set(key: string, value: unknown): Promise<void> {
  memory.set(key, value);
  const d = await db();
  if (!d) return;
  await new Promise<void>((resolve) => {
    const tx = d.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function del(key: string): Promise<void> {
  memory.delete(key);
  const d = await db();
  if (!d) return;
  await new Promise<void>((resolve) => {
    const tx = d.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export const loadVoice = () => get<VoiceProfile>("voice");
export const saveVoice = (v: VoiceProfile) => set("voice", v);
export async function forgetVoice(): Promise<void> {
  await del("voice");
  await del("phraseAudio");
  await del("learnedAudio");
}

const MAX_CORRECTIONS = 200;

export async function loadCorrections(): Promise<Correction[]> {
  return (await get<Correction[]>("corrections")) ?? [];
}

/** Remember that the recognizer heard `heard` when the person meant `meant`. */
export async function addCorrection(heard: string, meant: string): Promise<Correction[]> {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, "").replace(/\s+/g, " ").trim();
  const list = await loadCorrections();
  if (!heard.trim() || norm(heard) === norm(meant)) return list;
  const next = [...list.filter((c) => norm(c.heard) !== norm(heard)), { heard, meant, at: Date.now() }].slice(-MAX_CORRECTIONS);
  await set("corrections", next);
  return next;
}

export const clearCorrections = () => del("corrections");

// ── Personal words ───────────────────────────────────────────
// Names and terms the recognizer tends to mangle: family, meds, places.

export async function loadWords(): Promise<string[]> {
  return (await get<string[]>("words")) ?? [];
}
export const saveWords = (words: string[]) => set("words", words.slice(0, 100));

// ── Quick phrases ────────────────────────────────────────────

export interface Phrase {
  id: string;
  text: string;
  /** Shown first and highlighted. */
  urgent?: boolean;
}

export const DEFAULT_PHRASES: Phrase[] = [
  { id: "help", text: "I need help.", urgent: true },
  { id: "911", text: "Please call 911.", urgent: true },
  { id: "patient", text: "I have a speech disability. Please be patient with me." },
  { id: "again", text: "Can you say that again, more slowly?" },
  { id: "yes", text: "Yes." },
  { id: "no", text: "No." },
  { id: "thanks", text: "Thank you." },
];

export async function loadPhrases(): Promise<Phrase[]> {
  return (await get<Phrase[]>("phrases")) ?? DEFAULT_PHRASES;
}
export const savePhrases = (phrases: Phrase[]) => set("phrases", phrases.slice(0, 24));

// Audio for each phrase, made once in the person's voice and kept here so it
// plays the instant it's tapped. Tied to the voice it was made with.
interface PhraseAudio {
  voiceAt: number;
  v?: number;
  clips: Record<string, Blob>;
}

// Bump to regenerate every stored clip once. 2: clean reference ending + matching script
// (older clips could start with the end of the voice sample).
const CLIPS_VERSION = 2;
const current = (stored: { voiceAt: number; v?: number } | undefined, voiceAt: number) =>
  !!stored && stored.voiceAt === voiceAt && stored.v === CLIPS_VERSION;

export async function loadPhraseAudio(voiceAt: number): Promise<Record<string, Blob>> {
  const stored = await get<PhraseAudio>("phraseAudio");
  return stored && current(stored, voiceAt) ? stored.clips : {};
}

export async function savePhraseClip(voiceAt: number, text: string, clip: Blob): Promise<void> {
  const stored = await get<PhraseAudio>("phraseAudio");
  const clips = stored && current(stored, voiceAt) ? stored.clips : {};
  await set("phraseAudio", { voiceAt, v: CLIPS_VERSION, clips: { ...clips, [text]: clip } });
}

// ── Learned sentences (instant recall) ───────────────────────
// Every sentence confirmed after speaking, with what the recognizer heard,
// so the same sentence can be recognized instantly next time.

export async function loadLearned(): Promise<Learned[]> {
  return (await get<Learned[]>("learned")) ?? [];
}

export async function learn(heard: string, meant: string, taught = false): Promise<Learned[]> {
  const next = addLearned(await loadLearned(), heard, meant, { taught });
  await set("learned", next);
  return next;
}

export async function saveLearned(list: Learned[]): Promise<void> {
  await set("learned", list);
}

export async function clearLearned(): Promise<void> {
  await del("learned");
  await del("learnedAudio");
}

// Audio for learned sentences, so a recognized sentence plays with no wait.
// Tied to the voice it was made with; the most recent 60 are kept.
interface LearnedAudio {
  voiceAt: number;
  v?: number;
  clips: { text: string; blob: Blob; at: number }[];
}
const MAX_LEARNED_AUDIO = 60;

export async function loadLearnedAudio(voiceAt: number): Promise<Map<string, Blob>> {
  const stored = await get<LearnedAudio>("learnedAudio");
  const clips = stored && current(stored, voiceAt) ? stored.clips : [];
  return new Map(clips.map((c) => [c.text, c.blob]));
}

export async function saveLearnedClip(voiceAt: number, text: string, blob: Blob): Promise<void> {
  const stored = await get<LearnedAudio>("learnedAudio");
  const clips = stored && current(stored, voiceAt) ? stored.clips.filter((c) => c.text !== text) : [];
  await set("learnedAudio", { voiceAt, v: CLIPS_VERSION, clips: [...clips, { text, blob, at: Date.now() }].slice(-MAX_LEARNED_AUDIO) });
}

// ── Clarity log ──────────────────────────────────────────────
// One entry per spoken sentence: recognizer confidence and how it was confirmed.

const MAX_CLARITY = 5000;

export async function loadClarity(): Promise<ClarityEntry[]> {
  return (await get<ClarityEntry[]>("clarity")) ?? [];
}

export async function addClarity(entry: ClarityEntry): Promise<void> {
  const list = await loadClarity();
  await set("clarity", [...list, entry].slice(-MAX_CLARITY));
}

export const clearClarity = () => del("clarity");

// ── Face photo (for video messages) ──────────────────────────
// Kept on this device only; sent only to generate a video.

export interface FaceProfile {
  image: Blob;
  width: number;
  height: number;
  createdAt: number;
}

export const loadFace = () => get<FaceProfile>("face");
export const saveFace = (f: FaceProfile) => set("face", f);
export const forgetFace = () => del("face");
