import { NextResponse } from "next/server";
import { runDailyDelivery } from "@/lib/scheduler";

export const maxDuration = 60;

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const force = new URL(request.url).searchParams.get("force") === "1";
    const result = await runDailyDelivery(force);
    return NextResponse.json({ message: "Daily delivery complete", ...result });
  } catch (e) {
    console.error("Delivery error:", e);
    return NextResponse.json({ error: "Delivery failed" }, { status: 500 });
  }
}
