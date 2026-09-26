import { NextResponse } from "next/server";
import { deapiConfigured, startVideo } from "@/lib/server/deapi";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

// Start a video message. Returns a job id right away; the browser polls
// /api/video/[id], because generation takes much longer than a request should.
export async function POST(req: Request) {
  try {
    const refused = await guard(req, "video");
    if (refused) return refused;

    const form = await req.formData();
    const audio = form.get("audio");
    const image = form.get("image");
    const seconds = Number(form.get("seconds"));
    const width = Number(form.get("width"));
    const height = Number(form.get("height"));

    if (!(audio instanceof Blob) || audio.size === 0) return NextResponse.json({ error: "No audio for the video." }, { status: 400 });
    if (!(image instanceof Blob) || image.size === 0) return NextResponse.json({ error: "Add a photo first." }, { status: 400 });
    if (audio.size > 20 * 1024 * 1024) return NextResponse.json({ error: "That audio is too large." }, { status: 413 });
    if (image.size > 10 * 1024 * 1024) return NextResponse.json({ error: "That photo is too large." }, { status: 413 });
    if (!Number.isFinite(seconds) || seconds <= 0) return NextResponse.json({ error: "Couldn't read the audio length." }, { status: 400 });
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64) {
      return NextResponse.json({ error: "Couldn't read the photo size." }, { status: 400 });
    }

    if (!deapiConfigured()) {
      return NextResponse.json({ error: "Video messages need a deAPI key. Add DEAPI_API_KEY to .env.local." }, { status: 503 });
    }
    const id = await startVideo({ audio, image, seconds, width, height });
    return NextResponse.json({ id });
  } catch (err) {
    return errorResponse(err, "Couldn't start the video.");
  }
}
