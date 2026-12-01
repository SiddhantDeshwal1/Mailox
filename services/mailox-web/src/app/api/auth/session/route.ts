import { NextResponse } from "next/server";

import { getCurrentSession } from "@/lib/auth";

/**
 * Returns the currently authenticated user, or 401 if no valid session exists.
 */
export async function GET(): Promise<NextResponse> {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { user: session.user },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
