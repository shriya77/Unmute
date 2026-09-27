"use client";

import { useEffect, useRef, useState } from "react";
import { blobDuration } from "@/lib/client/audio";
import { ApiFailure, checkPhoto, startVideo, videoProgress } from "@/lib/client/api";
import { PhotoError, prepareFace, type FacePhoto } from "@/lib/client/image";
import { forgetFace, loadFace, saveFace, type FaceProfile } from "@/lib/client/store";
import { AlertIcon, CloseIcon, DownloadIcon, LockIcon, RedoIcon, ShareIcon, UploadIcon, VideoIcon } from "./icons";

const MAX_SECONDS = 10; // the video model's audio limit
const POLL_MS = 4000;
const GIVE_UP_MS = 8 * 60_000;

type Step =
  | { k: "loading" }
  | { k: "photo"; picked: FacePhoto | null; consent: boolean; error?: string; checking?: boolean }
  | { k: "ready" }
  | { k: "making"; startedAt: number; progress: number | null }
  | { k: "done"; file: string }
  | { k: "error"; message: string };

interface Props {
  text: string;
  /** The sentence in the person's cloned voice (null in demo mode). */
  audio: Blob | null;
  onClose: () => void;
}

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Turn a spoken sentence into a short video of the person's face saying it. */
export function VideoMessage({ text, audio, onClose }: Props) {
  const [step, setStep] = useState<Step>({ k: "loading" });
  const [face, setFace] = useState<FaceProfile | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [faceUrl, setFaceUrl] = useState<string | null>(null);
  const [pickedUrl, setPickedUrl] = useState<string | null>(null);
  const [videoBlob, setVideoBlob] = useState<Blob | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    void loadFace().then((f) => {
      if (!alive.current) return;
      setFace(f ?? null);
      setStep(f ? { k: "ready" } : { k: "photo", picked: null, consent: false });
    });
    if (audio) void blobDuration(audio).then((d) => alive.current && setSeconds(d)).catch(() => setSeconds(null));
    return () => {
      alive.current = false;
    };
  }, [audio]);

  // Object URLs for previews, cleaned up when they change.
  useEffect(() => {
    if (!face) return setFaceUrl(null);
    const u = URL.createObjectURL(face.image);
    setFaceUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [face]);
  const picked = step.k === "photo" ? step.picked : null;
  useEffect(() => {
    if (!picked) return setPickedUrl(null);
    const u = URL.createObjectURL(picked.image);
    setPickedUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [picked]);

  // Tick the elapsed-time clock while a video is being made.
  useEffect(() => {
    if (step.k !== "making") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [step.k]);

  const choosePhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      const photo = await prepareFace(file);
      setStep({ k: "photo", picked: photo, consent: false });
    } catch (err) {
      setStep({ k: "photo", picked: null, consent: false, error: err instanceof PhotoError ? err.message : "Couldn't use that photo." });
    }
  };

  const acceptPhoto = async (photo: FacePhoto) => {
    // A quick safety check before it's saved (the server checks again at video time).
    setStep({ k: "photo", picked: photo, consent: true, checking: true });
    try {
      await checkPhoto(photo.image);
    } catch (err) {
      const message = err instanceof ApiFailure ? err.message : "Couldn't check that photo. Try again.";
      if (alive.current) setStep({ k: "photo", picked: err instanceof ApiFailure && err.blocked ? null : photo, consent: false, error: message });
      return;
    }
    if (!alive.current) return;
    const profile: FaceProfile = { ...photo, createdAt: Date.now() };
    await saveFace(profile);
    setFace(profile);
    setStep({ k: "ready" });
  };

  const make = async () => {
    if (!face || !audio || seconds === null) return;
    const startedAt = Date.now();
    setNow(startedAt);
    setStep({ k: "making", startedAt, progress: null });
    try {
      const id = await startVideo({ text, audio, image: face.image, seconds, width: face.width, height: face.height });
      while (alive.current) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        if (!alive.current) return;
        if (Date.now() - startedAt > GIVE_UP_MS) throw new ApiFailure("This is taking much longer than usual. Try again in a few minutes.");
        const p = await videoProgress(id);
        if (p.status === "done" && p.file) return setStep({ k: "done", file: p.file });
        if (p.status === "error") throw new ApiFailure(p.message ?? "The video couldn't be made.");
        setStep((s) => (s.k === "making" ? { ...s, progress: p.progress } : s));
      }
    } catch (err) {
      if (alive.current) setStep({ k: "error", message: err instanceof ApiFailure ? err.message : "Couldn't make the video. Try again." });
    }
  };

  const getBlob = async (file: string) => {
    if (videoBlob) return videoBlob;
    const res = await fetch(file);
    if (!res.ok) throw new Error("download failed");
    const b = await res.blob();
    setVideoBlob(b);
    return b;
  };

  const download = async (file: string) => {
    try {
      const url = URL.createObjectURL(await getBlob(file));
      const a = document.createElement("a");
      a.href = url;
      a.download = "unmute-message.mp4";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setShareNote("Couldn't download the video. Try again.");
    }
  };

  const share = async (file: string) => {
    setShareNote(null);
    try {
      const f = new File([await getBlob(file)], "unmute-message.mp4", { type: "video/mp4" });
      if (navigator.canShare?.({ files: [f] })) {
        await navigator.share({ files: [f], title: "A message from me" });
      } else {
        await download(file);
        setShareNote("Your browser can't share videos directly, so it was downloaded. Send it from your downloads.");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return; // closed the share sheet
      setShareNote("Couldn't share the video. Try Download instead.");
    }
  };

  const tooLong = seconds !== null && seconds > MAX_SECONDS + 0.25;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <section className="video-card" ref={cardRef} aria-label="Video message">
      <div className="video-card__head">
        <h2 className="section-title">
          <VideoIcon size={22} /> Video message
        </h2>
        <button type="button" className="icon-btn icon-btn--quiet" onClick={onClose} aria-label="Close video message">
          <CloseIcon size={18} />
        </button>
      </div>

      <blockquote className="video-card__quote">&ldquo;{text}&rdquo;</blockquote>

      {step.k === "loading" && <div className="video-card__body" aria-busy="true" />}

      {step.k === "photo" && (
        <div className="video-card__body">
          <div className="video-frame video-frame--empty">
            {pickedUrl ? <img src={pickedUrl} alt="Your photo" /> : <VideoIcon size={40} />}
          </div>
          <div className="video-card__side">
            <p className="video-card__lead">
              {pickedUrl ? "Check your photo." : "Add a photo of your face. Unmute makes a short video of you saying this, in your voice, to send to family."}
            </p>
            {!pickedUrl && <p className="subtle">Face the camera, in good light, shoulders up. A recent photo works best.</p>}
            {step.error && (
              <div className="banner" role="alert">
                <AlertIcon size={20} />
                <span>{step.error}</span>
              </div>
            )}
            {pickedUrl && (
              <label className="consent">
                <input type="checkbox" checked={step.consent} onChange={(e) => setStep({ ...step, consent: e.target.checked })} />
                <span>This is a photo of me, I&rsquo;m an adult, and I&rsquo;m choosing to make videos of myself speaking.</span>
              </label>
            )}
            <div className="actions">
              {pickedUrl && step.picked ? (
                <button
                  type="button"
                  className="btn btn--primary btn--medium"
                  disabled={!step.consent || step.checking}
                  onClick={() => acceptPhoto(step.picked as FacePhoto)}
                >
                  {step.checking ? (
                    <>
                      <span className="spinner" /> Checking the photo…
                    </>
                  ) : (
                    "Use this photo"
                  )}
                </button>
              ) : null}
              <label className="btn btn--soft btn--medium file-btn">
                <UploadIcon size={20} /> {pickedUrl ? "Choose another" : "Choose a photo"}
                <input type="file" accept="image/*" capture="user" className="visually-hidden" onChange={(e) => {
                    choosePhoto(e.target.files?.[0]);
                    e.target.value = ""; // so choosing the same file again still works
                  }} />
              </label>
            </div>
            <p className="video-card__private">
              <LockIcon size={14} /> Your photo stays on this device. It&rsquo;s sent only to make a video.
            </p>
          </div>
        </div>
      )}

      {step.k === "ready" && face && (
        <div className="video-card__body">
          <div className="video-frame" style={{ aspectRatio: `${face.width} / ${face.height}` }}>
            {faceUrl && <img src={faceUrl} alt="Your photo" />}
          </div>
          <div className="video-card__side">
            {!audio ? (
              <div className="banner banner--calm">
                <AlertIcon size={20} />
                <span>Video messages need a deAPI key, so they don&rsquo;t work in demo mode.</span>
              </div>
            ) : tooLong ? (
              <div className="banner" role="alert">
                <AlertIcon size={20} />
                <span>
                  Video messages can be up to {MAX_SECONDS} seconds, and this one is {seconds?.toFixed(1)}. Try a shorter sentence.
                </span>
              </div>
            ) : (
              <p className="video-card__lead">
                Make a {seconds ? `${Math.ceil(seconds)}-second ` : ""}video of you saying this, in your voice. It takes a minute or two.
              </p>
            )}
            <div className="actions">
              <button type="button" className="btn btn--primary btn--medium" disabled={!audio || tooLong || seconds === null} onClick={make}>
                <VideoIcon size={20} /> Make the video
              </button>
              <button
                type="button"
                className="btn btn--soft btn--medium"
                onClick={() => {
                  void forgetFace();
                  setFace(null);
                  setStep({ k: "photo", picked: null, consent: false });
                }}
              >
                Change photo
              </button>
            </div>
          </div>
        </div>
      )}

      {step.k === "making" && face && (
        <div className="video-card__body">
          <div className="video-frame video-frame--making" style={{ aspectRatio: `${face.width} / ${face.height}` }}>
            {faceUrl && <img src={faceUrl} alt="" />}
            <span className="video-frame__shimmer" aria-hidden="true" />
          </div>
          <div className="video-card__side">
            <p className="video-card__lead">Making your video…</p>
            <div
              className="progress"
              role="progressbar"
              aria-label="Video progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={step.progress ?? undefined}
              data-indeterminate={step.progress === null}
            >
              <span style={{ width: step.progress === null ? undefined : `${Math.max(4, step.progress)}%` }} />
            </div>
            <p className="subtle">
              {clock(now - step.startedAt)} so far{step.progress !== null ? ` · ${Math.round(step.progress)}%` : ""}. It usually takes a minute or two. You can keep
              talking meanwhile.
            </p>
          </div>
        </div>
      )}

      {step.k === "done" && face && (
        <div className="video-card__body">
          <div className="video-frame" style={{ aspectRatio: `${face.width} / ${face.height}` }}>
            <video src={step.file} controls playsInline autoPlay aria-label={`Video of you saying: ${text}`} />
          </div>
          <div className="video-card__side">
            <p className="video-card__lead">Your video message is ready.</p>
            <div className="actions">
              {canShare && (
                <button type="button" className="btn btn--primary btn--medium" onClick={() => share(step.file)}>
                  <ShareIcon size={20} /> Share
                </button>
              )}
              <button type="button" className={`btn ${canShare ? "btn--soft" : "btn--primary"} btn--medium`} onClick={() => download(step.file)}>
                <DownloadIcon size={20} /> Download
              </button>
              <button type="button" className="btn btn--soft btn--medium" onClick={() => setStep({ k: "ready" })}>
                <RedoIcon size={20} /> Make another
              </button>
            </div>
            {shareNote && (
              <p className="subtle" role="status">
                {shareNote}
              </p>
            )}
            <p className="video-card__private">Made with AI from your photo and your voice.</p>
          </div>
        </div>
      )}

      {step.k === "error" && (
        <div className="video-card__body video-card__body--single">
          <div className="banner" role="alert">
            <AlertIcon size={20} />
            <span>{step.message}</span>
          </div>
          <div className="actions">
            <button type="button" className="btn btn--primary btn--medium" onClick={() => setStep(face ? { k: "ready" } : { k: "photo", picked: null, consent: false })}>
              <RedoIcon size={20} /> Try again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
