import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";
import { screenPhoto } from "@/lib/server/safety";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Checks a photo before it's saved for video messages, so the person finds out
 * straight away rather than when they make a video. The video route checks
 * again, since this one can be skipped.
 */
export async function POST(req: Request) {
  try {
    const refused = await guard(req, "moderate");
    if (refused) return refused;
    const form = await req.formData();
    const image = form.get("image");
    if (!(image instanceof Blob) || image.size === 0) return NextResponse.json({ error: "No photo was received." }, { status: 400 });
    if (image.size > 10 * 1024 * 1024) return NextResponse.json({ error: "That photo is too large." }, { status: 413 });
    await screenPhoto(image);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "Couldn't check that photo.");
  }
}
