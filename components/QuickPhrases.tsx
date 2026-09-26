"use client";

import { memo, useEffect, useRef, useState } from "react";
import { ApiFailure, synthesize } from "@/lib/client/api";
import { loadPhraseAudio, loadPhrases, savePhraseClip, savePhrases, DEFAULT_PHRASES, type Phrase, type VoiceProfile } from "@/lib/client/store";

interface Props {
  voice: VoiceProfile;
  /** Demo mode: no cloned voice, so phrases use the browser's voice. */
  demo: boolean;
  /** Text currently being spoken, to highlight its button. */
  playingText: string | null;
  onSay: (text: string, audio: Blob | null) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One-tap phrases, made once in the person's voice and stored on the device,
 * so they play instantly: no recording, no waiting.
 */
// Memoized: Studio re-renders several times a second while recording (the timer).
export const QuickPhrases = memo(function QuickPhrases({ voice, demo, playingText, onSay }: Props) {
  const [phrases, setPhrases] = useState<Phrase[] | null>(null);
  const [clips, setClips] = useState<Record<string, Blob>>({});
  const [preparing, setPreparing] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;

  useEffect(() => {
    void loadPhrases().then(setPhrases);
    void loadPhraseAudio(voice.createdAt).then(setClips);
  }, [voice.createdAt]);

  const mark = (text: string, on: boolean) =>
    setPreparing((s) => {
      const n = new Set(s);
      if (on) n.add(text);
      else n.delete(text);
      return n;
    });

  const make = async (text: string): Promise<Blob | null> => {
    const blob = await synthesize(text, voice);
    if (blob) {
      await savePhraseClip(voice.createdAt, text, blob);
      setClips((c) => ({ ...c, [text]: blob }));
    }
    return blob;
  };

  // Make any missing clips in the background, one at a time to go easy on rate limits.
  const key = phrases?.map((p) => p.text).join("\n") ?? "";
  useEffect(() => {
    if (demo || !phrases) return;
    let cancelled = false;
    void (async () => {
      await sleep(1200); // let the page settle first
      for (const p of phrases) {
        if (cancelled) return;
        if (clipsRef.current[p.text]) continue;
        mark(p.text, true);
        try {
          await make(p.text);
        } catch {
          mark(p.text, false);
          return; // likely rate-limited; missing ones get made on first tap
        }
        mark(p.text, false);
        await sleep(500);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, demo, voice.createdAt]);

  const tap = async (p: Phrase) => {
    setNote(null);
    const ready = clips[p.text];
    if (ready || demo) return onSay(p.text, ready ?? null);
    mark(p.text, true);
    try {
      onSay(p.text, await make(p.text));
    } catch (err) {
      setNote(err instanceof ApiFailure ? err.message : "Couldn't prepare that phrase. Try again.");
    } finally {
      mark(p.text, false);
    }
  };

  const update = (next: Phrase[]) => {
    setPhrases(next);
    void savePhrases(next);
  };

  const add = () => {
    const text = draft.trim().slice(0, 200);
    if (!text || !phrases || phrases.some((p) => p.text === text)) return setDraft("");
    update([...phrases, { id: `p${Date.now()}`, text }]);
    setDraft("");
  };

  if (!phrases) return null;
  const ordered = [...phrases.filter((p) => p.urgent), ...phrases.filter((p) => !p.urgent)];
  const readyCount = phrases.filter((p) => clips[p.text]).length;

  return (
    <section className="phrases" aria-label="Quick phrases" data-editing={editing}>
      <div className="history__head">
        <h2 className="section-title">Quick phrases</h2>
        <button type="button" className="btn btn--soft btn--small" onClick={() => setEditing((e) => !e)} aria-pressed={editing}>
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      <ul className="phrase-list">
        {ordered.map((p) => (
          <li key={p.id} className="phrase-item">
            <button
              type="button"
              className={`phrase${p.urgent ? " phrase--urgent" : ""}`}
              data-playing={playingText === p.text}
              onClick={() => tap(p)}
              disabled={editing}
            >
              {preparing.has(p.text) && <span className="spinner" aria-hidden="true" />}
              {p.text}
            </button>
            {editing && (
              <button type="button" className="chip__x chip__x--float" aria-label={`Remove ${p.text}`} onClick={() => update(phrases.filter((x) => x.id !== p.id))}>
                ×
              </button>
            )}
          </li>
        ))}
      </ul>

      {editing && (
        <div className="phrases__edit">
          <form
            className="inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <label htmlFor="new-phrase" className="visually-hidden">
              Add a phrase
            </label>
            <input id="new-phrase" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a phrase you say often" autoComplete="off" maxLength={200} />
            <button type="submit" className="btn btn--soft btn--small" disabled={!draft.trim()}>
              Add
            </button>
          </form>
          <button type="button" className="link-btn" onClick={() => update(DEFAULT_PHRASES)}>
            Reset to the defaults
          </button>
        </div>
      )}

      {note ? (
        <p className="subtle" role="alert">
          {note}
        </p>
      ) : (
        !demo && (
          <p className="subtle">
            {readyCount === phrases.length
              ? "All ready in your voice. Stored on this device, so they play the moment you tap."
              : `Preparing in your voice… ${readyCount} of ${phrases.length} ready.`}
          </p>
        )
      )}
    </section>
  );
});
