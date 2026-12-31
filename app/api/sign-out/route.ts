import { NextRequest, NextResponse } from "next/server";
import { signOut } from "@/lib/auth";
import { isCrossOriginWrite } from "@/lib/same-origin";

/** A plain form posts here; see app/api/sign-in for why this is not a server action. */
export async function POST(req: NextRequest) {
  if (isCrossOriginWrite(req)) return new NextResponse("Forbidden", { status: 403 });
  await signOut({ redirect: false });
  return new NextResponse(null, { status: 303, headers: { Location: "/" } });
}
