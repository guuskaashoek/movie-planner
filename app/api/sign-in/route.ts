import { NextRequest, NextResponse } from "next/server";
import { signIn } from "@/lib/auth";
import { isCrossOriginWrite } from "@/lib/same-origin";
import { signInTarget } from "@/lib/sign-in-target";

/**
 * The sign-in buttons are plain forms that post here, not server actions: the id of a server action changes with every
 * build, so a button on a page from before a deploy ended on an error page.
 */
export async function POST(req: NextRequest) {
  if (isCrossOriginWrite(req)) return new NextResponse("Forbidden", { status: 403 });
  const url: string = await signIn("google", {
    redirect: false,
    redirectTo: signInTarget(req.nextUrl.searchParams.get("to")),
  });
  // 303: the browser goes on with a GET. The state and PKCE cookies travel along.
  return NextResponse.redirect(url, 303);
}
