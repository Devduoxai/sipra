import { NextResponse } from "next/server";
import { z } from "zod";
import { GeminiApiKeyError, GeminiGenerationError, generateMessage } from "@/lib/ai";
import { TOPICS } from "@/types";

export const maxDuration = 60;

const generateSchema = z.object({
  topic: z.enum(TOPICS),
  recentMessages: z.array(z.string()).optional().default([]),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const result = generateSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { error: "Validation failed", issues: result.error.issues },
        { status: 400 },
      );
    }

    const message = await generateMessage(result.data);

    return NextResponse.json(message);
  } catch (error) {
    console.error("Message generation route failed:", error);

    if (error instanceof GeminiApiKeyError) {
      return NextResponse.json({ error: "Gemini API key is missing or invalid" }, { status: 500 });
    }
    if (error instanceof GeminiGenerationError) {
      return NextResponse.json({ error: "Failed to generate a fresh message" }, { status: 503 });
    }
    return NextResponse.json({ error: "Failed to generate message" }, { status: 500 });
  }
}
