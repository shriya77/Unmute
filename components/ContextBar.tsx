"use client";

import { memo, useState } from "react";

// One-tap context. Each sets the "Talking about" field, which steers the guesses.
const TOPICS = [
  { label: "Doctor", value: "a doctor's visit" },
  { label: "Family", value: "talking with family" },
  { label: "Work", value: "a work call" },
  { label: "Ordering food", value: "ordering food" },
  { label: "Phone call", value: "a phone call" },
];

interface Props {
  topic: string;
  onTopic: (t: string) => void;
  words: string[];
  onWords: (w: string[]) => void;
}

/**
 * Context that helps Unmute guess: what the conversation is about, and the
 * person's own words (names, medications, places) that recognizers mangle.
 */
// Memoized: Studio re-renders several times a second while recording (the timer).
export const ContextBar = memo(function ContextBar({ topic, onTopic, words, onWords }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  const add = () => {
    const next = [...words];
    for (const raw of draft.split(/[,\n]/)) {
      const w = raw.trim().slice(0, 60);
      if (w && !next.some((x) => x.toLowerCase() === w.toLowerCase())) next.push(w);
    }
    onWords(next.slice(0, 100));
    setDraft("");
  };

  return (
    <div className="context">
      <div className="topic-wrap">
        <div className="topic">
          <label htmlFor="topic">Talking about</label>
          <input
            id="topic"
            value={topic}
            onChange={(e) => onTopic(e.target.value)}
            placeholder="e.g. a doctor's visit"
            autoComplete="off"
            maxLength={200}
          />
          <button type="button" className="words-toggle" aria-expanded={open} aria-controls="words-panel" onClick={() => setOpen((o) => !o)}>
            Your words{words.length > 0 && <span className="words-toggle__count">{words.length}</span>}
          </button>
        </div>
        <div className="chips" role="group" aria-label="Quick topics">
          {TOPICS.map((t) => (
            <button
              key={t.value}
              type="button"
              className="chip"
              aria-pressed={topic === t.value}
              onClick={() => onTopic(topic === t.value ? "" : t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {open && (
        <div id="words-panel" className="words">
          <p className="words__intro">
            <b>Names and words you use often</b>: family, medications, places. When Unmute isn&rsquo;t sure what it heard, it
            prefers these.
          </p>
          {words.length > 0 && (
            <ul className="word-list" aria-label="Your words">
              {words.map((w) => (
                <li key={w} className="word-chip">
                  <span>{w}</span>
                  <button type="button" className="chip__x" aria-label={`Remove ${w}`} onClick={() => onWords(words.filter((x) => x !== w))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <label htmlFor="new-word" className="visually-hidden">
              Add words, separated by commas
            </label>
            <input
              id="new-word"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="e.g. Priya, levodopa"
              autoComplete="off"
            />
            <button type="submit" className="btn btn--soft btn--small" disabled={!draft.trim()}>
              Add
            </button>
          </form>
        </div>
      )}
    </div>
  );
});
