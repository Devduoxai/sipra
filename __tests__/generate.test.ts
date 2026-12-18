import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGenerateContent = vi.fn().mockResolvedValue({
  text: JSON.stringify({
    message: "Every step forward is a victory worth celebrating.",
    valid: true,
  }),
});

vi.mock("@google/genai", () => ({
  Type: {
    OBJECT: "OBJECT",
    STRING: "STRING",
    BOOLEAN: "BOOLEAN",
  },
  GoogleGenAI: class MockGoogleGenAI {
    models = {
      generateContent: mockGenerateContent,
    };
  },
}));

describe("POST /api/messages/generate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateContent.mockReset().mockResolvedValue({
      text: JSON.stringify({
        message: "Every step forward is a victory worth celebrating.",
        valid: true,
      }),
    });
    process.env.GEMINI_API_KEY = "test-key";
  });

  async function callGenerate(body: unknown) {
    const { POST } = await import("@/app/api/messages/generate/route");
    const req = new Request("http://localhost/api/messages/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return POST(req);
  }

  it("generates a message for valid topic", async () => {
    const res = await callGenerate({ topic: "Confidence" });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.content).toBe("Every step forward is a victory worth celebrating.");
    expect(data.topic).toBe("Confidence");
  });

  it("returns 400 on missing topic", async () => {
    const res = await callGenerate({});
    expect(res.status).toBe(400);
  });

  it("returns 400 on invalid topic", async () => {
    const res = await callGenerate({ topic: "Invalid Topic" });
    expect(res.status).toBe(400);
  });

  it("accepts recentMessages array", async () => {
    const res = await callGenerate({
      topic: "Peace & Mindfulness",
      recentMessages: ["Calm message"],
    });
    expect(res.status).toBe(200);
  });

  it("returns 503 without fallback content when AI generation fails", async () => {
    mockGenerateContent.mockRejectedValue(new Error("API down"));

    const res = await callGenerate({ topic: "Confidence" });
    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.content).toBeUndefined();
    expect(data.error).toBe("Failed to generate a fresh message");
  });

  it("returns 500 when the Gemini API key is invalid", async () => {
    mockGenerateContent.mockRejectedValue(new Error("API key not valid"));

    const res = await callGenerate({ topic: "Confidence" });
    expect(res.status).toBe(500);
  });
});
