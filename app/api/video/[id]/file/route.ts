import { NextResponse } from "next/server";
import { videoStatus } from "@/lib/server/deapi";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ID = /^[A-Za-z0-9-]{8,80}$/;

// Stream the finished video through our origin. Only job ids are accepted,
// never URLs, so this can't be used to fetch arbitrary pages.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const refused = await guard(req, "poll", { sameOrigin: false });
    if (refused) return refused;
    const { id } = await params;
    if (!ID.test(id)) return NextResponse.json({ error: "Unknown video." }, { status: 404 });

    const s = await videoStatus(id);
    if (s.status !== "done" || !s.resultUrl) return NextResponse.json({ error: "That video isn't ready." }, { status: 409 });

    const upstream = await fetch(s.resultUrl, { cache: "no-store" });
    if (!upstream.ok || !upstream.body) return NextResponse.json({ error: "Couldn't download the video." }, { status: 502 });
    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") || "video/mp4",
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": `inline; filename="unmute-message.mp4"`,
    });
    const len = upstream.headers.get("content-length");
    if (len) headers.set("Content-Length", len);
    return new Response(upstream.body, { status: 200, headers });
  } catch (err) {
    return errorResponse(err, "Couldn't download the video.");
  }
}
