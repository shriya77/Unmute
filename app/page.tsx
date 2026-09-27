"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Enroll } from "@/components/Enroll";
import { Studio, type Lamp } from "@/components/Studio";
import { resetTour } from "@/components/Tour";
import { LockIcon } from "@/components/icons";
import { fetchStatus, sampleScript } from "@/lib/client/api";
import { clearClarity, clearCorrections, clearLearned, forgetFace, forgetVoice, loadCorrections, loadLearned, loadVoice, needsScriptRepair, saveVoice, type VoiceProfile } from "@/lib/client/store";
import type { Learned } from "@/lib/recall";
import type { Correction, ServiceStatus } from "@/lib/types";

/**
 * One-time fix for a voice saved with a cut sample but the whole passage as its
 * script (see needsScriptRepair): replace the script with what's actually in the
 * audio. Done before the main screen appears, so no clip is made with the old one.
 */
async function repairScript(v: VoiceProfile): Promise<VoiceProfile> {
  const status = await fetchStatus().catch(() => null);
  if (!status || status.mock.deapi) return v; // demo speaks with the browser voice; retry next load
  // No script at all is safe (just a little less like them), so don't hold the app up long.
  const refText = await Promise.race([sampleScript(v.wav), new Promise<string>((r) => setTimeout(() => r(""), 10_000))]);
  const fixed = { ...v, refText, scriptChecked: true };
  await saveVoice(fixed);
  return fixed;
}

export default function Home() {
  // undefined = still loading from IndexedDB; null = no voice yet.
  const [voice, setVoice] = useState<VoiceProfile | null | undefined>(undefined);
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [learned, setLearned] = useState<Learned[]>([]);
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [lamp, setLamp] = useState<Lamp>("off");
  const [changingVoice, setChangingVoice] = useState(false);

  useEffect(() => {
    void loadVoice().then(async (v) => setVoice(v && needsScriptRepair(v) ? await repairScript(v) : (v ?? null)));
    void loadCorrections().then(setCorrections);
    void loadLearned().then(setLearned);
    void fetchStatus().then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    document.body.dataset.lamp = lamp;
  }, [lamp]);

  const onLamp = useCallback((l: Lamp) => setLamp(l), []);

  const demo = !!status && (status.mock.deapi || status.mock.gemini);
  const enrolling = voice === null || changingVoice;

  return (
    <main className="shell">
      <div className="ambient" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>

      <Header
        lamp={lamp}
        voice={enrolling ? null : (voice ?? null)}
        learned={learned.length}
        corrections={corrections.length}
        onNewVoice={() => setChangingVoice(true)}
        onClearLearned={() => {
          void clearCorrections();
          void clearLearned();
          setCorrections([]);
          setLearned([]);
        }}
        onForgetAll={() => {
          void forgetVoice();
          void clearCorrections();
          void clearLearned();
          setLearned([]);
          void clearClarity();
          void forgetFace();
          resetTour();
          setCorrections([]);
          setVoice(null);
        }}
      />

      {voice === undefined ? (
        <section className="stage" aria-busy="true" />
      ) : enrolling ? (
        <Enroll
          demo={!!status?.mock.deapi}
          onCancel={voice ? () => setChangingVoice(false) : undefined}
          onDone={(v) => {
            void saveVoice(v);
            setVoice(v);
            setChangingVoice(false);
          }}
        />
      ) : (
        <Studio
          voice={voice}
          corrections={corrections}
          onCorrections={setCorrections}
          learned={learned}
          onLearned={setLearned}
          onLamp={onLamp}
          demoVoice={!!status?.mock.deapi}
        />
      )}

      <footer className="foot">
        {/* Onboarding has its own, fuller privacy note. */}
        {!enrolling && (
          <span className="foot__private">
            <LockIcon size={14} /> Your voice and corrections stay in this browser.
          </span>
        )}
        {!enrolling && (
          <Link href="/log" className="foot__link">
            Clarity log
          </Link>
        )}
        {status?.localWhisper && (
          <span className="demo-pill" title="UNMUTE_LOCAL_WHISPER is set: transcription runs on Whisper on this computer. Unset it before the demo.">
            Dev · local Whisper
          </span>
        )}
        {demo && (
          <span className="demo-pill" title="Add API keys in .env.local to use real transcription and your cloned voice.">
            Demo mode · {status?.mock.deapi && status?.mock.gemini ? "no API keys" : status?.mock.deapi ? "no deAPI key" : "no Gemini key"}
          </span>
        )}
      </footer>
    </main>
  );
}
