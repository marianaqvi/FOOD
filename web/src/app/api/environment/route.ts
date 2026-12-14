import { getDeps } from "@/lib/server/deps";
import { getEnvironment } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = (req: Request) => getEnvironment(req, getDeps());
