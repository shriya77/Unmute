"use client";

import { splitUncertain } from "@/lib/highlight";

interface Props {
  text: string;
  uncertain?: string[];
  /** Tap an uncertain word to fix just that part. */
  onFix?: (start: number, end: number) => void;
  speaking?: boolean;
}

export function Sentence({ text, uncertain = [], onFix, speaking }: Props) {
  const pieces = splitUncertain(text, uncertain);
  return (
    <p className={`sentence${speaking ? " sentence--speaking" : ""}`} aria-live="polite">
      {pieces.map((p) =>
        p.unsure && onFix ? (
          <button
            key={p.start}
            type="button"
            className="unsure"
            onClick={() => onFix(p.start, p.end)}
            title="Not sure about this part. Tap to fix it."
            aria-label={`${p.text} (not sure — tap to fix)`}
          >
            {p.text}
          </button>
        ) : (
          <span key={p.start}>{p.text}</span>
        ),
      )}
    </p>
  );
}
