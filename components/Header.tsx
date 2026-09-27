"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { playBlob, type Playback } from "@/lib/client/audio";
import type { VoiceProfile } from "@/lib/client/store";
import type { Lamp } from "./Studio";
import { ThemeToggle } from "./ThemeToggle";
import { WaveThumb } from "./WaveThumb";
import { PlayIcon, StopIcon } from "./icons";

const LAMP_LABEL: Record<Lamp, string> = {
  off: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  "on-air": "Speaking",
};

interface Props {
  lamp: Lamp;
  voice: VoiceProfile | null;
  /** Sentences it recognizes instantly. */
  learned: number;
  corrections: number;
  onNewVoice: () => void;
  onClearLearned: () => void;
  onForgetAll: () => void;
}

export function Header({ lamp, voice, learned, corrections, onNewVoice, onClearLearned, onForgetAll }: Props) {
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState<Playback | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Stable array, so the chip's waveform isn't redrawn on every header render.
  const chipPeaks = useMemo(() => voice?.peaks.filter((_, i) => i % 3 === 0) ?? [], [voice]);

  useEffect(() => {
    if (!open) {
      setConfirmForget(false);
      return;
    }
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggleSample = () => {
    if (!voice) return;
    if (playing) {
      playing.stop();
      setPlaying(null);
      return;
    }
    const p = playBlob(voice.wav);
    setPlaying(p);
    void p.done.then(() => setPlaying((cur) => (cur === p ? null : cur)));
  };

  return (
    <header className="top">
      <div className="brand">
        <p className="wordmark">
          <img className="wordmark__mark" src="/unmute-mark.png" width={44} height={44} alt="" />
          unmute
        </p>
        <span className="lamp" data-state={lamp} role="status" aria-live="polite">
          <span className="lamp__label">{LAMP_LABEL[lamp]}</span>
        </span>
      </div>

      <div className="top__right">
        <ThemeToggle />
        {voice && (
          <div className="menu-wrap" ref={wrapRef}>
            <button type="button" className="voice-chip" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
              <span className="voice-chip__thumb">
                <WaveThumb peaks={chipPeaks} />
              </span>
              <span className="voice-chip__label">Your voice</span>
            </button>

            {open && (
              <div className="menu" role="dialog" aria-label="Your voice and what Unmute has learned">
                <div>
                  <h2>Your voice</h2>
                  <p className="menu__meta">
                    {voice.seconds.toFixed(1)} s ·{" "}
                    {voice.source === "recorded" ? "recorded" : voice.source === "designed" ? "designed" : "from a recording"}{" "}
                    {new Date(voice.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}
                  </p>
                  {voice.description && <p className="menu__meta">&ldquo;{voice.description}&rdquo;</p>}
                </div>
                <div className="menu__row">
                  <button type="button" className="icon-btn" data-playing={!!playing} onClick={toggleSample} aria-label={playing ? "Stop" : "Play voice sample"}>
                    {playing ? <StopIcon size={18} /> : <PlayIcon size={18} />}
                  </button>
                  <div style={{ flex: 1, height: 36 }}>
                    <WaveThumb peaks={voice.peaks} />
                  </div>
                </div>
                <div className="menu__actions">
                  <button
                    type="button"
                    className="btn btn--quiet btn--small"
                    onClick={() => {
                      playing?.stop();
                      setOpen(false);
                      onNewVoice();
                    }}
                  >
                    Use a different sample
                  </button>
                </div>

                <hr className="menu__divider" />

                <div>
                  <h2>What it has learned</h2>
                  <p className="menu__meta">
                    {learned + corrections === 0
                      ? "Each sentence you confirm teaches Unmute how you speak. Nothing yet."
                      : `Recognizes ${learned} ${learned === 1 ? "sentence" : "sentences"} you’ve said, instantly, and uses ${corrections} ${corrections === 1 ? "correction" : "corrections"} to sharpen its other guesses.`}
                  </p>
                </div>
                <div className="menu__actions">
                  <Link href="/log" className="btn btn--soft btn--small">
                    Open your clarity log
                  </Link>
                  <button
                    type="button"
                    className="btn btn--soft btn--small"
                    onClick={() => {
                      setOpen(false);
                      window.dispatchEvent(new Event("unmute:tour"));
                    }}
                  >
                    Take the tour
                  </button>
                  {learned + corrections > 0 && (
                    <button type="button" className="btn btn--ghost btn--small" onClick={onClearLearned}>
                      Start learning over
                    </button>
                  )}
                </div>

                <hr className="menu__divider" />

                <div className="menu__actions">
                  <button
                    type="button"
                    className="btn btn--danger btn--small"
                    onClick={() => {
                      if (!confirmForget) return setConfirmForget(true);
                      playing?.stop();
                      setOpen(false);
                      onForgetAll();
                    }}
                  >
                    {confirmForget ? "Tap again to erase everything" : "Erase my voice and data"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
