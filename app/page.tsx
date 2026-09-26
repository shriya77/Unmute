"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Enroll } from "@/components/Enroll";
import { Studio, type Lamp } from "@/components/Studio";
import { LockIcon } from "@/components/icons";
import { fetchStatus } from "@/lib/client/api";
import { clearClarity, clearCorrections, clearLearned, forgetFace, forgetVoice, loadCorrections, loadLearned, loadVoice, saveVoice, type VoiceProfile } from "@/lib/client/store";
import type { Learned } from "@/lib/recall";
import type { Correction, ServiceStatus } from "@/lib/types";

export default function Home() {
  // undefined = still loading from IndexedDB; null = no voice yet.
  const [voice, setVoice] = useState<VoiceProfile | null | undefined>(undefined);
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [learned, setLearned] = useState<Learned[]>([]);
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [lamp, setLamp] = useState<Lamp>("off");
  const [changingVoice, setChangingVoice] = useState(false);

  useEffect(() => {
    void loadVoice().then((v) => setVoice(v ?? null));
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
        {demo && (
          <span className="demo-pill" title="Add API keys in .env.local to use real transcription and your cloned voice.">
            Demo mode · {status?.mock.deapi && status?.mock.gemini ? "no API keys" : status?.mock.deapi ? "no deAPI key" : "no Gemini key"}
          </span>
        )}
      </footer>
    </main>
  );
}
