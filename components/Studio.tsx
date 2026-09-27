"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MicError, playBlob, prepareSpeech, speakWithBrowser, startRecording, type Playback, type Recording } from "@/lib/client/audio";
import { ApiFailure, reconstructSentence, suggestReplies, synthesize, transcribeAudio } from "@/lib/client/api";
import { captionsSupported, startCaptions, type Captions } from "@/lib/client/captions";
import { addClarity, addCorrection, learn, loadLearnedAudio, loadPhraseAudio, loadWords, saveLearnedClip, saveWords, type VoiceProfile } from "@/lib/client/store";
import { instantReplies } from "@/lib/replies";
import { isConfident, offerRecalled, recall, sameSentence, type Learned } from "@/lib/recall";
import type { Correction, Reconstruction, Transcript } from "@/lib/types";
import { MicButton } from "./MicButton";
import { LiveBars } from "./LiveBars";
import { Sentence } from "./Sentence";
import { Heard } from "./Heard";
import { ContextBar } from "./ContextBar";
import { QuickPhrases } from "./QuickPhrases";
import { VideoMessage } from "./VideoMessage";
import { TeachPhrase } from "./TeachPhrase";
import { ConversationIdle, Hearing, type Replies, type ThreadTurn } from "./Conversation";
import { MAIN_TOUR, Tour, markTourSeen, tourSeen } from "./Tour";
import { AlertIcon, ChatIcon, KeyboardIcon, PencilIcon, PlayIcon, RedoIcon, SparkIcon, SpeakIcon, StopIcon, VideoIcon } from "./icons";

export type Lamp = "off" | "listening" | "thinking" | "on-air";

type Phase =
  | { k: "idle" }
  | { k: "recording"; rec: Recording }
  | { k: "working"; step: "hearing" | "understanding"; heard?: Transcript }
  | { k: "confirm"; heard: Transcript; result: Reconstruction; recalled?: Recalled }
  | { k: "editing"; heard: Transcript | null; text: string; select?: [number, number] }
  | { k: "speaking"; text: string; playback: Playback | null }
  // Conversation mode: the other person is talking (live captions, or recorded for deAPI).
  | { k: "hearing"; live: true; captions: Captions; final: string; interim: string }
  | { k: "hearing"; live: false; rec: Recording }
  | { k: "catching" }
  | { k: "error"; message: string };

/** The top guess came from sentences they've said before, not the language model. */
interface Recalled {
  count: number;
  taught: boolean;
}

type Confirm = Extract<Phase, { k: "confirm" }>;

interface Said {
  id: number;
  text: string;
  at: number;
  audio: Blob | null;
}

const MAX_SECONDS = 45;

function greetingFor(hour: number): string {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

interface Props {
  voice: VoiceProfile;
  corrections: Correction[];
  onCorrections: (c: Correction[]) => void;
  learned: Learned[];
  onLearned: (l: Learned[]) => void;
  onLamp: (l: Lamp) => void;
  demoVoice: boolean;
}

function messageOf(err: unknown): string {
  if (err instanceof MicError || err instanceof ApiFailure) return err.message;
  return "Something went wrong. Try again.";
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function Studio({ voice, corrections, onCorrections, learned, onLearned, onLamp, demoVoice }: Props) {
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [topic, setTopic] = useState("");
  const [words, setWords] = useState<string[]>([]);
  const [said, setSaid] = useState<Said[]>([]);
  const [replaying, setReplaying] = useState<{ id: number; playback: Playback } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [videoFor, setVideoFor] = useState<Said | null>(null);
  const [teaching, setTeaching] = useState(false);
  const teachingRef = useRef(teaching);
  teachingRef.current = teaching;
  const learnedRef = useRef(learned);
  learnedRef.current = learned;

  // ── First-run tour ──
  // Shown once, the first time someone reaches this screen; replayable from the
  // voice menu (which sends "unmute:tour").
  const [touring, setTouring] = useState(false);
  // Due once the screen has settled; it then waits for a quiet moment (nothing
  // recording or playing, not teaching) rather than giving up if busy.
  const [tourDue, setTourDue] = useState(false);
  useEffect(() => {
    const id = tourSeen() ? undefined : window.setTimeout(() => setTourDue(true), 700);
    const replay = () => {
      setTeaching(false);
      window.setTimeout(() => setTouring(true), 50);
    };
    window.addEventListener("unmute:tour", replay);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("unmute:tour", replay);
    };
  }, []);
  useEffect(() => {
    if (!tourDue || phase.k !== "idle" || teaching) return;
    setTourDue(false);
    setTouring(true);
  }, [tourDue, phase.k, teaching]);
  const endTour = useCallback(() => {
    setTouring(false);
    markTourSeen();
  }, []);

  // ── Conversation mode ──
  const [mode, setModeState] = useState<"solo" | "conversation">("solo");
  const [turns, setTurns] = useState<ThreadTurn[]>([]);
  const [replies, setReplies] = useState<Replies | null>(null);
  const [convoNote, setConvoNote] = useState<string | null>(null);
  const [autoListen, setAutoListenState] = useState(true);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const repliesRef = useRef(replies);
  repliesRef.current = replies;
  const autoListenRef = useRef(autoListen);
  autoListenRef.current = autoListen;
  const liveCaptions = useRef(true); // false once we know this browser can't caption
  const speakSeq = useRef(0); // bumped when speech is interrupted, so auto-listen only follows a natural end
  useEffect(() => {
    liveCaptions.current = captionsSupported();
    try {
      const m = localStorage.getItem("unmute.mode");
      if (m === "solo" || m === "conversation") setModeState(m);
      if (localStorage.getItem("unmute.autoListen") === "0") setAutoListenState(false);
    } catch {
      /* storage unavailable: defaults */
    }
  }, []);
  const setAutoListen = (v: boolean) => {
    setAutoListenState(v);
    try {
      localStorage.setItem("unmute.autoListen", v ? "1" : "0");
    } catch {
      /* fine */
    }
  };
  // Set after mount so server and client render the same markup.
  const [greeting, setGreeting] = useState("Hello");
  useEffect(() => setGreeting(greetingFor(new Date().getHours())), []);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const recent = useRef<string[]>([]);
  const lastConfirm = useRef<Confirm | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);

  // Synthesis is cached by text, so the likely sentence can be generated while
  // the person is still reading it — tapping "Say it" is then instant.
  // Sentences they've said before keep their audio on this device, so a
  // recognized sentence plays with no generation wait at all.
  const audioCache = useRef(new Map<string, Promise<Blob | null>>());
  const savedAudio = useRef(new Map<string, Blob>());
  const audioFor = useCallback(
    (text: string) => {
      let p = audioCache.current.get(text);
      if (!p) {
        const saved = savedAudio.current.get(text);
        // Quick phrases ("Yes.", "Thank you.") are already made in their voice.
        p = saved ? Promise.resolve(saved) : loadPhraseAudio(voice.createdAt).then((clips) => clips[text] ?? synthesize(text, voice));
        audioCache.current.set(text, p);
        p.catch(() => audioCache.current.delete(text));
      }
      return p;
    },
    [voice],
  );
  useEffect(() => {
    audioCache.current.clear();
    savedAudio.current = new Map();
    void loadLearnedAudio(voice.createdAt).then((m) => (savedAudio.current = m));
  }, [voice]);
  const keepAudio = useCallback((text: string, clip: Blob) => {
    savedAudio.current.set(text, clip);
    audioCache.current.set(text, Promise.resolve(clip));
  }, []);
  useEffect(() => void loadWords().then(setWords), []);

  const changeWords = useCallback((w: string[]) => {
    setWords(w);
    void saveWords(w);
  }, []);

  // ── Lamp ───────────────────────────────────────────────────
  const speaking = phase.k === "speaking" && phase.playback !== null;
  const lamp: Lamp =
    phase.k === "recording" || phase.k === "hearing"
      ? "listening"
      : phase.k === "working" || phase.k === "catching" || (phase.k === "speaking" && !phase.playback)
        ? "thinking"
        : speaking || replaying
          ? "on-air"
          : "off";
  useEffect(() => onLamp(lamp), [lamp, onLamp]);

  // ── Recording ──────────────────────────────────────────────
  const startRec = useCallback(async () => {
    replaying?.playback.stop();
    try {
      const rec = await startRecording();
      setElapsed(0);
      setPhase({ k: "recording", rec });
    } catch (err) {
      setPhase({ k: "error", message: messageOf(err) });
    }
  }, [replaying]);

  const stopRec = useCallback(
    async (rec: Recording) => {
      setPhase({ k: "working", step: "hearing" });
      try {
        const wav = await prepareSpeech(await rec.stop());
        const heard = await transcribeAudio(wav);
        if (!heard.text.trim()) {
          throw new ApiFailure("We couldn't make out any words. Try again, or type instead.");
        }
        const partner = modeRef.current === "conversation" ? turnsRef.current.slice(-3).filter((t) => t.who === "them").slice(-2).map((t) => t.text) : [];
        const context = { transcript: heard, topic, recent: recent.current, corrections, vocabulary: words, partner: partner.length ? partner : undefined };
        const matches = recall(heard.text, learnedRef.current);
        const top = matches[0];

        // Instant recall: it sounds like something they've said before, so
        // show that straight away. No language model, no voice generation.
        if (top && isConfident(top, heard.text)) {
          const candidates = matches
            .filter((m) => m.score >= 0.65)
            .slice(0, 3)
            .map((m) => ({ text: m.meant, uncertain: [] }));
          const next: Confirm = { k: "confirm", heard, result: { candidates, unclear: false }, recalled: { count: top.count, taught: top.taught } };
          lastConfirm.current = next;
          setPhase(next);
          void audioFor(top.meant).catch(() => {});
          if (candidates.length < 3) {
            // Fill the alternatives quietly, in case this time it's something new.
            void reconstructSentence({ ...context, likely: candidates.map((c) => c.text) })
              .then((r) => {
                const extra = r.candidates.filter((c) => !candidates.some((k) => sameSentence(k.text, c.text)));
                if (!extra.length) return;
                const filled: Confirm = { ...next, result: { ...next.result, candidates: [...candidates, ...extra].slice(0, 3) } };
                setPhase((p) => (p === next ? filled : p));
                if (lastConfirm.current === next) lastConfirm.current = filled;
              })
              .catch(() => {});
          }
          return;
        }

        setPhase({ k: "working", step: "understanding", heard });
        const likely = matches.filter((m) => m.score >= 0.6).slice(0, 3).map((m) => m.meant);
        const result = offerRecalled(await reconstructSentence({ ...context, likely }), top);
        const next: Confirm = { k: "confirm", heard, result };
        lastConfirm.current = next;
        setPhase(next);
        void audioFor(result.candidates[0].text).catch(() => {});
      } catch (err) {
        setPhase({ k: "error", message: messageOf(err) });
      }
    },
    [topic, corrections, words, audioFor],
  );

  const cancelRec = useCallback((rec: Recording) => {
    rec.cancel();
    setPhase({ k: "idle" });
  }, []);

  useEffect(() => {
    if (phase.k !== "recording") return;
    const { rec } = phase;
    const id = window.setInterval(() => {
      const ms = performance.now() - rec.startedAt;
      setElapsed(ms);
      if (ms >= MAX_SECONDS * 1000) void stopRec(rec);
    }, 200);
    return () => window.clearInterval(id);
  }, [phase, stopRec]);

  // ── Speaking ───────────────────────────────────────────────
  // ── Conversation turns ─────────────────────────────────────
  const addTurn = useCallback((who: "me" | "them", text: string) => {
    const id = nextId.current++;
    setTurns((t) => [...t, { id, who, text }].slice(-40));
    return id;
  }, []);

  const listenRef = useRef<((force?: boolean) => Promise<void>) | null>(null);

  /** After my sentence plays to the end in conversation mode, listen for their reply. */
  const afterSpeaking = (seq: number) => {
    if (modeRef.current !== "conversation" || !autoListenRef.current || seq !== speakSeq.current) return;
    // A beat, so the tail of my own audio isn't captioned as theirs.
    window.setTimeout(() => {
      if (seq === speakSeq.current && phaseRef.current.k === "idle") void listenRef.current?.();
    }, 350);
  };

  const speak = useCallback(
    async (raw: string, heard: Transcript | null) => {
      const text = raw.trim();
      if (!text) return;
      // How the sentence was confirmed, for the clarity log.
      const guesses = lastConfirm.current?.result.candidates ?? [];
      const outcome = guesses[0]?.text === text ? "first" : guesses.some((c) => c.text === text) ? "alt" : "edited";
      replaying?.playback.stop();
      const seq = ++speakSeq.current;
      setPhase({ k: "speaking", text, playback: null });
      try {
        const audio = await audioFor(text);
        const playback = audio ? playBlob(audio) : speakWithBrowser(text);
        setPhase({ k: "speaking", text, playback });

        setSaid((s) => [{ id: nextId.current++, text, at: Date.now(), audio }, ...s]);
        recent.current = [...recent.current, text].slice(-3);
        lastConfirm.current = null;
        if (modeRef.current === "conversation") addTurn("me", text);
        if (heard) {
          void addClarity({ at: Date.now(), clarity: heard.confidence, words: heard.words.length, outcome });
          onLearned(await learn(heard.text, text));
          if (audio && !savedAudio.current.has(text)) {
            savedAudio.current.set(text, audio);
            void saveLearnedClip(voice.createdAt, text, audio);
          }
          onCorrections(await addCorrection(heard.text, text));
        }

        await playback.done;
        setPhase((p) => (p.k === "speaking" && p.text === text ? { k: "idle" } : p));
        afterSpeaking(seq);
      } catch (err) {
        setPhase({ k: "error", message: messageOf(err) });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [audioFor, onCorrections, onLearned, replaying, voice.createdAt],
  );

  /** Speak text that's already approved (a quick phrase), interrupting whatever is happening. */
  const sayNow = useCallback(
    async (text: string, audio: Blob | null) => {
      replaying?.playback.stop();
      const p = phaseRef.current;
      if (p.k === "recording") p.rec.cancel();
      if (p.k === "hearing") (p.live ? p.captions.cancel() : p.rec.cancel());
      if (p.k === "speaking") p.playback?.stop();
      const seq = ++speakSeq.current;
      const playback = audio ? playBlob(audio) : speakWithBrowser(text);
      setPhase({ k: "speaking", text, playback });
      setSaid((s) => [{ id: nextId.current++, text, at: Date.now(), audio }, ...s]);
      if (modeRef.current === "conversation") addTurn("me", text);
      await playback.done;
      setPhase((cur) => (cur.k === "speaking" && cur.text === text ? { k: "idle" } : cur));
      afterSpeaking(seq);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replaying, addTurn],
  );

  const stopSpeaking = () => {
    const p = phaseRef.current;
    speakSeq.current++;
    if (p.k === "speaking") p.playback?.stop();
    setPhase({ k: "idle" });
  };

  // ── Hearing the other person ───────────────────────────────
  /** They finished talking: add their turn and offer replies straight away. */
  const theyFinished = useCallback(
    (raw: string) => {
      const text = raw.trim();
      setPhase({ k: "idle" });
      if (!text) {
        setConvoNote("Didn’t catch anything that time. Tap Listen to try again.");
        return;
      }
      setConvoNote(null);
      const before = turnsRef.current.slice(-6).map(({ who, text: t }) => ({ who, text: t }));
      const id = addTurn("them", text);
      // Instant replies from the question itself, then better ones from the model.
      const instant = instantReplies(text);
      setReplies({ forId: id, items: instant, loading: true });
      suggestReplies({ partner: text, recent: before, topic, vocabulary: words })
        .then((items) => {
          setReplies((r) => (r && r.forId === id ? { forId: id, items: items.length ? items : r.items, loading: false } : r));
          // Make the likeliest one in their voice now, so tapping it is instant.
          if (items[0]) void audioFor(items[0]).catch(() => {});
        })
        .catch(() => setReplies((r) => (r && r.forId === id ? { ...r, loading: false } : r)));
    },
    [addTurn, audioFor, topic, words],
  );
  const theyFinishedRef = useRef(theyFinished);
  theyFinishedRef.current = theyFinished;

  const listen = useCallback(async (force = false) => {
    const p = phaseRef.current;
    if (p.k === "hearing" && !force) return;
    if (p.k === "recording") p.rec.cancel();
    if (p.k === "speaking") {
      speakSeq.current++;
      p.playback?.stop();
    }
    setReplaying((r) => {
      r?.playback.stop();
      return null;
    });
    setConvoNote(null);
    if (liveCaptions.current) {
      const captions = startCaptions({
        onUpdate: (final, interim) => setPhase((cur) => (cur.k === "hearing" && cur.live ? { ...cur, final, interim } : cur)),
        onDone: (text) => theyFinishedRef.current(text),
        onError: (kind, message) => {
          if (kind === "denied") {
            setPhase({ k: "error", message });
            return;
          }
          // No live captions here: record their turn and have deAPI transcribe it.
          liveCaptions.current = false;
          setConvoNote(`${message} Unmute will transcribe what they said when they finish instead.`);
          void listenRef.current?.(true);
        },
      });
      setPhase({ k: "hearing", live: true, captions, final: "", interim: "" });
      return;
    }
    try {
      const rec = await startRecording();
      setPhase({ k: "hearing", live: false, rec });
    } catch (err) {
      setPhase({ k: "error", message: messageOf(err) });
    }
  }, []);
  listenRef.current = listen;

  const finishHearing = useCallback(async () => {
    const p = phaseRef.current;
    if (p.k !== "hearing") return;
    if (p.live) return p.captions.finish();
    setPhase({ k: "catching" });
    try {
      const heard = await transcribeAudio(await prepareSpeech(await p.rec.stop()));
      theyFinishedRef.current(heard.text);
    } catch (err) {
      setPhase({ k: "error", message: messageOf(err) });
    }
  }, []);

  const cancelHearing = useCallback(() => {
    const p = phaseRef.current;
    if (p.k !== "hearing") return;
    if (p.live) p.captions.cancel();
    else p.rec.cancel();
    setPhase({ k: "idle" });
  }, []);

  // Don't leave captions or the microphone running if the page goes away.
  useEffect(
    () => () => {
      const p = phaseRef.current;
      if (p.k === "hearing") (p.live ? p.captions.cancel() : p.rec.cancel());
    },
    [],
  );

  const switchMode = (m: "solo" | "conversation") => {
    if (m === mode) return;
    cancelHearing();
    setModeState(m);
    setConvoNote(null);
    try {
      localStorage.setItem("unmute.mode", m);
    } catch {
      /* fine */
    }
  };

  const clearConversation = () => {
    setTurns([]);
    setReplies(null);
    setConvoNote(null);
  };

  const replay = (item: Said) => {
    if (replaying?.id === item.id) {
      replaying.playback.stop();
      return;
    }
    replaying?.playback.stop();
    const playback = item.audio ? playBlob(item.audio) : speakWithBrowser(item.text);
    setReplaying({ id: item.id, playback });
    void playback.done.then(() => setReplaying((r) => (r?.id === item.id ? null : r)));
  };

  // ── Editing ────────────────────────────────────────────────
  const edit = (text: string, heard: Transcript | null, select?: [number, number]) => setPhase({ k: "editing", heard, text, select });

  const cancelEdit = () => setPhase(lastConfirm.current ?? { k: "idle" });

  useEffect(() => {
    if (phase.k !== "editing") return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const [s, e] = phase.select ?? [el.value.length, el.value.length];
    el.setSelectionRange(s, e);
    // Only on entering edit mode, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.k === "editing" && phase.select]);

  // ── Keyboard ───────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (teachingRef.current) return;
      const p = phaseRef.current;
      const typing =
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(e.target.type));
      if (p.k === "editing") {
        if (e.key === "Escape") cancelEdit();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void speak(p.text, p.heard);
        }
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      // A focused button already handles Enter/Space itself; don't fire twice.
      if (e.target instanceof HTMLButtonElement && (e.key === "Enter" || e.code === "Space")) return;

      if (p.k === "hearing") {
        if (e.key === "Enter") {
          e.preventDefault();
          void finishHearing();
        } else if (e.key === "Escape") cancelHearing();
        return;
      }
      if (p.k === "idle" && modeRef.current === "conversation") {
        const key = e.key.toLowerCase();
        const r = repliesRef.current;
        const last = turnsRef.current[turnsRef.current.length - 1];
        if (key === "l") {
          e.preventDefault();
          void listen();
          return;
        }
        if (/^[1-3]$/.test(key) && r && last?.who === "them" && r.forId === last.id && r.items[Number(key) - 1]) {
          e.preventDefault();
          void speak(r.items[Number(key) - 1], null);
          return;
        }
      }

      if (e.code === "Space") {
        if (p.k === "idle" || p.k === "error") {
          e.preventDefault();
          void startRec();
        } else if (p.k === "recording") {
          e.preventDefault();
          void stopRec(p.rec);
        }
      } else if (e.key === "Escape") {
        if (p.k === "recording") cancelRec(p.rec);
        else if (p.k === "speaking") stopSpeaking();
        else if (p.k === "confirm" || p.k === "error") setPhase({ k: "idle" });
      } else if (p.k === "confirm") {
        const c = p.result.candidates;
        if (e.key === "Enter") {
          e.preventDefault();
          void speak(c[0].text, p.heard);
        } else if ((e.key === "2" || e.key === "3") && c[Number(e.key) - 1]) {
          void speak(c[Number(e.key) - 1].text, p.heard);
        } else if (e.key.toLowerCase() === "e") {
          e.preventDefault();
          edit(c[0].text, p.heard);
        } else if (e.key.toLowerCase() === "r") {
          void startRec();
        }
      } else if (p.k === "idle" && e.key.toLowerCase() === "t") {
        e.preventDefault();
        edit("", null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startRec, stopRec, cancelRec, speak, listen, finishHearing, cancelHearing]);

  // ── Render ─────────────────────────────────────────────────
  return (
    <>
      <ContextBar topic={topic} onTopic={setTopic} words={words} onWords={changeWords} />

      {teaching && (
        <TeachPhrase
          voice={voice}
          demo={demoVoice}
          learned={learned}
          onLearned={onLearned}
          suggestions={said.map((x) => x.text)}
          onAudio={keepAudio}
          onTry={() => {
            setTeaching(false);
            void startRec();
          }}
          onClose={() => setTeaching(false)}
        />
      )}

      <div className="mode-row" hidden={teaching}>
        <div className="seg" role="group" aria-label="Mode">
          <button type="button" aria-pressed={mode === "solo"} onClick={() => switchMode("solo")}>
            Just me
          </button>
          <button type="button" aria-pressed={mode === "conversation"} onClick={() => switchMode("conversation")}>
            <ChatIcon size={16} /> Conversation
          </button>
        </div>
      </div>

      <section className="stage" aria-live="polite" hidden={teaching} data-mode={mode}>
        {phase.k === "idle" && mode === "conversation" && (
          <ConversationIdle
            turns={turns}
            replies={replies}
            note={convoNote}
            autoListen={autoListen}
            onAutoListen={setAutoListen}
            onListen={() => void listen()}
            onTalk={startRec}
            onType={() => edit("", null)}
            onReply={(t) => void speak(t, null)}
            onClear={clearConversation}
          />
        )}

        {phase.k === "hearing" && (
          <Hearing
            live={phase.live}
            final={phase.live ? phase.final : ""}
            interim={phase.live ? phase.interim : ""}
            analyser={phase.live ? null : phase.rec.analyser}
            onDone={() => void finishHearing()}
            onCancel={cancelHearing}
          />
        )}

        {phase.k === "catching" && (
          <div className="stage__center">
            <MicButton state="busy" analyser={null} onPress={() => {}} label="Working" />
            <ol className="steps" aria-label="Progress">
              <li data-state="active">
                <span className="spinner" />
                Catching what they said
              </li>
            </ol>
          </div>
        )}

        {phase.k === "idle" && mode === "solo" && (
          <div className="stage__center">
            <div className="greet">
              <p className="greet__hello">{greeting}</p>
              <h1 className="greet__title">
                What would you like <em>to say?</em>
              </h1>
            </div>
            <MicButton state="idle" analyser={null} onPress={startRec} label="Start talking" />
            <div className="mic-copy">
              <p className="mic-label">Tap to talk</p>
              <p className="subtle">Say it however it comes out. You&rsquo;ll check it before anything is spoken.</p>
            </div>
            <div className="stage__foot">
              <button type="button" className="btn btn--soft btn--small" onClick={() => edit("", null)}>
                <KeyboardIcon size={18} /> Type instead
              </button>
              <button type="button" className="btn btn--soft btn--small" data-tour="teach" onClick={() => setTeaching(true)}>
                <SparkIcon size={18} /> Teach a sentence
              </button>
            </div>
            <div className="keys" aria-hidden="true">
              <span><kbd>Space</kbd> talk</span>
              <span><kbd>T</kbd> type</span>
            </div>
          </div>
        )}

        {phase.k === "recording" && (
          <div className="stage__center">
            <MicButton state="recording" analyser={phase.rec.analyser} onPress={() => stopRec(phase.rec)} label="Stop and check what I said" />
            <div className="mic-copy">
              <p className="mic-label">Listening&hellip;</p>
              <p className="timer">
                <b>{clock(elapsed)}</b> · tap the orb when you&rsquo;re done
              </p>
            </div>
            <div className="stage__foot">
              <button type="button" className="btn btn--soft btn--small" onClick={() => cancelRec(phase.rec)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {phase.k === "working" && (
          <div className="stage__center">
            <MicButton state="busy" analyser={null} onPress={() => {}} label="Working" />
            <ol className="steps" aria-label="Progress">
              <li data-state={phase.step === "hearing" ? "active" : "done"}>
                {phase.step === "hearing" ? <span className="spinner" /> : null}
                Hearing you
              </li>
              <li data-state={phase.step === "understanding" ? "active" : "todo"}>
                {phase.step === "understanding" ? <span className="spinner" /> : null}
                Working out what you meant
              </li>
            </ol>
            {phase.heard && <p className="subtle heard-quote">&ldquo;{phase.heard.text}&rdquo;</p>}
          </div>
        )}

        {phase.k === "confirm" && (
          <ConfirmView
            heard={phase.heard}
            result={phase.result}
            recalled={phase.recalled}
            replyingTo={mode === "conversation" ? [...turns].reverse().find((t) => t.who === "them")?.text : undefined}
            onSay={(t) => speak(t, phase.heard)}
            onEdit={(t, sel) => edit(t, phase.heard, sel)}
            onRetry={startRec}
          />
        )}

        {phase.k === "editing" && (
          <div className="stage__body">
            <p className="eyebrow">{phase.heard ? "Fix it" : "Type what you want to say"}</p>
            <label htmlFor="editor" className="visually-hidden">
              Sentence to speak
            </label>
            <textarea
              id="editor"
              ref={editorRef}
              className="editor"
              value={phase.text}
              onChange={(e) => setPhase({ ...phase, text: e.target.value, select: undefined })}
              maxLength={600}
              placeholder="Type here…"
            />
            <div className="actions">
              <button type="button" className="btn btn--primary" disabled={!phase.text.trim()} onClick={() => speak(phase.text, phase.heard)}>
                <SpeakIcon /> Say it
              </button>
              <button type="button" className="btn btn--ghost" onClick={cancelEdit}>
                Cancel
              </button>
            </div>
            <div className="keys" aria-hidden="true" style={{ justifyContent: "flex-start" }}>
              <span>
                <kbd>⌘</kbd>
                <kbd>Enter</kbd> say it
              </span>
              <span><kbd>Esc</kbd> cancel</span>
            </div>
          </div>
        )}

        {phase.k === "speaking" && (
          <div className="stage__body">
            <p className="eyebrow">
              {!phase.playback ? "Getting your voice ready…" : demoVoice ? "Speaking · demo voice" : "Speaking in your voice"}
            </p>
            <Sentence text={phase.text} speaking />
            <LiveBars analyser={phase.playback?.analyser ?? null} active={!!phase.playback} />
            <div className="actions">
              <button type="button" className="btn btn--ghost" onClick={stopSpeaking}>
                <StopIcon size={18} /> Stop
              </button>
            </div>
          </div>
        )}

        {phase.k === "error" && (
          <div className="stage__error" role="alert">
            <span className="stage__error-icon">
              <AlertIcon size={28} />
            </span>
            <p className="prompt">{phase.message}</p>
            <div className="actions" style={{ justifyContent: "center" }}>
              <button type="button" className="btn btn--primary btn--medium" onClick={startRec}>
                <RedoIcon /> Try again
              </button>
              <button type="button" className="btn btn--ghost" onClick={() => edit("", null)}>
                <KeyboardIcon /> Type instead
              </button>
            </div>
          </div>
        )}
      </section>

      <QuickPhrases voice={voice} demo={demoVoice} playingText={phase.k === "speaking" ? phase.text : null} onSay={sayNow} />

      {touring && <Tour steps={MAIN_TOUR} onClose={endTour} />}

      {videoFor && <VideoMessage key={videoFor.id} text={videoFor.text} audio={videoFor.audio} onClose={() => setVideoFor(null)} />}

      <section className="history" aria-label="Said this session">
        <div className="history__head">
          <h2 className="section-title">Said this session</h2>
          {said.length > 0 && <span className="count">{said.length}</span>}
        </div>
        {said.length === 0 ? (
          <div className="empty-note">
            <span className="empty-note__art" aria-hidden="true" />
            <p>What you say collects here, so you can repeat it with one tap.</p>
          </div>
        ) : (
          <ol>
            {said.map((item) => (
              <li key={item.id} className="said" data-tone={item.id % 4}>
                <button
                  type="button"
                  className="icon-btn"
                  data-playing={replaying?.id === item.id}
                  onClick={() => replay(item)}
                  aria-label={replaying?.id === item.id ? "Stop" : `Say again: ${item.text}`}
                >
                  {replaying?.id === item.id ? <StopIcon size={18} /> : <PlayIcon size={18} />}
                </button>
                <span className="said__text">{item.text}</span>
                <span className="said__time">
                  {new Date(item.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn--quiet"
                  data-active={videoFor?.id === item.id}
                  onClick={() => setVideoFor(item)}
                  aria-label={`Make a video message: ${item.text}`}
                  title="Make a video message"
                >
                  <VideoIcon size={18} />
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function ConfirmView({
  heard,
  result,
  recalled,
  replyingTo,
  onSay,
  onEdit,
  onRetry,
}: {
  heard: Transcript;
  result: Reconstruction;
  recalled?: Recalled;
  replyingTo?: string;
  onSay: (text: string) => void;
  onEdit: (text: string, select?: [number, number]) => void;
  onRetry: () => void;
}) {
  const [first, ...alts] = result.candidates;
  return (
    <div className="stage__body">
      {replyingTo && (
        <p className="replying-to">
          <span>Replying to</span> &ldquo;{replyingTo}&rdquo;
        </p>
      )}
      <p className="eyebrow">Is this what you meant?</p>

      {recalled && (
        <p className="recalled">
          <SparkIcon size={16} />
          <span>
            <b>Remembered</b> · {recalled.taught ? "you taught Unmute this" : recalled.count === 1 ? "you’ve said this before" : `said ${recalled.count} times before`}
          </span>
        </p>
      )}

      {result.degraded ? (
        <div className="banner">
          <AlertIcon size={20} />
          <span>The language model is busy, so this is a basic cleanup of what we heard. Check it, or tap Edit.</span>
        </div>
      ) : (
        result.unclear && (
          <div className="banner">
            <AlertIcon size={20} />
            <span>That one was hard to make out. Check it carefully, or say it again.</span>
          </div>
        )
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <Sentence text={first.text} uncertain={first.uncertain} onFix={(s, e) => onEdit(first.text, [s, e])} />
        {first.uncertain.length > 0 && <p className="subtle">Dotted words are guesses. Tap one to fix it.</p>}
      </div>

      <div className="actions">
        <button type="button" className="btn btn--primary" onClick={() => onSay(first.text)} autoFocus>
          <SpeakIcon /> Say it
        </button>
        <button type="button" className="btn btn--quiet" onClick={() => onEdit(first.text)}>
          <PencilIcon size={20} /> Edit
        </button>
        <button type="button" className="btn btn--ghost" onClick={onRetry}>
          <RedoIcon size={20} /> Again
        </button>
      </div>

      {alts.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <p className="eyebrow">Or did you mean</p>
          <ul className="alts">
            {alts.map((c, i) => (
              <li key={c.text}>
                <button type="button" className="alt" onClick={() => onSay(c.text)}>
                  <kbd>{i + 2}</kbd>
                  <span>{c.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="keys" aria-hidden="true" style={{ justifyContent: "flex-start" }}>
        <span><kbd>Enter</kbd> say it</span>
        <span><kbd>E</kbd> edit</span>
        <span><kbd>R</kbd> again</span>
      </div>

      <Heard transcript={heard} />
    </div>
  );
}
