import { NextResponse } from "next/server";
import { videoStatus } from "@/lib/server/deapi";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[A-Za-z0-9-]{8,80}$/;

// How is this video coming along?
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const refused = await guard(req, "poll", { sameOrigin: false });
    if (refused) return refused;
    const { id } = await params;
    if (!ID.test(id)) return NextResponse.json({ error: "Unknown video." }, { status: 404 });

    const s = await videoStatus(id);
    return NextResponse.json({
      status: s.status,
      progress: s.progress,
      message: s.message,
      // Served through our own origin so it can be downloaded and shared.
      file: s.status === "done" && s.resultUrl ? `/api/video/${id}/file` : null,
    });
  } catch (err) {
    return errorResponse(err, "Couldn't check on the video.");
  }
}
