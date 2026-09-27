// Protects the paid/quota-limited routes on a public deployment.
//
// Two layers per route: a per-visitor limit (per minute and per day), so one
// person can't monopolize the upstream per-minute quota that everyone shares,
// and a daily cap across all visitors as a backstop against IP rotation.
//
// Counters live in server memory by default. On Vercel, instances are
// short-lived and not shared, so memory limits are approximate. If Upstash
// Redis env vars are set (Vercel's Upstash integration adds them), the same
// counters live in Redis and are exact across instances.

import { NextResponse } from "next/server";
import type { ApiError } from "../types";

export type Bucket = "transcribe" | "reconstruct" | "replies" | "speak" | "design" | "video" | "moderate" | "poll";

interface Limits {
  perMinute: number;
  perDay: number;
  globalPerDay: number;
}

// Sized for real use: one utterance ≈ 1 transcribe + 1 reconstruct + 1–2 speak
// (the likely sentence is synthesized ahead of time).
const LIMITS: Record<Bucket, Limits> = {
  transcribe: { perMinute: 12, perDay: 150, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_TRANSCRIBE", 1500) },
  reconstruct: { perMinute: 15, perDay: 200, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_RECONSTRUCT", 2000) },
  // Quick replies in conversation mode: one per thing the other person says.
  replies: { perMinute: 15, perDay: 200, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_REPLIES", 2000) },
  speak: { perMinute: 20, perDay: 250, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_SPEAK", 2500) },
  // Designing a voice is a one-time setup step; a few tries per visitor is plenty.
  design: { perMinute: 5, perDay: 30, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_DESIGN", 300) },
  // Video is the most expensive call by far.
  video: { perMinute: 2, perDay: 12, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_VIDEO", 150) },
  // Checking a photo before it's saved for video messages.
  moderate: { perMinute: 6, perDay: 40, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_MODERATE", 400) },
  // Checking on a video job. Frequent, cheap, and made by GET requests.
  poll: { perMinute: 40, perDay: 2000, globalPerDay: envInt("UNMUTE_GLOBAL_DAILY_POLL", 40000) },
};

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// ── Counter stores ───────────────────────────────────────────

interface Store {
  /** Increment `key` and return the new count. `ttlSec` only garbage-collects. */
  incr(key: string, ttlSec: number): Promise<number>;
}

const memory = new Map<string, { count: number; expires: number }>();
let lastSweep = 0;

const memoryStore: Store = {
  async incr(key, ttlSec) {
    const now = Date.now();
    if (now - lastSweep > 60_000) {
      lastSweep = now;
      for (const [k, v] of memory) if (v.expires <= now) memory.delete(k);
    }
    const hit = memory.get(key);
    if (hit && hit.expires > now) {
      hit.count++;
      return hit.count;
    }
    memory.set(key, { count: 1, expires: now + ttlSec * 1000 });
    return 1;
  },
};

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

// Upstash REST API over plain fetch: no SDK dependency.
const redisStore = (cfg: { url: string; token: string }): Store => ({
  async incr(key, ttlSec) {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify([
        ["INCR", key],
        ["EXPIRE", key, String(ttlSec)],
      ]),
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) throw new Error(`Upstash ${res.status}`);
    const out = (await res.json()) as { result?: number; error?: string }[];
    const count = out[0]?.result;
    if (typeof count !== "number") throw new Error(out[0]?.error ?? "Upstash returned no count");
    return count;
  },
});

async function incr(key: string, ttlSec: number): Promise<number> {
  const cfg = redisConfig();
  if (cfg) {
    try {
      return await redisStore(cfg).incr(key, ttlSec);
    } catch (err) {
      // Redis trouble shouldn't take the app down; memory still limits per instance.
      console.warn("[ratelimit] Redis unavailable, using memory:", err instanceof Error ? err.message : err);
    }
  }
  return memoryStore.incr(key, ttlSec);
}

// ── Request checks ───────────────────────────────────────────

export function clientIp(req: Request): string {
  // Vercel sets these itself and overwrites anything the client sends.
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return "local";
}

/** In production, only pages served from this app may call its API. */
function crossSite(req: Request): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // browsers always send Origin on POST; its absence means a script
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

function deny(status: number, error: string, retryAfter?: number): NextResponse<ApiError> {
  const headers: Record<string, string> = {};
  if (retryAfter) headers["Retry-After"] = String(retryAfter);
  return NextResponse.json({ error, retryAfter }, { status, headers });
}

function friendlyWait(sec: number): string {
  if (sec < 90) return `${sec} seconds`;
  if (sec < 5400) return `${Math.ceil(sec / 60)} minutes`;
  return `${Math.round(sec / 3600)} hours`;
}

/**
 * Call at the top of a route. Returns a response to send back when the
 * request should be refused, or null to carry on.
 */
export async function guard(req: Request, bucket: Bucket, opts: { sameOrigin?: boolean } = {}): Promise<NextResponse<ApiError> | null> {
  if (process.env.UNMUTE_RATE_LIMIT === "off") return null;
  // Browsers don't send Origin on same-origin GETs (or on <video src>), so
  // read-only routes skip this check and rely on the rate limit alone.
  if (opts.sameOrigin !== false && crossSite(req)) return deny(403, "Requests must come from the Unmute app.");

  const limits = LIMITS[bucket];
  const ip = clientIp(req);
  const now = Math.floor(Date.now() / 1000);
  const minute = Math.floor(now / 60);
  const day = Math.floor(now / 86400);
  const untilNextMinute = 60 - (now % 60);
  const untilNextDay = 86400 - (now % 86400);

  const [perMinute, perDay, global] = await Promise.all([
    incr(`rl:${bucket}:ip:${ip}:m:${minute}`, 120),
    incr(`rl:${bucket}:ip:${ip}:d:${day}`, 172800),
    incr(`rl:${bucket}:all:d:${day}`, 172800),
  ]);

  if (global > limits.globalPerDay) {
    console.warn(`[ratelimit] global daily cap reached for ${bucket} (${limits.globalPerDay})`);
    return deny(429, "Unmute has reached its daily limit for this demo. Try again tomorrow.", untilNextDay);
  }
  if (perDay > limits.perDay) {
    return deny(429, `You've reached today's limit. Try again in ${friendlyWait(untilNextDay)}.`, untilNextDay);
  }
  if (perMinute > limits.perMinute) {
    return deny(429, `That's a lot at once. Try again in ${friendlyWait(untilNextMinute)}.`, untilNextMinute);
  }
  return null;
}

/** For tests. */
export const _internal = { LIMITS, memory };
