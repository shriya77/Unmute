"use client";

import { useEffect, useRef } from "react";
import { LiveBars } from "./LiveBars";
import { MicButton } from "./MicButton";
import { EarIcon, KeyboardIcon } from "./icons";

export interface ThreadTurn {
  id: number;
  who: "me" | "them";
  text: string;
}

export interface Replies {
  forId: number;
  items: string[];
  /** Still waiting on the language model's suggestions. */
  loading: boolean;
}

/** The conversation so far, newest at the bottom. */
function Thread({ turns }: { turns: ThreadTurn[] }) {
  const end = useRef<HTMLLIElement>(null);
  // Braces matter: newer browsers return a Promise from scrollIntoView, and an
  // effect must return nothing (or a cleanup function).
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [turns.length]);
  return (
    <ol className="thread" aria-label="Conversation">
      {turns.map((t, i) => (
        <li key={t.id} className="bubble" data-who={t.who} ref={i === turns.length - 1 ? end : undefined}>
          <span className="bubble__who">{t.who === "them" ? "They said" : "You said"}</span>
          <span className="bubble__text">{t.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** Idle screen in conversation mode: the thread, tap-to-say replies, and the two ways to take a turn. */
export function ConversationIdle({
  turns,
  replies,
  note,
  autoListen,
  onAutoListen,
  onListen,
  onTalk,
  onType,
  onReply,
  onClear,
}: {
  turns: ThreadTurn[];
  replies: Replies | null;
  note: string | null;
  autoListen: boolean;
  onAutoListen: (v: boolean) => void;
  onListen: () => void;
  onTalk: () => void;
  onType: () => void;
  onReply: (text: string) => void;
  onClear: () => void;
}) {
  const last = turns[turns.length - 1];
  const showReplies = replies && last?.who === "them" && replies.forId === last.id;
  return (
    <div className="convo">
      {turns.length === 0 ? (
        <div className="convo__intro">
          <h1 className="greet__title">
            Talk <em>together</em>
          </h1>
          <p className="subtle">
            When they speak, tap <b>Listen</b>. Their words appear here, Unmute suggests replies you can say with one tap, and uses what
            they asked to understand your answer.
          </p>
        </div>
      ) : (
        <Thread turns={turns.slice(-8)} />
      )}

      {showReplies && (
        <div className="replies" aria-live="polite">
          <p className="eyebrow">Tap to say</p>
          <div className="replies__list">
            {replies.items.map((r, i) => (
              <button key={r} type="button" className="reply" onClick={() => onReply(r)}>
                <kbd>{i + 1}</kbd>
                <span>{r}</span>
              </button>
            ))}
          </div>
          {replies.loading && (
            <p className="subtle replies__more">
              <span className="spinner" /> Thinking of better replies&hellip;
            </p>
          )}
        </div>
      )}

      {note && (
        <p className="subtle convo__note" role="status">
          {note}
        </p>
      )}

      <div className="convo__actions">
        <button type="button" className="listen-btn" onClick={onListen}>
          <span className="listen-btn__icon">
            <EarIcon size={30} />
          </span>
          <span className="listen-btn__label">Listen to them</span>
          <kbd aria-hidden="true">L</kbd>
        </button>
        <div className="convo__mic">
          <MicButton state="idle" analyser={null} onPress={onTalk} label="My turn: start talking" />
          <span className="convo__mic-label">
            My turn <kbd aria-hidden="true">Space</kbd>
          </span>
        </div>
      </div>

      <div className="convo__foot">
        <label className="switch">
          <input type="checkbox" checked={autoListen} onChange={(e) => onAutoListen(e.target.checked)} />
          <span>Listen for their reply after I speak</span>
        </label>
        <button type="button" className="btn btn--soft btn--small" onClick={onType}>
          <KeyboardIcon size={18} /> Type instead
        </button>
        {turns.length > 0 && (
          <button type="button" className="link-btn" onClick={onClear}>
            New conversation
          </button>
        )}
      </div>
    </div>
  );
}

/** While the other person is talking. */
export function Hearing({
  live,
  final,
  interim,
  analyser,
  onDone,
  onCancel,
}: {
  live: boolean;
  final: string;
  interim: string;
  analyser: AnalyserNode | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const empty = !final && !interim;
  return (
    <div className="stage__body hearing">
      <p className="eyebrow">
        <span className="hearing__dot" aria-hidden="true" /> Listening to them
      </p>
      {live ? (
        <p className="caption" aria-live="polite">
          {empty ? <span className="caption__wait">Waiting for them to speak&hellip;</span> : final}
          {interim && <span className="caption__interim"> {interim}</span>}
        </p>
      ) : (
        <>
          <LiveBars analyser={analyser} active />
          <p className="subtle">Their words will appear when they finish. Tap Done when they stop talking.</p>
        </>
      )}
      <div className="actions">
        <button type="button" className="btn btn--primary" onClick={onDone} autoFocus>
          Done
        </button>
        <button type="button" className="btn btn--ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="subtle hearing__foot">
        {live ? "Stops by itself when they pause. Captions come from your browser’s speech service." : "Transcribed by deAPI when they finish."}
      </p>
    </div>
  );
}
