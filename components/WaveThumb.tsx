"use client";

import { useEffect, useRef } from "react";
import { cssVar, fitCanvas } from "./canvas";

/** Static waveform of a voice sample. */
export function WaveThumb({ peaks, className, colorVar = "--signal" }: { peaks: number[]; className?: string; colorVar?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const f = fitCanvas(canvas);
      if (!f) return;
      const { ctx, w, h } = f;
      ctx.clearRect(0, 0, w, h);
      if (!peaks.length) return;
      const gap = w / peaks.length;
      const bw = Math.max(1.5, gap * 0.55);
      ctx.fillStyle = cssVar(colorVar);
      peaks.forEach((p, i) => {
        const bh = Math.max(2, p * h * 0.9);
        ctx.beginPath();
        ctx.roundRect(i * gap + (gap - bw) / 2, (h - bh) / 2, bw, bh, bw / 2);
        ctx.fill();
      });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [peaks, colorVar]);

  return <canvas ref={ref} className={className} aria-hidden="true" style={{ width: "100%", height: "100%", display: "block" }} />;
}
