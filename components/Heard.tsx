"use client";

import type { Transcript } from "@/lib/types";

const LOW = 0.6;

/** What the recognizer actually heard, with the words it was unsure of marked. */
export function Heard({ transcript }: { transcript: Transcript }) {
  const pct = transcript.confidence === null ? null : Math.round(transcript.confidence * 100);
  return (
    <section className="heard" aria-label="What the recognizer heard">
      <div className="heard__head">
        <p className="eyebrow">What we heard</p>
        {pct !== null && (
          <span className="meter" title="How sure the speech recognizer was, on average">
            <span className="meter__track">
              <span className="meter__fill" data-low={pct < LOW * 100} style={{ width: `${pct}%` }} />
            </span>
            {pct}% clear
          </span>
        )}
      </div>
      {transcript.words.length ? (
        <p className="heard__words">
          {transcript.words.map((w, i) => (
            <span
              key={i}
              className="heard__word"
              data-low={w.confidence !== null && w.confidence < LOW}
              title={w.confidence === null ? undefined : `${Math.round(w.confidence * 100)}% sure`}
            >
              {w.text}
            </span>
          ))}
        </p>
      ) : (
        <p className="subtle">Nothing recognizable.</p>
      )}
    </section>
  );
}
