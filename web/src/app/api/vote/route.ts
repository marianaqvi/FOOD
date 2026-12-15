import { getDeps } from "@/lib/server/deps";
import * as h from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = (req: Request) => h.getVote(req, getDeps());
export const POST = (req: Request) => h.postVote(req, getDeps());
