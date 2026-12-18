import { describe, it, expect, vi, beforeEach } from "vitest";

const validPayload = (message: string) => JSON.stringify({ message, valid: true });

const mockGenerateContent = vi.fn().mockResolvedValue({
  text: validPayload("You are capable of amazing things today."),
});

vi.mock("@google/genai", () => {
  return {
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
  };
});

describe("AI message generation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateContent.mockReset().mockResolvedValue({
      text: validPayload("You are capable of amazing things today."),
    });
    process.env.GEMINI_API_KEY = "test-key";
  });

  it("generates a message with correct structure", async () => {
    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({
      topic: "Personal Growth",
      recentMessages: [],
    });

    expect(result).toHaveProperty("content");
    expect(result).toHaveProperty("topic", "Personal Growth");
    expect(typeof result.content).toBe("string");
    expect(result.content.length).toBeGreaterThan(0);
  });

  it("includes recent messages in context to avoid repetition", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: validPayload("Fresh message here."),
    });

    const { generateMessage } = await import("@/lib/ai");

    await generateMessage({
      topic: "Confidence",
      recentMessages: ["Previous message one", "Previous message two"],
    });

    expect(mockGenerateContent).toHaveBeenCalled();
    const callArgs = mockGenerateContent.mock.calls[0][0];
    const userText = callArgs.contents[0].parts[0].text;
    expect(userText).toContain("Previous message one");
    expect(userText).toContain("Previous message two");
  });

  it("clamps overly long messages to text-message size", async () => {
    const longText =
      "You are incredible and capable of absolutely anything you set your mind to today my friend. " +
      "We all know deep down that you have so much potential inside you just waiting to come out. " +
      "Every single day is a brand new opportunity to become the strongest version of yourself.";
    mockGenerateContent.mockResolvedValueOnce({ text: validPayload(longText) });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(result.content.trim().split(/\s+/).length).toBeLessThanOrEqual(25);
    expect(result.content.trim().endsWith(".")).toBe(true);
  });

  it("normalizes a message without a full stop", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: validPayload("You belong exactly where you are right now"),
    });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Confidence", recentMessages: [] });

    expect(result.content).toBe("You belong exactly where you are right now.");
  });

  it("recognizes fragments as incomplete sentences", async () => {
    const { isCompleteSentence } = await import("@/lib/ai");

    expect(isCompleteSentence("The work you do when.")).toBe(false);
    expect(isCompleteSentence("Because you believe that.")).toBe(false);
    expect(isCompleteSentence("Keep going with.")).toBe(false);
    expect(isCompleteSentence("Your unique perspective.")).toBe(false);
  });

  it("accepts real complete sentences", async () => {
    const { isCompleteSentence } = await import("@/lib/ai");

    expect(isCompleteSentence("The work you do matters deeply.")).toBe(true);
    expect(isCompleteSentence("You belong exactly where you are right now.")).toBe(true);
    expect(isCompleteSentence("Take the first small step today.")).toBe(true);
  });

  it("accepts a good message even when the model marks it invalid", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        message: "Your hard work today is building a brighter tomorrow.",
        valid: false,
      }),
    });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(result.content).toBe("Your hard work today is building a brighter tomorrow.");
  });

  it("retries when the model returns malformed JSON", async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: "not valid json" }).mockResolvedValueOnce({
      text: validPayload("You deserve to shine today."),
    });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Confidence", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("You deserve to shine today.");
  });

  it("retries when the response is truncated to empty text", async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: "" }).mockResolvedValueOnce({
      text: validPayload("Small honest steps are quietly changing your life."),
    });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("Small honest steps are quietly changing your life.");
  });

  it("leaves enough output room for thinking tokens and structured JSON", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: validPayload("You are capable of amazing things today."),
    });

    const { generateMessage } = await import("@/lib/ai");

    await generateMessage({ topic: "Confidence", recentMessages: [] });

    const config = mockGenerateContent.mock.calls[0][0].config;
    expect(config.maxOutputTokens).toBeGreaterThanOrEqual(1024);
    expect(config.responseSchema.required).toEqual(["message"]);
    expect(config.temperature).toBeUndefined();
    expect(config.systemInstruction).toContain(
      "Never make health, wellness, fitness, diet, or exercise the focus",
    );
  });

  it("retries when the heuristic rejects a structurally bad message even if marked valid", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: JSON.stringify({ message: "Your unique perspective.", valid: true }),
      })
      .mockResolvedValueOnce({
        text: validPayload("Your unique perspective is a gift the world needs."),
      });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("Your unique perspective is a gift the world needs.");
  });

  it("treats an exact duplicate as a duplicate", async () => {
    const { isDuplicateMessage } = await import("@/lib/ai");

    expect(
      isDuplicateMessage("You are capable of amazing things today.", [
        "You are capable of amazing things today.",
      ]),
    ).toBe(true);
    expect(
      isDuplicateMessage("You are capable of amazing things today.", ["Unrelated thought."]),
    ).toBe(false);
  });

  it("treats a near-repeat with mostly the same words as a duplicate", async () => {
    const { isDuplicateMessage } = await import("@/lib/ai");

    expect(
      isDuplicateMessage("You are capable of amazing things today.", [
        "You are capable of amazing things right now.",
      ]),
    ).toBe(true);
    expect(
      isDuplicateMessage("The quiet work you do shapes everything.", [
        "The quiet work you do shapes your whole future.",
      ]),
    ).toBe(true);
  });

  it("retries when the model returns a message already sent recently", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: validPayload("The quiet work you do shapes your future."),
      })
      .mockResolvedValueOnce({
        text: validPayload("Each small step today builds a stronger tomorrow."),
      });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({
      topic: "Goals & Success",
      recentMessages: ["The quiet work you do shapes your future."],
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("Each small step today builds a stronger tomorrow.");
  });

  it("retries with a plain-text request after a 503 from structured output", async () => {
    mockGenerateContent
      .mockRejectedValueOnce(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'))
      .mockResolvedValueOnce({
        text: "Your steady effort today is becoming the confidence you hope to feel.",
      });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Confidence", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.content).toBe(
      "Your steady effort today is becoming the confidence you hope to feel.",
    );
    expect(mockGenerateContent.mock.calls[1][0].config.responseSchema).toBeUndefined();
  });

  it("uses an alternate model when the primary model stays unavailable", async () => {
    mockGenerateContent
      .mockRejectedValueOnce(new Error("503 UNAVAILABLE: high demand"))
      .mockRejectedValueOnce(new Error("503 UNAVAILABLE: high demand"))
      .mockResolvedValueOnce({
        text: validPayload("Each honest step you take is quietly reshaping your future."),
      });

    const { generateMessage } = await import("@/lib/ai");

    const result = await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(mockGenerateContent.mock.calls[2][0].model).toBe("gemini-2.5-flash");
    expect(result.content).toBe("Each honest step you take is quietly reshaping your future.");
  });

  it("throws instead of sending fallback content when every attempt fails", async () => {
    mockGenerateContent.mockRejectedValue(new Error("API down"));

    const { generateMessage } = await import("@/lib/ai");

    await expect(generateMessage({ topic: "Personal Growth", recentMessages: [] })).rejects.toThrow(
      "Gemini failed after 3 attempts",
    );
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
  });

  it("uses an 18-second timeout instead of the old 8-second abort", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: validPayload("You are capable of amazing things today."),
    });
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    const { generateMessage } = await import("@/lib/ai");
    await generateMessage({ topic: "Personal Growth", recentMessages: [] });

    expect(timeoutSpy).toHaveBeenCalledWith(18_000);
    timeoutSpy.mockRestore();
  });

  it("throws immediately when the API key is invalid", async () => {
    mockGenerateContent.mockRejectedValue(
      new Error("API key not valid. Please pass a valid API key."),
    );

    const { generateMessage } = await import("@/lib/ai");

    await expect(generateMessage({ topic: "Personal Growth", recentMessages: [] })).rejects.toThrow(
      "Gemini API key is missing or invalid",
    );
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });
});
