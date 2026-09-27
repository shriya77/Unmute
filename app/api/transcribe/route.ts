import { NextResponse } from "next/server";
import { deapiConfigured, localWhisperUrl, transcribe } from "@/lib/server/deapi";
import { mockTranscript } from "@/lib/server/mock";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BYTES = 15 * 1024 * 1024;

export async function POST(req: Request) {
  try {
    const refused = await guard(req, "transcribe");
    if (refused) return refused;

    const form = await req.formData();
    const audio = form.get("audio");
    if (!(audio instanceof Blob) || audio.size === 0) {
      return NextResponse.json({ error: "No audio was received. Record again." }, { status: 400 });
    }
    if (audio.size > MAX_BYTES) {
      return NextResponse.json({ error: "That recording is too long. Keep it under a minute." }, { status: 413 });
    }

    if (!deapiConfigured() && !localWhisperUrl()) {
      await new Promise((r) => setTimeout(r, 700)); // feel like a real round-trip
      return NextResponse.json(mockTranscript());
    }
    return NextResponse.json(await transcribe(audio, "speech.wav"));
  } catch (err) {
    return errorResponse(err, "Couldn't transcribe that recording.");
  }
}
