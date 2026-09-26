"use client";

import { useEffect, useMemo, useState } from "react";
import { autoGranularity, buckets, exampleEntries, pct, summarize, summaryText, toCsv, type ClarityEntry, type Granularity } from "@/lib/clarity";
import { loadClarity } from "@/lib/client/store";
import { ClarityChart } from "./ClarityChart";
import { AlertIcon, CheckIcon, LockIcon } from "./icons";

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ClarityLog() {
  const [entries, setEntries] = useState<ClarityEntry[] | null>(null);
  const [example, setExample] = useState(false);
  const [choice, setChoice] = useState<Granularity | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [tableOpen, setTableOpen] = useState(false);

  useEffect(() => void loadClarity().then(setEntries), []);

  // Printing should include the table even if it's collapsed on screen.
  useEffect(() => {
    const open = () => setTableOpen(true);
    window.addEventListener("beforeprint", open);
    return () => window.removeEventListener("beforeprint", open);
  }, []);

  const data = useMemo(() => (example ? exampleEntries() : (entries ?? [])), [example, entries]);
  const g = choice ?? autoGranularity(data);
  const rows = useMemo(() => buckets(data, g), [data, g]);
  const sum = useMemo(() => summarize(data), [data]);
  const withData = rows.filter((r) => r.count > 0).reverse();

  if (entries === null) return <section className="stage" aria-busy="true" />;

  const empty = !example && entries.length === 0;
  const stamp = new Date().toISOString().slice(0, 10);

  const copy = async () => {
    const text = summaryText(data, g);
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
    setTimeout(() => setCopied(null), 2500);
  };

  return (
    <div className="log">
      <header className="log__head">
        <h1 className="log__title">Clarity log</h1>
        <p className="log__sub">
          How clearly the speech recognizer understood you, day by day. A record you can share with your speech therapist.
        </p>
        <p className="log__printed">Printed {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</p>
      </header>

      {example && (
        <div className="banner">
          <AlertIcon size={20} />
          <span>
            <b>Example data, not yours.</b> This is what the log looks like after a couple of months of use.
          </span>
          <button type="button" className="btn btn--soft btn--small banner__action" onClick={() => setExample(false)}>
            Hide example
          </button>
        </div>
      )}

      {empty ? (
        <section className="log-card log-empty">
          <h2 className="section-title">Nothing logged yet</h2>
          <p className="subtle">
            Each sentence you say out loud and confirm adds one entry: the date, how clearly it was recognized, and whether the first guess was
            right. Typed sentences and quick phrases aren&rsquo;t logged.
          </p>
          <button type="button" className="btn btn--soft btn--small" onClick={() => setExample(true)}>
            Show an example
          </button>
        </section>
      ) : (
        <>
          <section className="stat-row" aria-label="Last 7 days">
            <div className="stat">
              <span className="stat__label">Clarity, last 7 days</span>
              <span className="stat__value">{pct(sum.last7.clarity)}</span>
              <span className="stat__sub">
                {sum.deltaPts === null
                  ? "No earlier week to compare"
                  : `${sum.deltaPts > 0 ? "+" : sum.deltaPts < 0 ? "−" : "±"}${Math.abs(sum.deltaPts)} pts vs the 7 days before`}
              </span>
            </div>
            <div className="stat">
              <span className="stat__label">Sentences, last 7 days</span>
              <span className="stat__value">{sum.last7.count.toLocaleString()}</span>
              <span className="stat__sub">{sum.total.toLocaleString()} logged in all</span>
            </div>
            <div className="stat">
              <span className="stat__label">First guess right</span>
              <span className="stat__value">{pct(sum.last7.firstRate)}</span>
              <span className="stat__sub">Last 7 days</span>
            </div>
          </section>

          <section className="log-card">
            <div className="log-card__head">
              <h2 className="section-title">Clarity by {g}</h2>
              <div className="seg" role="group" aria-label="Group by">
                {(["day", "week"] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={g === v} onClick={() => setChoice(v)}>
                    {v === "day" ? "Days" : "Weeks"}
                  </button>
                ))}
              </div>
            </div>
            <ClarityChart data={rows} unit={g} />
            <p className="log-card__note">
              {g === "day" ? "Last 14 days." : "Last 12 weeks, starting Mondays."} Clarity is the speech recognizer&rsquo;s average confidence in the
              words it heard. Periods with no sentences are skipped.
            </p>

            <details className="log-table" open={tableOpen} onToggle={(e) => setTableOpen((e.target as HTMLDetailsElement).open)}>
              <summary>Show as a table</summary>
              <div className="log-table__scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{g === "day" ? "Day" : "Week"}</th>
                      <th scope="col">Sentences</th>
                      <th scope="col">Clarity</th>
                      <th scope="col">First guess right</th>
                    </tr>
                  </thead>
                  <tbody>
                    {withData.map((r) => (
                      <tr key={r.start}>
                        <th scope="row">{r.longLabel}</th>
                        <td>{r.count}</td>
                        <td>{pct(r.clarity)}</td>
                        <td>{pct(r.firstRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>

          <section className="log-card log-share">
            <h2 className="section-title">Share with your speech therapist</h2>
            {example ? (
              <p className="subtle">Hide the example to share your own log.</p>
            ) : (
              <>
                <div className="log-share__actions">
                  <button type="button" className="btn btn--primary btn--medium" onClick={() => window.print()}>
                    Print or save as PDF
                  </button>
                  <button type="button" className="btn btn--soft btn--medium" onClick={() => download(`unmute-clarity-log-${stamp}.csv`, toCsv(data), "text/csv")}>
                    Download spreadsheet (CSV)
                  </button>
                  <button type="button" className="btn btn--soft btn--medium" onClick={copy}>
                    {copied === "ok" ? (
                      <>
                        <CheckIcon size={18} /> Copied
                      </>
                    ) : (
                      "Copy a summary for email"
                    )}
                  </button>
                </div>
                {copied === "failed" && (
                  <p className="subtle" role="alert">
                    Your browser blocked copying. Use Print or the spreadsheet instead.
                  </p>
                )}
                <p className="log-share__private">
                  <LockIcon size={14} /> Made on this device. Nothing is uploaded.
                </p>
              </>
            )}
          </section>
        </>
      )}

      <section className="banner banner--calm log-disclaimer">
        <AlertIcon size={20} />
        <span>
          <b>What this is, and isn&rsquo;t.</b> This is a log of how sure the speech recognizer was about the words it heard. It is not a medical
          measurement or a diagnosis. It also changes with your microphone, background noise, and how long you speak, so treat it as one piece
          of context for a conversation with your speech therapist.
        </span>
      </section>
    </div>
  );
}
