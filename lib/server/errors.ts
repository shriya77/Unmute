import { NextResponse } from "next/server";
import { DeapiError } from "./deapi";
import { GeminiError } from "./gemini";
import { Blocked, SafetyUnavailable } from "./safety";
import type { ApiError } from "../types";

/** Turns any thrown error into a JSON response the UI can show as-is. */
export function errorResponse(err: unknown, fallback: string): NextResponse<ApiError> {
  if (err instanceof Blocked) return NextResponse.json({ error: err.message, blocked: true }, { status: 422 });
  if (err instanceof SafetyUnavailable) return NextResponse.json({ error: err.message }, { status: 503 });
  if (err instanceof DeapiError || err instanceof GeminiError) {
    const status = err.status >= 400 && err.status < 600 ? err.status : 502;
    return NextResponse.json({ error: err.message, retryAfter: err.retryAfter }, { status });
  }
  console.error(fallback, err);
  return NextResponse.json({ error: fallback }, { status: 500 });
}
