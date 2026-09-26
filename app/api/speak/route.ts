import { NextResponse } from "next/server";
import { deapiConfigured, speakInVoice } from "@/lib/server/deapi";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const refused = await guard(req, "speak");
    if (refused) return refused;

    const form = await req.formData();
    const text = String(form.get("text") ?? "").trim();
    const refAudio = form.get("ref_audio");
    const refText = String(form.get("ref_text") ?? "").trim() || undefined;

    if (!text) return NextResponse.json({ error: "There's nothing to say yet." }, { status: 400 });
    if (text.length > 600) return NextResponse.json({ error: "That's too long to say in one go." }, { status: 413 });
    if (!(refAudio instanceof Blob) || refAudio.size === 0) {
      return NextResponse.json({ error: "No voice sample found. Set up your voice first." }, { status: 400 });
    }

    // Demo mode: tell the browser to use its built-in voice instead.
    if (!deapiConfigured()) return new NextResponse(null, { status: 204, headers: { "X-Unmute-Mock": "1" } });

    const { audio, contentType } = await speakInVoice({ text, refAudio, refText });
    return new NextResponse(audio, {
      status: 200,
      headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
    });
  } catch (err) {
    return errorResponse(err, "Couldn't generate your voice.");
  }
}
