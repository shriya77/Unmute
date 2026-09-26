"use client";

import { useEffect, useRef } from "react";
import { cssVar, fitCanvas } from "./canvas";

/**
 * Soft ribbons of light that swell with the voice being played. With no
 * analyser (the browser's own voice in demo mode) they move on a gentle
 * stand-in rhythm.
 */
export function LiveBars({ analyser, active }: { analyser: AnalyserNode | null; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const bins = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    const c1 = cssVar("--orb-1", "#ffb36b");
    const c2 = cssVar("--orb-2", "#ff7a45");
    const c3 = cssVar("--orb-3", "#ff6f91");
    const rest = cssVar("--line-strong", "#dcd1c1");
    const waves = [
      { freq: 1.6, speed: 1.4, amp: 1.0, width: 3, alpha: 0.95 },
      { freq: 2.3, speed: -1.1, amp: 0.7, width: 2, alpha: 0.55 },
      { freq: 3.1, speed: 0.8, amp: 0.45, width: 1.5, alpha: 0.35 },
    ];
    let level = 0;
    let raf = 0;
    const start = performance.now();

    const draw = () => {
      const f = fitCanvas(canvas);
      if (!f) return;
      const { ctx, w, h } = f;
      ctx.clearRect(0, 0, w, h);
      const t = (performance.now() - start) / 1000;

      let target = 0;
      if (active) {
        if (bins && analyser) {
          analyser.getByteFrequencyData(bins);
          let sum = 0;
          const n = Math.floor(bins.length * 0.4);
          for (let b = 2; b < n; b++) sum += bins[b];
          target = Math.min(1, (sum / (n * 255)) * 2.6);
        } else {
          target = 0.6 + 0.3 * Math.sin(t * 3.7) * Math.cos(t * 1.3);
        }
      }
      level += (target - level) * 0.15;

      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, c1);
      grad.addColorStop(0.5, c2);
      grad.addColorStop(1, c3);
      const mid = h / 2;
      const maxAmp = h * 0.42;

      ctx.lineCap = "round";
      for (const wv of waves) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 3) {
          const u = x / w;
          // Taper to the edges so the ribbons feel like they fade in and out.
          const env = Math.pow(Math.sin(Math.PI * u), 2);
          const y = mid + Math.sin(u * Math.PI * 2 * wv.freq + t * wv.speed * 2) * env * maxAmp * wv.amp * (0.06 + level * 0.94);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = active ? grad : rest;
        ctx.globalAlpha = active ? wv.alpha : wv.alpha * 0.6;
        ctx.lineWidth = wv.width;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [analyser, active]);

  return <canvas ref={ref} className="bars" aria-hidden="true" />;
}
