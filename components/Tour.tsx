"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon } from "./icons";

export interface TourStep {
  /** CSS selector of the element to spotlight. Steps whose element isn't on screen are skipped. */
  target: string;
  title: string;
  body: string;
  /** Spotlight as a circle (for round things like the mic). */
  round?: boolean;
}

// Set once the tour has been seen. Erasing everything clears it, so a fresh start gets the tour again.
const SEEN_KEY = "unmute.tour";

export function tourSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true; // storage unavailable: don't nag
  }
}

export function markTourSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* fine */
  }
}

export function resetTour(): void {
  try {
    localStorage.removeItem(SEEN_KEY);
  } catch {
    /* fine */
  }
}

const GAP = 14; // between the spotlight and the card
const EDGE = 16; // keep the card this far from the viewport edges

/**
 * A step-by-step spotlight tour: dims the page, cuts a hole around one thing at
 * a time, and explains it in a small card next to it. Keyboard: → next, ← back,
 * Esc to leave. While it's open, the app's own shortcuts are paused.
 */
export function Tour({ steps: all, onClose }: { steps: TourStep[]; onClose: () => void }) {
  const [steps] = useState(() => all.filter((s) => document.querySelector(s.target)));
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [card, setCard] = useState<{ top: number; left: number; width: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  // Nothing to show (e.g. the screen changed): close quietly.
  useEffect(() => {
    if (!steps.length) onClose();
  }, [steps.length, onClose]);

  const measure = useCallback(() => {
    const el = step && document.querySelector(step.target);
    if (!el) return;
    const r = el.getBoundingClientRect();
    setRect(r);
    const width = Math.min(360, window.innerWidth - EDGE * 2);
    const h = cardRef.current?.offsetHeight ?? 200;
    const below = r.bottom + GAP + h <= window.innerHeight - EDGE;
    const above = r.top - GAP - h >= EDGE;
    let top = below ? r.bottom + GAP : above ? r.top - GAP - h : window.innerHeight - h - EDGE;
    top = Math.max(EDGE, Math.min(top, window.innerHeight - h - EDGE));
    const left = Math.max(EDGE, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - EDGE));
    setCard({ top, left, width });
  }, [step]);

  // Bring each step's element into view, then follow it while it settles.
  useLayoutEffect(() => {
    const el = step && document.querySelector(step.target);
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    // Something else can move the page just after we scroll — the browser
    // restoring the old scroll position after a reload, or content loading in
    // above. If that pushes the element off screen, bring it back once.
    const offScreen = () => {
      const r = el.getBoundingClientRect();
      return r.bottom < 0 || r.top > window.innerHeight;
    };
    const recheck = window.setTimeout(() => offScreen() && el.scrollIntoView({ block: "center" }), 1200);
    let raf = 0;
    const until = performance.now() + 1500;
    const follow = () => {
      measure();
      if (performance.now() < until) raf = requestAnimationFrame(follow);
    };
    follow();
    nextRef.current?.focus({ preventScroll: true });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(recheck);
    };
  }, [step, measure]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [measure]);

  const next = useCallback(() => (last ? onClose() : setI((n) => n + 1)), [last, onClose]);
  const back = useCallback(() => setI((n) => Math.max(0, n - 1)), []);

  // Captured before the app's own shortcuts, so Space doesn't start recording mid-tour.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key === "Shift") return;
      e.stopImmediatePropagation();
      // Space and Enter only ever press a tour button, never scroll the page behind.
      const onButton = e.target instanceof HTMLButtonElement && !!cardRef.current?.contains(e.target);
      if ((e.key === " " || e.key === "Enter") && !onButton) {
        e.preventDefault();
        if (e.key === "Enter") next();
        return;
      }
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") back();
      // Enter and Space still activate the focused button.
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [next, back, onClose]);

  if (!step) return null;
  const pad = 8;
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      {/* Catches clicks so nothing behind the tour is pressed by accident. */}
      <div className="tour__shield" onClick={(e) => e.stopPropagation()} />
      {rect && (
        <div
          className="tour__spot"
          style={{
            top: rect.top - pad,
            left: rect.left - pad,
            width: rect.width + pad * 2,
            height: rect.height + pad * 2,
            borderRadius: step.round ? "50%" : undefined,
          }}
          aria-hidden="true"
        />
      )}
      <div ref={cardRef} className="tour__card" style={card ? { top: card.top, left: card.left, width: card.width } : { opacity: 0, pointerEvents: "none" }}>
        <div className="tour__head">
          <span className="tour__count">
            {i + 1} of {steps.length}
          </span>
          <button type="button" className="tour__skip" onClick={onClose} aria-label="Close the tour">
            <CloseIcon size={16} />
          </button>
        </div>
        <h2 id="tour-title" className="tour__title">
          {step.title}
        </h2>
        <p id="tour-body" className="tour__body" aria-live="polite">
          {step.body}
        </p>
        <div className="tour__foot">
          <div className="tour__dots" aria-hidden="true">
            {steps.map((s, n) => (
              <span key={s.target} data-on={n === i} />
            ))}
          </div>
          <div className="tour__nav">
            {i > 0 ? (
              <button type="button" className="btn btn--ghost btn--small" onClick={back}>
                <ArrowLeftIcon size={16} /> Back
              </button>
            ) : (
              <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>
                Skip
              </button>
            )}
            <button ref={nextRef} type="button" className="btn btn--primary btn--small" onClick={next}>
              {last ? "Got it" : "Next"} {!last && <ArrowRightIcon size={16} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The tour of the main screen. Short on purpose: one idea per stop. */
export const MAIN_TOUR: TourStep[] = [
  {
    target: ".stage .mic__btn",
    round: true,
    title: "Tap to talk",
    body: "Say it however it comes out. Unmute works out what you meant and shows it to you first. Nothing is said out loud until you tap Say it.",
  },
  {
    target: ".context",
    title: "Help it understand you",
    body: "Pick what you’re talking about, like Doctor or Family, and add your own words: names, medications, places. Unmute uses them to guess better.",
  },
  {
    target: '[data-tour="teach"]',
    title: "Teach it your sentences",
    body: "Say an important sentence a few times. After that, Unmute recognizes it straight away and plays it in your voice with no wait.",
  },
  {
    target: ".mode-row",
    title: "Talking with someone?",
    body: "Switch to Conversation. Tap Listen when they speak: you’ll see their words, and replies you can say with one tap.",
  },
  {
    target: ".phrases",
    title: "Quick phrases",
    body: "One tap, instant, in your voice. Urgent ones come first. Tap Edit to make the list yours.",
  },
  {
    target: ".history",
    title: "Everything you’ve said",
    body: "Replay any sentence, or turn it into a short video message of you saying it.",
  },
  {
    target: ".voice-chip",
    title: "Your voice and progress",
    body: "Hear or change your voice, see what Unmute has learned, and open your clarity log to share with a speech therapist. You can replay this tour from here.",
  },
];
