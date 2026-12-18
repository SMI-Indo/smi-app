import { timingSafeEqual } from "node:crypto";
import { processEmailQueue } from "@/lib/email";

export const maxDuration = 45;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const headers = { "Cache-Control": "no-store" };
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return Response.json({ error: "Tidak diizinkan." }, { status: 401, headers });
  }
  try {
    return Response.json(await processEmailQueue(), { headers });
  } catch {
    console.error("[email] Queue worker interrupted");
    return Response.json({ error: "Pemrosesan antrean belum selesai." }, { status: 503, headers });
  }
}
