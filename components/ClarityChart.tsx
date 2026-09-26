"use client";

import { useEffect, useRef, useState } from "react";
import { pct, type Bucket } from "@/lib/clarity";

const H = 240;
const M = { top: 20, right: 52, bottom: 34, left: 46 };
const TICKS = [0, 0.25, 0.5, 0.75, 1];

/**
 * One series over time: recognizer clarity per day or week, on a fixed 0–100%
 * scale so small wobbles aren't exaggerated. Hover or use arrow keys for detail.
 */
export function ClarityChart({ data, unit }: { data: Bucket[]; unit: "day" | "week" }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pw = w - M.left - M.right;
  const ph = H - M.top - M.bottom;
  const x = (i: number) => M.left + (data.length === 1 ? pw / 2 : (i * pw) / (data.length - 1));
  const y = (v: number) => M.top + ph - v * ph;

  const pts = data.map((b, i) => ({ i, b })).filter((p) => p.b.clarity !== null) as { i: number; b: Bucket & { clarity: number } }[];
  const line = pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.b.clarity).toFixed(1)}`).join("");
  const area = pts.length > 1 ? `${line}L${x(pts[pts.length - 1].i).toFixed(1)},${y(0)}L${x(pts[0].i).toFixed(1)},${y(0)}Z` : "";
  const last = pts[pts.length - 1];

  // Label as many x ticks as fit, always including the most recent.
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(pw / 66))));
  const xLabels = data.map((_, i) => i).filter((i) => (data.length - 1 - i) % every === 0);

  const nearest = (clientX: number) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box || !pts.length) return null;
    const px = clientX - box.left;
    return pts.reduce((best, p) => (Math.abs(x(p.i) - px) < Math.abs(x(best.i) - px) ? p : best)).i;
  };

  const step = (dir: 1 | -1) => {
    if (!pts.length) return;
    const k = pts.findIndex((p) => p.i === active);
    const next = k === -1 ? pts.length - 1 : Math.min(pts.length - 1, Math.max(0, k + dir));
    setActive(pts[next].i);
  };

  const a = active !== null ? data[active] : null;
  const tipLeft = active !== null ? Math.min(Math.max(x(active), 90), w - 90) : 0;

  return (
    <div className="chart" ref={wrap}>
      <svg
        width={w}
        height={H}
        role="img"
        tabIndex={0}
        aria-label={`Clarity by ${unit}. ${pts.length} ${unit}s with entries. Most recent: ${last ? `${last.b.longLabel}, ${pct(last.b.clarity)}` : "none"}. Use the left and right arrow keys to hear each ${unit}.`}
        onPointerMove={(e) => setActive(nearest(e.clientX))}
        onPointerLeave={() => setActive(null)}
        onFocus={() => last && setActive(last.i)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") (e.preventDefault(), step(-1));
          if (e.key === "ArrowRight") (e.preventDefault(), step(1));
          if (e.key === "Escape") setActive(null);
        }}
      >
        {TICKS.map((t) => (
          <g key={t}>
            <line className="chart__grid" x1={M.left} x2={w - M.right} y1={y(t)} y2={y(t)} />
            <text className="chart__tick" x={M.left - 10} y={y(t)} dy="0.32em" textAnchor="end">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        {xLabels.map((i) => (
          <text key={i} className="chart__tick" x={x(i)} y={H - 10} textAnchor="middle">
            {data[i].label}
          </text>
        ))}

        {area && <path className="chart__area" d={area} />}
        {pts.length > 1 && <path className="chart__line" d={line} />}

        {active !== null && <line className="chart__cross" x1={x(active)} x2={x(active)} y1={M.top} y2={M.top + ph} />}

        {pts.map((p) => (
          <circle key={p.i} className="chart__dot" cx={x(p.i)} cy={y(p.b.clarity)} r={p.i === active ? 6 : 4} />
        ))}

        {last && (
          <text className="chart__end" x={x(last.i) + 10} y={y(last.b.clarity)} dy="0.32em">
            {pct(last.b.clarity)}
          </text>
        )}

        {/* Invisible, generous hit area over the plot. */}
        <rect x={M.left - 12} y={M.top - 12} width={pw + 24} height={ph + 24} fill="transparent" />
      </svg>

      {a && a.clarity !== null && (
        <div className="chart__tip" style={{ left: tipLeft, top: y(a.clarity) - 12 }} role="status">
          <b>{a.longLabel}</b>
          <span>
            Clarity <strong>{pct(a.clarity)}</strong>
          </span>
          <span>
            {a.count} {a.count === 1 ? "sentence" : "sentences"} · first guess right {pct(a.firstRate)}
          </span>
        </div>
      )}
    </div>
  );
}
