// Everything audio in the browser: recording, decoding, cleaning up, encoding
// WAV, and playback with an analyser for the waveform. No dependencies — the
// Web Audio API does all of it.

let ctx: AudioContext | null = null;

export function audioContext(): AudioContext {
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new Ctor();
  }
  return ctx;
}

/** Browsers start audio suspended until a user gesture; call from a click. */
export async function unlockAudio(): Promise<void> {
  const c = audioContext();
  if (c.state === "suspended") await c.resume();
}

// ---- Recording -------------------------------------------------------------

export interface Recording {
  analyser: AnalyserNode;
  startedAt: number;
  stop(): Promise<Blob>;
  cancel(): void;
}

export class MicError extends Error {}

export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicError("This browser can't record audio. Try Chrome, Edge or Safari.");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      throw new MicError("Microphone access is blocked. Allow it in your browser's address bar, then try again.");
    }
    if (name === "NotFoundError") throw new MicError("No microphone was found. Plug one in and try again.");
    throw new MicError("Couldn't start the microphone.");
  }

  await unlockAudio();
  const c = audioContext();
  const source = c.createMediaStreamSource(stream);
  const analyser = c.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.75;
  source.connect(analyser);

  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  const mimeType = types.find((t) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.start(250);

  const release = () => {
    stream.getTracks().forEach((t) => t.stop());
    source.disconnect();
  };

  return {
    analyser,
    startedAt: performance.now(),
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        const finish = () => {
          release();
          resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" }));
        };
        if (recorder.state === "inactive") return finish();
        recorder.onstop = finish;
        recorder.onerror = () => {
          release();
          reject(new MicError("The recording failed. Try again."));
        };
        recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* already stopped */
      }
      release();
    },
  };
}

// ---- Processing --------------------------------------------------------------

/** Decode any audio/video file to mono samples at `sampleRate`. */
export async function decodeMono(blob: Blob, sampleRate: number): Promise<Float32Array> {
  const bytes = await blob.arrayBuffer();
  let decoded: AudioBuffer;
  try {
    decoded = await audioContext().decodeAudioData(bytes);
  } catch {
    throw new MicError("Couldn't read that audio. Try an MP3, M4A, WAV or MP4 file.");
  }
  const length = Math.max(1, Math.ceil(decoded.duration * sampleRate));
  const offline = new OfflineAudioContext(1, length, sampleRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0).slice();
}

function rmsWindows(s: Float32Array, rate: number, windowSec: number): number[] {
  const size = Math.max(1, Math.floor(rate * windowSec));
  const out: number[] = [];
  for (let i = 0; i < s.length; i += size) {
    let sum = 0;
    const end = Math.min(s.length, i + size);
    for (let j = i; j < end; j++) sum += s[j] * s[j];
    out.push(Math.sqrt(sum / (end - i)));
  }
  return out;
}

/** Cut leading and trailing silence. Threshold adapts to the recording's noise floor. */
export function trimSilence(s: Float32Array, rate: number): Float32Array {
  const win = 0.02;
  const rms = rmsWindows(s, rate, win);
  if (!rms.length) return s;
  const sorted = [...rms].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const peak = sorted[sorted.length - 1] ?? 0;
  const threshold = Math.max(0.008, floor + (peak - floor) * 0.08);
  const first = rms.findIndex((v) => v > threshold);
  if (first === -1) return new Float32Array(0);
  let last = rms.length - 1;
  while (last > first && rms[last] <= threshold) last--;
  const size = Math.floor(rate * win);
  const pad = Math.floor(rate * 0.15);
  return s.slice(Math.max(0, first * size - pad), Math.min(s.length, (last + 1) * size + pad));
}

/** The `seconds`-long stretch with the most speech energy. */
export function loudestWindow(s: Float32Array, rate: number, seconds: number): Float32Array {
  const want = Math.floor(rate * seconds);
  if (s.length <= want) return s;
  const step = 0.1;
  const rms = rmsWindows(s, rate, step);
  const span = Math.floor(seconds / step);
  let best = 0;
  let bestSum = -1;
  let sum = 0;
  for (let i = 0; i < rms.length; i++) {
    sum += rms[i];
    if (i >= span) sum -= rms[i - span];
    if (i >= span - 1 && sum > bestSum) {
      bestSum = sum;
      best = i - span + 1;
    }
  }
  const start = Math.min(s.length - want, Math.floor(best * step * rate));
  return s.slice(start, start + want);
}

export function normalizePeak(s: Float32Array, target = 0.89): Float32Array {
  let peak = 0;
  for (let i = 0; i < s.length; i++) peak = Math.max(peak, Math.abs(s[i]));
  if (peak < 1e-4) return s;
  const gain = Math.min(8, target / peak);
  const out = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s[i] * gain;
  return out;
}

export function encodeWav(samples: Float32Array, rate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const str = (o: number, t: string) => {
    for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/** A recorded utterance, cleaned up for the recognizer (16 kHz mono WAV). */
export async function prepareSpeech(blob: Blob): Promise<Blob> {
  const rate = 16000;
  const trimmed = trimSilence(await decodeMono(blob, rate), rate);
  if (trimmed.length < rate * 0.3) throw new MicError("We didn't catch any speech. Try again, a little closer to the mic.");
  return encodeWav(normalizePeak(trimmed), rate);
}

export interface VoiceSample {
  wav: Blob;
  seconds: number;
  /** Downsampled peaks for drawing a thumbnail waveform. */
  peaks: number[];
  /** True if speech was cut to fit, so a known script no longer matches the audio. */
  cut: boolean;
}

/**
 * Longest reference we keep. The cloning model accepts 15 s; the server adds
 * 0.6 s of trailing silence, so stop a little short of that.
 */
export const MAX_SAMPLE_SECONDS = 14.4;

/**
 * A voice-cloning reference: the clearest ~14 s of speech, 24 kHz mono WAV.
 * The clone model accepts 5–15 s (per GET /models); longer samples clone better.
 */
export async function prepareVoiceSample(blob: Blob): Promise<VoiceSample> {
  const rate = 24000;
  let s = trimSilence(await decodeMono(blob, rate), rate);
  if (s.length < rate * 5.5) throw new MicError("That's a bit short. We need about 6 seconds of speech or more. Try reading the whole passage.");
  const cut = s.length > rate * MAX_SAMPLE_SECONDS;
  if (cut) s = loudestWindow(s, rate, MAX_SAMPLE_SECONDS);
  s = normalizePeak(s);
  return { wav: encodeWav(s, rate), seconds: s.length / rate, peaks: peaksOf(s, 72), cut };
}

export function peaksOf(s: Float32Array, bars: number): number[] {
  const size = Math.max(1, Math.floor(s.length / bars));
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    let m = 0;
    for (let i = b * size; i < Math.min(s.length, (b + 1) * size); i++) m = Math.max(m, Math.abs(s[i]));
    out.push(m);
  }
  const max = Math.max(...out, 1e-6);
  return out.map((p) => p / max);
}

// ---- Playback ----------------------------------------------------------------

export interface Playback {
  /** Null when the browser's own speech engine is talking (demo mode). */
  analyser: AnalyserNode | null;
  done: Promise<void>;
  stop(): void;
}

export function playBlob(blob: Blob): Playback {
  const url = URL.createObjectURL(blob);
  const el = new Audio(url);
  const c = audioContext();
  const src = c.createMediaElementSource(el);
  const analyser = c.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.6;
  src.connect(analyser);
  analyser.connect(c.destination);

  let settle: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    settle = () => {
      src.disconnect();
      analyser.disconnect();
      URL.revokeObjectURL(url);
      resolve();
    };
  });
  el.onended = () => settle();
  el.onerror = () => settle();
  void unlockAudio().then(() => el.play().catch(() => settle()));
  return {
    analyser,
    done,
    stop: () => {
      el.pause();
      settle();
    },
  };
}

/** Demo-mode stand-in when no deAPI key is set: the browser's built-in voice. */
export function speakWithBrowser(text: string): Playback {
  const synth = window.speechSynthesis;
  let settle: () => void = () => {};
  const done = new Promise<void>((resolve) => (settle = resolve));
  if (!synth) {
    settle();
    return { analyser: null, done, stop: () => {} };
  }
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.98;
  // Some browsers never fire onend (no voices installed, headless). Don't hang.
  const words = text.split(/\s+/).length;
  const guard = window.setTimeout(() => settle(), Math.max(2500, words * 450) + 2500);
  const finish = () => {
    window.clearTimeout(guard);
    settle();
  };
  u.onend = finish;
  u.onerror = finish;
  synth.cancel();
  synth.speak(u);
  return {
    analyser: null,
    done,
    stop: () => {
      synth.cancel();
      finish();
    },
  };
}

/** Length of an audio clip in seconds. */
export async function blobDuration(blob: Blob): Promise<number> {
  const decoded = await audioContext().decodeAudioData(await blob.arrayBuffer());
  return decoded.duration;
}
