import { NextResponse } from "next/server";
import { deapiConfigured } from "@/lib/server/deapi";
import { geminiConfigured } from "@/lib/server/gemini";
import type { ServiceStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

export function GET() {
  const status: ServiceStatus = { mock: { deapi: !deapiConfigured(), gemini: !geminiConfigured() } };
  return NextResponse.json(status);
}
