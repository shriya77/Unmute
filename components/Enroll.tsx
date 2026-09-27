"use client";

import { useEffect, useRef, useState } from "react";
import { MicError, playBlob, prepareVoiceSample, startRecording, type Playback, type Recording, type VoiceSample } from "@/lib/client/audio";
import { ApiFailure, designVoice, sampleScript } from "@/lib/client/api";
import type { VoiceProfile } from "@/lib/client/store";
import { MicButton } from "./MicButton";
import { WaveThumb } from "./WaveThumb";
import { AlertIcon, ArrowLeftIcon, ArrowRightIcon, BookIcon, CheckIcon, LockIcon, PlayIcon, RedoIcon, SparkIcon, StopIcon, UploadIcon } from "./icons";

// The opening of the Rainbow Passage — the standard text speech-language
// pathologists use to hear a voice. Phonetically broad, about ten seconds aloud.
const PASSAGE =
  "When the sunlight strikes raindrops in the air, they act as a prism and form a rainbow. The rainbow is a division of white light into many beautiful colors.";

// Starting points for a designed voice. Tapping one fills the description.
const VOICE_IDEAS = [
  "A warm, calm, lower-pitched voice of a man in his fifties",
  "A bright, friendly voice of a woman in her twenties",
  "A gentle, soft-spoken older voice that takes its time",
  "A clear, confident voice with a light Southern accent",
];

type Source = VoiceProfile["source"];

type Step =
  | { k: "choose" }
  | { k: "record"; rec: Recording | null }
  | { k: "upload" }
  | { k: "design"; description: string; busy: boolean; error?: string }
  | { k: "processing"; label: string }
  | { k: "preview"; sample: VoiceSample; source: Source; refText: string; description?: string }
  | { k: "error"; message: string; back: "record" | "upload" };

interface Props {
  onDone: (voice: VoiceProfile) => void;
  onCancel?: () => void;
  demo: boolean;
}

export function Enroll({ onDone, onCancel, demo }: Props) {
  const [step, setStep] = useState<Step>({ k: "choose" });
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState<Playback | null>(null);
  const [over, setOver] = useState(false);
  // Cloning a voice from a file needs the speaker's say-so.
  const [ownVoice, setOwnVoice] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const playingRef = useRef<Playback | null>(null);
  playingRef.current = playing;
  useEffect(() => () => playingRef.current?.stop(), []);

  const recording = step.k === "record" && step.rec ? step.rec : null;
  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      const ms = performance.now() - recording.startedAt;
      setElapsed(ms);
      if (ms > 25_000) void finishRecording(recording);
    }, 200);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  const beginRecording = async () => {
    try {
      const rec = await startRecording();
      setElapsed(0);
      setStep({ k: "record", rec });
    } catch (err) {
      setStep({ k: "error", message: err instanceof MicError ? err.message : "Couldn't start the microphone.", back: "record" });
    }
  };

  const finishRecording = async (rec: Recording) => {
    setStep({ k: "processing", label: "Finding the clearest part…" });
    try {
      const sample = await prepareVoiceSample(await rec.stop());
      setStep({ k: "preview", sample, source: "recorded", refText: await scriptFor(sample) });
    } catch (err) {
      setStep({ k: "error", message: err instanceof MicError ? err.message : "That recording didn't work.", back: "record" });
    }
  };

  const takeFile = async (file: File) => {
    setOwnVoice(false);
    setStep({ k: "processing", label: "Finding the clearest part…" });
    try {
      const sample = await prepareVoiceSample(file);
      // Knowing what is said in the sample improves cloning. For an older
      // recording we don't know, so transcribe it.
      const refText = demo ? "" : await sampleScript(sample.wav);
      setStep({ k: "preview", sample, source: "uploaded", refText });
    } catch (err) {
      setStep({ k: "error", message: err instanceof MicError ? err.message : "Couldn't use that file.", back: "upload" });
    }
  };

  const createVoice = async (description: string) => {
    setStep({ k: "design", description, busy: true });
    try {
      const sample = await prepareVoiceSample(await designVoice(description, PASSAGE));
      setStep({ k: "preview", sample, source: "designed", refText: await scriptFor(sample), description });
    } catch (err) {
      const message = err instanceof ApiFailure || err instanceof MicError ? err.message : "Couldn't create that voice. Try again.";
      setStep({ k: "design", description, busy: false, error: message });
    }
  };

  // The passage is the script, unless the reading ran long and was cut: then the
  // passage no longer matches the audio, and a mismatched script makes the clone
  // speak the missing words ("…many beautiful colors, yes."). Use what's
  // actually in the kept audio instead.
  const scriptFor = async (sample: VoiceSample) => (!sample.cut ? PASSAGE : demo ? "" : sampleScript(sample.wav));

  const togglePreview = (sample: VoiceSample) => {
    if (playing) {
      playing.stop();
      setPlaying(null);
      return;
    }
    const p = playBlob(sample.wav);
    setPlaying(p);
    void p.done.then(() => setPlaying((cur) => (cur === p ? null : cur)));
  };

  const accept = (s: Extract<Step, { k: "preview" }>) => {
    playing?.stop();
    onDone({
      wav: s.sample.wav,
      refText: s.refText,
      seconds: s.sample.seconds,
      peaks: s.sample.peaks,
      source: s.source,
      description: s.description,
      createdAt: Date.now(),
      scriptChecked: true,
    });
  };

  const back = () => {
    if (step.k === "record" && step.rec) step.rec.cancel();
    playing?.stop();
    setStep({ k: "choose" });
  };

  return (
    <>
      {step.k === "choose" && (
        <>
          <header className="hero">
            <HeroArt />
            <div className="hero__copy">
              <h1>
                Be heard in <em>your own</em> voice.
              </h1>
              <p>
                Say it however it comes out. Unmute works out what you meant, lets you check it, then says it clearly, in a voice that sounds like you.
              </p>
            </div>
          </header>

          <div className="section-head">
            <h2 className="section-title">First, the voice Unmute will speak with</h2>
            <p className="subtle">Pick whichever feels easier. You can change it any time.</p>
          </div>
          <div className="choices">
            <button type="button" className="choice" data-tone="butter" onClick={() => setStep({ k: "record", rec: null })}>
              <span className="choice__icon">
                <BookIcon />
              </span>
              <span className="choice__text">
                <h3>Read a short passage</h3>
                <p>Two sentences, read aloud at your own pace.</p>
              </span>
              <span className="choice__go" aria-hidden="true">
                <ArrowRightIcon size={20} />
              </span>
            </button>
            <button type="button" className="choice" data-tone="lilac" onClick={() => setStep({ k: "upload" })}>
              <span className="choice__icon">
                <UploadIcon />
              </span>
              <span className="choice__text">
                <h3>Use an older recording</h3>
                <p>A voicemail or video from before your speech changed gives the most natural result.</p>
              </span>
              <span className="choice__go" aria-hidden="true">
                <ArrowRightIcon size={20} />
              </span>
            </button>
            <button type="button" className="choice" data-tone="sky" onClick={() => setStep({ k: "design", description: "", busy: false })}>
              <span className="choice__icon">
                <SparkIcon />
              </span>
              <span className="choice__text">
                <h3>Design a new voice</h3>
                <p>No recordings to use? Describe a voice, and Unmute will create it for you.</p>
              </span>
              <span className="choice__go" aria-hidden="true">
                <ArrowRightIcon size={20} />
              </span>
            </button>
          </div>

          <p className="privacy">
            <LockIcon size={18} />
            <span>Your voice sample stays in this browser. It&rsquo;s sent only to generate speech, and Unmute never stores it on a server.</span>
          </p>
          {onCancel && (
            <button type="button" className="btn btn--ghost back" onClick={onCancel}>
              <ArrowLeftIcon size={20} /> Keep my current voice
            </button>
          )}
        </>
      )}

      {step.k !== "choose" && (
        <button type="button" className="btn btn--ghost btn--small back" onClick={back}>
          <ArrowLeftIcon size={18} /> Back
        </button>
      )}

      {step.k === "record" && (
        <section className="stage">
          <div className="stage__center">
            <p className="eyebrow">{step.rec ? "Listening — read at your own pace" : "Read this aloud"}</p>
            <p className="passage">{PASSAGE}</p>
            <p className="passage__source">From the Rainbow Passage, the text speech therapists use to hear a voice.</p>
            <MicButton
              state={step.rec ? "recording" : "idle"}
              analyser={step.rec?.analyser ?? null}
              onPress={() => (step.rec ? finishRecording(step.rec) : beginRecording())}
              label={step.rec ? "Stop recording" : "Start recording"}
            />
            <p className="timer">
              {step.rec ? (
                <>
                  <b>{Math.floor(elapsed / 1000)}s</b> · tap when you finish
                </>
              ) : (
                "Tap the button, then read"
              )}
            </p>
          </div>
        </section>
      )}

      {step.k === "upload" && (
        <section className="stage">
          <div className="stage__center">
            <label
              className="drop"
              data-over={over}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void takeFile(f);
              }}
            >
              <span className="choice__icon">
                <UploadIcon />
              </span>
              <strong>Drop a recording here, or choose a file</strong>
              <span className="subtle">Audio or video: MP3, M4A, WAV, MP4 or MOV. At least 6 seconds of speech. We&rsquo;ll pick out the clearest part. Only use a recording of your own voice.</span>
              <input
                ref={fileRef}
                type="file"
                accept="audio/*,video/*"
                className="visually-hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void takeFile(f);
                }}
              />
              <span className="btn btn--quiet" aria-hidden="true">
                Choose a file
              </span>
            </label>
          </div>
        </section>
      )}

      {step.k === "design" && (
        <section className="stage">
          <div className="stage__body">
            <p className="eyebrow">Design a voice</p>
            <h2 className="prompt">Describe the voice you want to be heard in.</h2>
            <p className="subtle">Age, warmth, pitch, pace, accent: whatever feels like you. Start from an idea below or write your own.</p>
            <ul className="idea-list" aria-label="Ideas">
              {VOICE_IDEAS.map((idea) => (
                <li key={idea}>
                  <button
                    type="button"
                    className="idea"
                    aria-pressed={step.description === idea}
                    disabled={step.busy}
                    onClick={() => setStep({ ...step, description: idea, error: undefined })}
                  >
                    {idea}
                  </button>
                </li>
              ))}
            </ul>
            <label htmlFor="voice-desc" className="visually-hidden">
              Voice description
            </label>
            <textarea
              id="voice-desc"
              className="editor editor--sm"
              value={step.description}
              onChange={(e) => setStep({ ...step, description: e.target.value, error: undefined })}
              placeholder="A warm, unhurried voice of a woman in her forties, slightly husky…"
              maxLength={400}
              disabled={step.busy}
            />
            {demo && (
              <div className="banner banner--calm">
                <AlertIcon size={20} />
                <span>Designing a voice needs a deAPI key. Add one to .env.local to try it.</span>
              </div>
            )}
            {step.error && (
              <div className="banner" role="alert">
                <AlertIcon size={20} />
                <span>{step.error}</span>
              </div>
            )}
            <div className="actions">
              <button
                type="button"
                className="btn btn--primary"
                disabled={step.busy || demo || step.description.trim().length < 8}
                onClick={() => createVoice(step.description.trim())}
              >
                {step.busy ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Creating your voice…
                  </>
                ) : (
                  <>
                    <SparkIcon /> Create this voice
                  </>
                )}
              </button>
            </div>
            {step.busy && <p className="subtle">This can take a little while. It reads a short passage in the new voice so you can hear it.</p>}
          </div>
        </section>
      )}

      {step.k === "processing" && (
        <section className="stage">
          <div className="stage__center">
            <ol className="steps">
              <li data-state="active">
                <span className="spinner" /> {step.label}
              </li>
            </ol>
          </div>
        </section>
      )}

      {step.k === "preview" && (
        <section className="stage">
          <div className="stage__body">
            <p className="eyebrow">{step.source === "designed" ? "Your new voice" : "Your voice"}</p>
            <h2 className="prompt">Here&rsquo;s the sample Unmute will speak with.</h2>
            <p className="subtle">
              {step.source === "designed"
                ? "Play it. If it feels right, use it. Unmute will speak in this exact voice from now on."
                : "Play it back. If it sounds like you, use it. You can change it any time."}
            </p>
            <div className="sample">
              <button
                type="button"
                className="icon-btn"
                data-playing={!!playing}
                onClick={() => togglePreview(step.sample)}
                aria-label={playing ? "Stop" : "Play sample"}
              >
                {playing ? <StopIcon size={18} /> : <PlayIcon size={18} />}
              </button>
              <div className="sample__wave">
                <WaveThumb peaks={step.sample.peaks} />
              </div>
              <span className="sample__len">{step.sample.seconds.toFixed(1)} s</span>
            </div>
            {step.source === "uploaded" && (
              <label className="consent">
                <input type="checkbox" checked={ownVoice} onChange={(e) => setOwnVoice(e.target.checked)} />
                <span>This recording is of my own voice. Unmute will speak in it, so it must not be anyone else&rsquo;s.</span>
              </label>
            )}
            <div className="actions">
              <button type="button" className="btn btn--primary" disabled={step.source === "uploaded" && !ownVoice} onClick={() => accept(step)}>
                <CheckIcon /> Use this voice
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  playing?.stop();
                  setStep(
                    step.source === "recorded"
                      ? { k: "record", rec: null }
                      : step.source === "designed"
                        ? { k: "design", description: step.description ?? "", busy: false }
                        : { k: "upload" },
                  );
                }}
              >
                <RedoIcon size={20} /> {step.source === "designed" ? "Change the description" : "Try again"}
              </button>
            </div>
          </div>
        </section>
      )}

      {step.k === "error" && (
        <section className="stage">
          <div className="stage__error" role="alert">
            <span className="stage__error-icon">
              <AlertIcon size={28} />
            </span>
            <p className="prompt">{step.message}</p>
            <button
              type="button"
              className="btn btn--primary btn--medium"
              onClick={() => setStep(step.back === "record" ? { k: "record", rec: null } : { k: "upload" })}
            >
              <RedoIcon /> Try again
            </button>
          </div>
        </section>
      )}
    </>
  );
}

/** A calm, abstract scene: a sunset orb with sound rippling out, and a few soft shapes drifting by. */
function HeroArt() {
  return (
    <div className="hero__art" aria-hidden="true">
      <svg viewBox="0 0 320 240">
        <defs>
          <radialGradient id="hero-glow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="var(--orb-3)" stopOpacity="0.4" />
            <stop offset="0.6" stopColor="var(--lilac)" stopOpacity="0.18" />
            <stop offset="1" stopColor="var(--lilac)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g className="hero__ripples" fill="none" stroke="var(--orb-2)" strokeWidth="1.5">
          <circle cx="160" cy="122" r="84" opacity="0.35" />
          <circle cx="160" cy="122" r="106" opacity="0.2" />
          <circle cx="160" cy="122" r="128" opacity="0.1" />
        </g>
        <circle cx="160" cy="122" r="92" fill="url(#hero-glow)" />
        <circle className="hero__float hero__float--a" cx="44" cy="66" r="16" fill="var(--butter)" />
        <rect className="hero__float hero__float--b" x="258" y="38" width="30" height="30" rx="10" fill="var(--lilac)" />
        <circle className="hero__float hero__float--c" cx="276" cy="188" r="11" fill="var(--sky)" />
        <path className="hero__float hero__float--d" d="M30 182c8-14 26-14 34 0" fill="none" stroke="var(--sage)" strokeWidth="7" strokeLinecap="round" />
      </svg>
      <span className="hero__glyph">
        <img src="/unmute-glyph.png" width={640} height={640} alt="" />
      </span>
    </div>
  );
}
