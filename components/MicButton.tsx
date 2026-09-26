"use client";

import { useEffect, useRef } from "react";
import { cssVar, fitCanvas } from "./canvas";
import { MicIcon, StopIcon } from "./icons";

interface Props {
  state: "idle" | "recording" | "busy";
  analyser: AnalyserNode | null;
  onPress: () => void;
  label: string;
}

/**
 * The talk orb. At rest it breathes slowly; while recording, your voice
 * shapes a soft liquid aura around it.
 */
export function MicButton({ state, analyser, onPress, label }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fitted = fitCanvas(canvas);
    if (!fitted) return;
    const { ctx } = fitted;

    if (state !== "recording" || !analyser) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const bins = new Uint8Array(analyser.frequencyBinCount);
    const colors = [cssVar("--orb-1", "#ffb36b"), cssVar("--orb-2", "#ff7a45"), cssVar("--orb-3", "#ff6f91")];
    const points = 96;
    const smooth = new Float32Array(points);
    let level = 0;
    let raf = 0;
    const start = performance.now();

    // Three translucent layers, each a closed smooth curve whose radius is
    // pushed out by the voice's spectrum plus a slow organic wobble.
    const layers = [
      { scale: 1.0, alpha: 0.5, speed: 0.6, phase: 0 },
      { scale: 1.12, alpha: 0.28, speed: -0.45, phase: 2.1 },
      { scale: 1.26, alpha: 0.14, speed: 0.3, phase: 4.2 },
    ];

    const draw = () => {
      const f = fitCanvas(canvas);
      if (!f) return;
      const { w, h } = f;
      analyser.getByteFrequencyData(bins);
      ctx.clearRect(0, 0, w, h);

      const t = (performance.now() - start) / 1000;
      const cx = w / 2;
      const cy = h / 2;
      const half = Math.min(w, h) / 2;
      const r0 = half * 0.5;
      const reach = half * 0.34;
      // Soft ceiling: loud input eases toward the edge instead of clipping flat.
      const ceil = half * 0.97;
      const soften = (r: number) => (r <= r0 ? r : r0 + (ceil - r0) * Math.tanh((r - r0) / (ceil - r0)));

      // Speech energy sits low, so map points to frequency on a log scale and
      // mirror for symmetry; overall loudness makes the whole aura swell.
      const lo = Math.log(2);
      const hi = Math.log(Math.floor(bins.length * 0.45));
      let total = 0;
      for (let b = 2; b < bins.length * 0.45; b++) total += bins[b];
      const loud = Math.min(1, (total / (bins.length * 0.45 * 255)) * 2.4);
      level += (loud - level) * 0.12;

      for (let i = 0; i < points; i++) {
        const m = i < points / 2 ? i : points - 1 - i;
        const bin = Math.floor(Math.exp(lo + (m / (points / 2)) * (hi - lo)));
        const target = Math.pow((bins[bin] ?? 0) / 255, 1.5);
        smooth[i] += (target - smooth[i]) * 0.18;
      }

      for (let l = layers.length - 1; l >= 0; l--) {
        const L = layers[l];
        const pts: [number, number][] = [];
        for (let i = 0; i < points; i++) {
          const a = (i / points) * Math.PI * 2 - Math.PI / 2;
          const wobble =
            Math.sin(a * 3 + t * L.speed * 2 + L.phase) * 0.5 + Math.sin(a * 5 - t * L.speed * 1.3 + L.phase) * 0.35;
          const r = soften(r0 * L.scale + (smooth[i] * 0.7 + level * 0.5) * reach * L.scale + wobble * (4 + level * 10));
          pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
        }
        const grad = ctx.createLinearGradient(cx - half, cy - half, cx + half, cy + half);
        grad.addColorStop(0, colors[0]);
        grad.addColorStop(0.5, colors[1]);
        grad.addColorStop(1, colors[2]);
        ctx.fillStyle = grad;
        ctx.globalAlpha = L.alpha * (0.6 + level * 0.4);
        ctx.beginPath();
        const mid = (p: [number, number], q: [number, number]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as const;
        const [sx, sy] = mid(pts[points - 1], pts[0]);
        ctx.moveTo(sx, sy);
        for (let i = 0; i < points; i++) {
          const p = pts[i];
          const [mx, my] = mid(p, pts[(i + 1) % points]);
          ctx.quadraticCurveTo(p[0], p[1], mx, my);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [state, analyser]);

  return (
    <div className="mic" data-state={state}>
      <span className="mic__halo" aria-hidden="true" />
      <span className="mic__halo mic__halo--2" aria-hidden="true" />
      <canvas ref={canvasRef} aria-hidden="true" />
      <button type="button" className="mic__btn" onClick={onPress} disabled={state === "busy"} aria-label={label}>
        <span className="mic__sheen" aria-hidden="true" />
        {state === "recording" ? <StopIcon size={40} /> : state === "busy" ? null : <MicIcon size={46} />}
      </button>
    </div>
  );
}
