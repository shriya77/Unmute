import { NextResponse } from "next/server";
import { geminiConfigured, reconstruct } from "@/lib/server/gemini";
import { basicCleanup, mockReconstruction } from "@/lib/server/mock";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";
import type { ReconstructRequest } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(req: Request) {
  try {
    const refused = await guard(req, "reconstruct");
    if (refused) return refused;

    const body = (await req.json()) as ReconstructRequest;
    if (!body?.transcript || !Array.isArray(body.transcript.words)) {
      return NextResponse.json({ error: "Missing transcript." }, { status: 400 });
    }
    // Bound what we forward, whatever the client sends.
    const request: ReconstructRequest = {
      transcript: body.transcript,
      topic: body.topic?.slice(0, 200),
      recent: body.recent?.slice(-3).map((s) => String(s).slice(0, 300)),
      corrections: body.corrections?.slice(-25),
      vocabulary: Array.isArray(body.vocabulary)
        ? body.vocabulary.slice(0, 100).map((w) => String(w).trim().slice(0, 60)).filter(Boolean)
        : undefined,
      likely: Array.isArray(body.likely) ? body.likely.slice(0, 3).map((l) => String(l).slice(0, 300)) : undefined,
      partner: Array.isArray(body.partner) ? body.partner.slice(-2).map((l) => String(l).slice(0, 600)) : undefined,
    };

    if (!geminiConfigured()) {
      await new Promise((r) => setTimeout(r, 600));
      return NextResponse.json(mockReconstruction(request.transcript.text));
    }
    try {
      return NextResponse.json(await reconstruct(request));
    } catch (err) {
      // Never leave the person at a dead end: if every model is unavailable,
      // hand back a basic cleanup they can check and edit.
      console.warn("[reconstruct] falling back to basic cleanup:", err instanceof Error ? err.message : err);
      return NextResponse.json({ ...basicCleanup(request.transcript.text), degraded: true });
    }
  } catch (err) {
    return errorResponse(err, "Couldn't work out the sentence.");
  }
}
