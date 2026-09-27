import { NextResponse } from "next/server";
import { geminiConfigured, suggestReplies } from "@/lib/server/gemini";
import { mockReplies } from "@/lib/server/mock";
import { errorResponse } from "@/lib/server/errors";
import { guard } from "@/lib/server/ratelimit";
import type { RepliesRequest, Turn } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 30;

/** Three likely replies to what the other person just said, for one-tap answering. */
export async function POST(req: Request) {
  try {
    const refused = await guard(req, "replies");
    if (refused) return refused;

    const body = (await req.json()) as Partial<RepliesRequest>;
    const partner = typeof body?.partner === "string" ? body.partner.trim().slice(0, 600) : "";
    if (!partner) return NextResponse.json({ error: "Missing what they said." }, { status: 400 });

    const request: RepliesRequest = {
      partner,
      recent: Array.isArray(body.recent)
        ? body.recent
            .slice(-6)
            .filter((t): t is Turn => !!t && (t.who === "me" || t.who === "them") && typeof t.text === "string")
            .map((t) => ({ who: t.who, text: t.text.slice(0, 300) }))
        : undefined,
      topic: typeof body.topic === "string" ? body.topic.slice(0, 200) : undefined,
      vocabulary: Array.isArray(body.vocabulary) ? body.vocabulary.slice(0, 60).map((w) => String(w).trim().slice(0, 60)).filter(Boolean) : undefined,
    };

    if (!geminiConfigured()) {
      await new Promise((r) => setTimeout(r, 500));
      return NextResponse.json({ replies: mockReplies(partner) });
    }
    try {
      return NextResponse.json({ replies: await suggestReplies(request) });
    } catch (err) {
      // Quick replies are a convenience: fall back to the instant ones rather than an error.
      console.warn("[replies] falling back:", err instanceof Error ? err.message : err);
      return NextResponse.json({ replies: mockReplies(partner), degraded: true });
    }
  } catch (err) {
    return errorResponse(err, "Couldn't suggest replies.");
  }
}
