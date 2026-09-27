// Live captions of the other person in conversation mode, using the browser's
// own speech recognition (Chrome, Edge and Safari). The other person usually
// has typical speech, which ordinary recognizers handle well, and this streams
// word by word at no cost. Browsers without it fall back to recording the
// turn and transcribing it with deAPI (see Studio).

/* Minimal typing for the Web Speech API, which TypeScript's DOM lib omits. */
interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: { length: number; [i: number]: RecognitionResult };
}
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const captionsSupported = () => ctor() !== null;

export type CaptionFailure = "unsupported" | "denied" | "network" | "other";

export interface CaptionHandlers {
  /** Everything settled so far, and the words still being worked out. */
  onUpdate: (final: string, interim: string) => void;
  /** They finished (a pause, or `finish()`); `text` is everything they said. */
  onDone: (text: string) => void;
  onError: (kind: CaptionFailure, message: string) => void;
}

export interface Captions {
  /** Finish now and deliver what was heard. */
  finish(): void;
  /** Stop without delivering anything. */
  cancel(): void;
}

const join = (parts: string[]) => parts.join(" ").replace(/\s+/g, " ").trim();

/**
 * Start captioning. Finishes by itself after `pauseMs` of quiet once they've
 * said something. The browser ends recognition sessions on its own every so
 * often; those are restarted transparently.
 */
export function startCaptions(h: CaptionHandlers, opts: { pauseMs?: number; maxMs?: number } = {}): Captions {
  const { pauseMs = 2200, maxMs = 90_000 } = opts;
  const Ctor = ctor();
  if (!Ctor) {
    queueMicrotask(() => h.onError("unsupported", "Live captions aren't available in this browser."));
    return { finish() {}, cancel() {} };
  }

  let done = false;
  let finals: string[] = []; // settled text from earlier browser sessions
  let session: string[] = []; // settled text in the current session
  let interim = "";
  let pause: number | undefined;
  let restarts = 0;
  const hardStop = window.setTimeout(() => finish(), maxMs);

  const heard = () => join([...finals, ...session]);

  function finish() {
    if (done) return;
    done = true;
    window.clearTimeout(pause);
    window.clearTimeout(hardStop);
    const text = join([heard(), interim]);
    try {
      rec.abort();
    } catch {
      /* already stopped */
    }
    h.onDone(text);
  }

  function cancel() {
    if (done) return;
    done = true;
    window.clearTimeout(pause);
    window.clearTimeout(hardStop);
    try {
      rec.abort();
    } catch {
      /* already stopped */
    }
  }

  let rec = make();

  function make(): Recognition {
    const r = new Ctor!();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || "en-US";
    r.onresult = (e) => {
      if (done) return;
      const settled: string[] = [];
      let live = "";
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) settled.push(res[0].transcript);
        else live += ` ${res[0].transcript}`;
      }
      session = settled;
      interim = live.trim();
      h.onUpdate(heard(), interim);
      // A pause after they've said something means their turn is over.
      window.clearTimeout(pause);
      if (heard() || interim) pause = window.setTimeout(finish, pauseMs);
    };
    r.onerror = (e) => {
      if (done) return;
      if (e.error === "no-speech" || e.error === "aborted") return; // onend restarts
      done = true;
      window.clearTimeout(pause);
      window.clearTimeout(hardStop);
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        h.onError("denied", "Unmute needs the microphone to caption them. Allow it in your browser's site settings.");
      } else if (e.error === "network") {
        h.onError("network", "Your browser's captioning service couldn't be reached.");
      } else {
        h.onError("other", `Captions stopped (${e.error}).`);
      }
    };
    r.onend = () => {
      if (done) return;
      // The browser ended the session (silence or its own time limit): keep going.
      finals = [...finals, ...session];
      session = [];
      if (++restarts > 30) return finish();
      try {
        rec = make();
        rec.start();
      } catch {
        finish();
      }
    };
    return r;
  }

  try {
    rec.start();
  } catch {
    queueMicrotask(() => h.onError("other", "Couldn't start live captions."));
    done = true;
  }
  return { finish, cancel };
}
