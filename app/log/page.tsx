"use client";

import Link from "next/link";
import { ClarityLog } from "@/components/ClarityLog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ArrowLeftIcon } from "@/components/icons";

export default function LogPage() {
  return (
    <main className="shell">
      <div className="ambient" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <header className="top">
        <Link href="/" className="brand brand--link" aria-label="Unmute home">
          <p className="wordmark">
            <img className="wordmark__mark" src="/unmute-mark.png" width={44} height={44} alt="" />
            unmute
          </p>
        </Link>
        <div className="top__right">
          <ThemeToggle />
          <Link href="/" className="btn btn--soft btn--small">
            <ArrowLeftIcon size={18} /> Back
          </Link>
        </div>
      </header>
      <ClarityLog />
    </main>
  );
}
