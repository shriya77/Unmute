"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MicError, playBlob, prepareSpeech, speakWithBrowser, startRecording, type Playback, type Recording } from "@/lib/client/audio";
import { ApiFailure, reconstructSentence, synthesize, transcribeAudio } from "@/lib/client/api";
import { addClarity, addCorrection, learn, loadLearnedAudio, loadWords, saveLearnedClip, saveWords, type VoiceProfile } from "@/lib/client/store";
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
import { AlertIcon, KeyboardIcon, PencilIcon, PlayIcon, RedoIcon, SparkIcon, SpeakIcon, StopIcon, VideoIcon } from "./icons";

export type Lamp = "off" | "listening" | "thinking" | "on-air";

type Phase =
  | { k: "idle" }
  | { k: "recording"; rec: Recording }
  | { k: "working"; step: "hearing" | "understanding"; heard?: Transcript }
  | { k: "confirm"; heard: Transcript; result: Reconstruction; recalled?: Recalled }
  | { k: "editing"; heard: Transcript | null; text: string; select?: [number, number] }
  | { k: "speaking"; text: string; playback: Playback | null }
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
        p = saved ? Promise.resolve(saved) : synthesize(text, voice);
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
    phase.k === "recording"
      ? "listening"
      : phase.k === "working" || (phase.k === "speaking" && !phase.playback)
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
        const context = { transcript: heard, topic, recent: recent.current, corrections, vocabulary: words };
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
  const speak = useCallback(
    async (raw: string, heard: Transcript | null) => {
      const text = raw.trim();
      if (!text) return;
      // How the sentence was confirmed, for the clarity log.
      const guesses = lastConfirm.current?.result.candidates ?? [];
      const outcome = guesses[0]?.text === text ? "first" : guesses.some((c) => c.text === text) ? "alt" : "edited";
      replaying?.playback.stop();
      setPhase({ k: "speaking", text, playback: null });
      try {
        const audio = await audioFor(text);
        const playback = audio ? playBlob(audio) : speakWithBrowser(text);
        setPhase({ k: "speaking", text, playback });

        setSaid((s) => [{ id: nextId.current++, text, at: Date.now(), audio }, ...s]);
        recent.current = [...recent.current, text].slice(-3);
        lastConfirm.current = null;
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
      } catch (err) {
        setPhase({ k: "error", message: messageOf(err) });
      }
    },
    [audioFor, onCorrections, onLearned, replaying, voice.createdAt],
  );

  /** Speak text that's already approved (a quick phrase), interrupting whatever is happening. */
  const sayNow = useCallback(
    async (text: string, audio: Blob | null) => {
      replaying?.playback.stop();
      const p = phaseRef.current;
      if (p.k === "recording") p.rec.cancel();
      if (p.k === "speaking") p.playback?.stop();
      const playback = audio ? playBlob(audio) : speakWithBrowser(text);
      setPhase({ k: "speaking", text, playback });
      setSaid((s) => [{ id: nextId.current++, text, at: Date.now(), audio }, ...s]);
      await playback.done;
      setPhase((cur) => (cur.k === "speaking" && cur.text === text ? { k: "idle" } : cur));
    },
    [replaying],
  );

  const stopSpeaking = () => {
    const p = phaseRef.current;
    if (p.k === "speaking") p.playback?.stop();
    setPhase({ k: "idle" });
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
      const typing = e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA");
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
  }, [startRec, stopRec, cancelRec, speak]);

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

      <section className="stage" aria-live="polite" hidden={teaching}>
        {phase.k === "idle" && (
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
              <button type="button" className="btn btn--soft btn--small" onClick={() => setTeaching(true)}>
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
  onSay,
  onEdit,
  onRetry,
}: {
  heard: Transcript;
  result: Reconstruction;
  recalled?: Recalled;
  onSay: (text: string) => void;
  onEdit: (text: string, select?: [number, number]) => void;
  onRetry: () => void;
}) {
  const [first, ...alts] = result.candidates;
  return (
    <div className="stage__body">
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
