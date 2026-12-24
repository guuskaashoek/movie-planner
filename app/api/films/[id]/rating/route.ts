import { NextRequest, NextResponse } from "next/server";
import { getSessionActor } from "@/lib/authz";
import { ServiceError, rateFilm } from "@/lib/films";
import { readJsonObject } from "@/lib/body-limit";

type RouteParams = {
  params: Promise<{ id: string }>;
};

export async function PUT(req: NextRequest, { params }: RouteParams) {
  const actor = await getSessionActor();
  if (!actor) return new NextResponse("Unauthorized", { status: 401 });

  const { id: idParam } = await params;
  const filmId = Number(idParam);
  if (!Number.isInteger(filmId)) {
    return new NextResponse("Invalid film ID", { status: 400 });
  }

  try {
    const json = await readJsonObject(req);
    const result = await rateFilm(actor, filmId, Number(json.rating));
    return NextResponse.json({ ...result, myRating: result.rating });
  } catch (err) {
    if (err instanceof ServiceError) {
      return new NextResponse(err.message, { status: err.status });
    }
    console.error("[films/:id/rating]", err);
    return new NextResponse("Internal server error", { status: 500 });
  }
}
