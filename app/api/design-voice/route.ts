import { NextResponse } from "next/server";
import { deapiConfigured, designVoice } from "@/lib/server/deapi";
import { screenVoiceDescription } from "@/lib/server/safety";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const refused = await guard(req, "design");
    if (refused) return refused;

    const body = (await req.json()) as { description?: unknown; text?: unknown };
    const description = String(body.description ?? "").trim();
    const text = String(body.text ?? "").trim();
    if (description.length < 8) {
      return NextResponse.json({ error: "Describe the voice in a few more words." }, { status: 400 });
    }
    if (description.length > 400) return NextResponse.json({ error: "Keep the description under 400 characters." }, { status: 413 });
    if (text.length < 10 || text.length > 600) return NextResponse.json({ error: "Missing sample text." }, { status: 400 });

    if (!deapiConfigured()) {
      return NextResponse.json({ error: "Designing a voice needs a deAPI key. Add DEAPI_API_KEY to .env.local." }, { status: 503 });
    }
    await screenVoiceDescription(description);
    const { audio, contentType } = await designVoice({ description, text });
    return new NextResponse(audio, { status: 200, headers: { "Content-Type": contentType, "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err, "Couldn't design that voice.");
  }
}
