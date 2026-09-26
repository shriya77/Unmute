"use client";

import { useEffect, useRef, useState } from "react";
import { MicError, prepareSpeech, startRecording, type Recording } from "@/lib/client/audio";
import { ApiFailure, synthesize, transcribeAudio } from "@/lib/client/api";
import { learn, loadPhrases, saveLearned, saveLearnedClip, type VoiceProfile } from "@/lib/client/store";
import { cleanWords, isConfident, recall, type Learned } from "@/lib/recall";
import { MicButton } from "./MicButton";
import { AlertIcon, CheckIcon, CloseIcon, SparkIcon } from "./icons";

const TAKES = 3;
const MAX_TAKE_SECONDS = 15;

interface Take {
  id: number;
  state: "working" | "done" | "error";
  heard?: string;
  message?: string;
}

type Step =
  | { k: "write" }
  | { k: "takes" }
  | { k: "saving" }
  | { k: "done"; ready: boolean };

interface Props {
  voice: VoiceProfile;
  demo: boolean;
  learned: Learned[];
  onLearned: (l: Learned[]) => void;
  /** Sentences to offer as starting points (quick phrases are added too). */
  suggestions: string[];
  /** A clip of the phrase in their voice is ready. */
  onAudio: (text: string, clip: Blob) => void;
  onTry: () => void;
  onClose: () => void;
}

const same = (a: string, b: string) => cleanWords(a).join(" ") === cleanWords(b).join(" ");

/**
 * Teach Unmute a sentence on purpose: type it once, say it a few times the way
 * it comes out. Each take's transcript is stored, so the next time the
 * recognizer hears something like it, the sentence comes back instantly.
 */
export function TeachPhrase({ voice, demo, learned, onLearned, suggestions, onAudio, onTry, onClose }: Props) {
  const [step, setStep] = useState<Step>({ k: "write" });
  const [text, setText] = useState("");
  const [takes, setTakes] = useState<Take[]>([]);
  const [rec, setRec] = useState<Recording | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [phrases, setPhrases] = useState<string[]>([]);
  const nextId = useRef(1);
  const cardRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => void loadPhrases().then((p) => setPhrases(p.map((x) => x.text))), []);

  useEffect(() => {
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    inputRef.current?.focus();
  }, []);

  // Don't leave the microphone on if the card closes mid-take.
  const recRef = useRef(rec);
  recRef.current = rec;
  useEffect(() => () => recRef.current?.cancel(), []);

  const done = takes.filter((t) => t.state === "done");
  const busy = takes.some((t) => t.state === "working");

  const stop = async (r: Recording) => {
    setRec(null);
    const id = nextId.current++;
    setTakes((t) => [...t, { id, state: "working" }]);
    try {
      const wav = await prepareSpeech(await r.stop());
      const heard = await transcribeAudio(wav);
      if (!heard.text.trim()) throw new ApiFailure("No words came through that time. Try once more, a little closer to the mic.");
      setTakes((t) => t.map((x) => (x.id === id ? { id, state: "done", heard: heard.text.trim() } : x)));
    } catch (err) {
      const message = err instanceof MicError || err instanceof ApiFailure ? err.message : "That take didn't work. Try again.";
      setTakes((t) => t.map((x) => (x.id === id ? { id, state: "error", message } : x)));
    }
  };

  useEffect(() => {
    if (!rec) return;
    const id = window.setInterval(() => {
      const ms = performance.now() - rec.startedAt;
      setElapsed(ms);
      if (ms >= MAX_TAKE_SECONDS * 1000) void stop(rec);
    }, 200);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec]);

  const record = async () => {
    if (rec) return void stop(rec);
    setMicError(null);
    try {
      const r = await startRecording();
      setElapsed(0);
      setRec(r);
    } catch (err) {
      setMicError(err instanceof MicError ? err.message : "Couldn't start the microphone.");
    }
  };

  const save = async () => {
    const phrase = text.trim();
    setStep({ k: "saving" });
    let list = learned;
    for (const t of done) list = await learn(t.heard as string, phrase, true);
    onLearned(list);
    // Make it once in their voice now, so it plays the moment it's recognized.
    let ready = demo;
    if (!demo) {
      try {
        const clip = await synthesize(phrase, voice);
        if (clip) {
          await saveLearnedClip(voice.createdAt, phrase, clip);
          onAudio(phrase, clip);
          ready = true;
        }
      } catch {
        /* It will be made the first time it's used instead. */
      }
    }
    setStep({ k: "done", ready });
  };

  const forget = async (meant: string) => {
    const next = learned.filter((l) => l.meant !== meant);
    await saveLearned(next);
    onLearned(next);
  };

  const again = () => {
    setText("");
    setTakes([]);
    setStep({ k: "write" });
  };

  // A take that sounds like a different sentence it already knows.
  const clash = done
    .map((t) => recall(t.heard as string, learned).find((m) => !same(m.meant, text) && isConfident(m, t.heard as string)))
    .find(Boolean);

  const known = [...learned].sort((a, b) => Number(!!b.taught) - Number(!!a.taught) || b.count - a.count).slice(0, 40);
  const ideas = [...suggestions, ...phrases].filter((s, i, all) => s.trim() && all.findIndex((x) => same(x, s)) === i && !learned.some((l) => l.taught && same(l.meant, s))).slice(0, 6);

  return (
    <section className="video-card teach" ref={cardRef} aria-label="Teach Unmute a sentence">
      <div className="video-card__head">
        <h2 className="section-title">
          <SparkIcon size={20} /> Teach Unmute a sentence
        </h2>
        <button type="button" className="icon-btn icon-btn--quiet" onClick={onClose} aria-label="Close">
          <CloseIcon size={18} />
        </button>
      </div>

      {step.k === "write" && (
        <>
          <p className="video-card__lead">Something you say often, or that matters when it counts.</p>
          <form
            className="inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) setStep({ k: "takes" });
            }}
          >
            <label htmlFor="teach-text" className="visually-hidden">
              The sentence to teach
            </label>
            <input
              id="teach-text"
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="I need my inhaler."
              autoComplete="off"
              maxLength={200}
            />
            <button type="submit" className="btn btn--primary btn--small" disabled={!text.trim()}>
              Next
            </button>
          </form>
          {ideas.length > 0 && (
            <div className="chips" role="group" aria-label="Ideas">
              {ideas.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => setText(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}

          {known.length > 0 && (
            <details className="known">
              <summary>
                Recognizes {learned.length} {learned.length === 1 ? "sentence" : "sentences"} instantly
              </summary>
              <ul className="known__list">
                {known.map((l) => (
                  <li key={l.meant} className="known__item">
                    <span className="known__text">{l.meant}</span>
                    <span className="known__meta">{l.taught ? "Taught" : `Said ${l.count}×`}</span>
                    <button type="button" className="chip__x" onClick={() => void forget(l.meant)} aria-label={`Forget “${l.meant}”`}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {step.k === "takes" && (
        <>
          <blockquote className="video-card__quote">&ldquo;{text.trim()}&rdquo;</blockquote>
          <div className="teach__body">
            <div className="teach__mic">
              <MicButton
                state={rec ? "recording" : busy ? "busy" : "idle"}
                analyser={rec?.analyser ?? null}
                onPress={() => void record()}
                label={rec ? "Stop this take" : `Record take ${done.length + 1}`}
              />
              <p className="mic-label">{rec ? `Listening… ${Math.floor(elapsed / 1000)}s` : busy ? "Hearing it…" : done.length >= TAKES ? "That’s plenty" : `Take ${done.length + 1} of ${TAKES}`}</p>
            </div>
            <div className="video-card__side">
              <p className="subtle">
                Say it the way it usually comes out, not your most careful version. Each take shows Unmute another way the recognizer hears you.
              </p>
              <ol className="takes" aria-label="Takes">
                {takes.map((t, i) => (
                  <li key={t.id} className="take" data-state={t.state}>
                    <span className="take__n">{t.state === "done" ? <CheckIcon size={16} /> : i + 1}</span>
                    <span className="take__text">
                      {t.state === "working" ? "Hearing it…" : t.state === "done" ? <>Heard as &ldquo;{t.heard}&rdquo;</> : t.message}
                    </span>
                  </li>
                ))}
              </ol>
              {micError && (
                <div className="banner" role="alert">
                  <AlertIcon size={20} />
                  <span>{micError}</span>
                </div>
              )}
              {clash && (
                <div className="banner banner--calm">
                  <AlertIcon size={20} />
                  <span>
                    One take sounds like &ldquo;{clash.meant}&rdquo;, which Unmute already knows. It will learn both, and show both when it isn&rsquo;t sure.
                  </span>
                </div>
              )}
              <div className="actions">
                <button type="button" className="btn btn--primary btn--medium" disabled={!done.length || busy || !!rec} onClick={() => void save()}>
                  <CheckIcon size={20} /> {done.length >= TAKES ? "Save" : done.length ? `Save with ${done.length} ${done.length === 1 ? "take" : "takes"}` : "Save"}
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => setStep({ k: "write" })} disabled={!!rec}>
                  Change the words
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {step.k === "saving" && (
        <div className="video-card__body--single" aria-busy="true">
          <p className="video-card__lead">
            <span className="spinner" /> Saving, and getting it ready in your voice&hellip;
          </p>
        </div>
      )}

      {step.k === "done" && (
        <div className="video-card__body--single">
          <p className="video-card__lead">Learned &ldquo;{text.trim()}&rdquo;.</p>
          <p className="subtle">
            {step.ready
              ? "Next time you say it, Unmute will recognize it straight away and play it in your voice with no wait."
              : "Next time you say it, Unmute will recognize it straight away."}
          </p>
          <div className="actions">
            <button type="button" className="btn btn--primary btn--medium" onClick={onTry}>
              Try saying it
            </button>
            <button type="button" className="btn btn--soft btn--medium" onClick={again}>
              Teach another
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
