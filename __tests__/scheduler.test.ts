import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.fn();
const mockFindFirst = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    userPreference: {
      findMany: mockFindMany,
    },
    message: {
      create: mockCreate,
      update: mockUpdate,
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: mockFindFirst,
    },
  },
}));

const mockGenerateMessage = vi.fn().mockResolvedValue({
  content: "You are capable of amazing things.",
  topic: "Confidence",
});

vi.mock("@/lib/ai", () => ({
  generateMessage: mockGenerateMessage,
}));

const mockSendEmail = vi.fn().mockResolvedValue({ success: true, id: "email-1" });

vi.mock("@/lib/email", () => ({
  sendEmail: mockSendEmail,
  buildMessageEmail: (message: string, topic: string) => ({
    subject: `Your daily Sipra: ${topic}`,
    html: `<p>${message}</p>`,
  }),
}));

describe("scheduler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindFirst.mockResolvedValue(null);
  });

  describe("findUsersDueForMessage", () => {
    it("returns users whose delivery time matches current hour", async () => {
      mockFindMany.mockResolvedValue([
        {
          userId: "user-1",
          email: "alice@example.com",
          name: "Alice",
          topics: '["Confidence"]',
          deliveryTime: "08:00",
          user: { email: "alice@example.com", name: "Alice", active: true },
        },
      ]);

      const { findUsersDueForMessage } = await import("@/lib/scheduler");
      const users = await findUsersDueForMessage();

      expect(users).toHaveLength(1);
      expect(users[0].email).toBe("alice@example.com");
      expect(users[0].topics).toEqual(["Confidence"]);
    });

    it("returns empty array when no users are due", async () => {
      mockFindMany.mockResolvedValue([]);

      const { findUsersDueForMessage } = await import("@/lib/scheduler");
      const users = await findUsersDueForMessage();

      expect(users).toHaveLength(0);
    });
  });

  describe("processUserMessage", () => {
    it("generates message, sends email, and records delivery", async () => {
      mockFindMany.mockResolvedValue([]);
      mockCreate.mockResolvedValue({ id: "msg-1" });
      mockUpdate.mockResolvedValue({});

      const { processUserMessage } = await import("@/lib/scheduler");

      await processUserMessage({
        userId: "user-1",
        email: "alice@example.com",
        name: "Alice",
        topics: ["Confidence"],
        deliveryTime: "08:00",
      });

      expect(mockGenerateMessage).toHaveBeenCalled();
      expect(mockSendEmail).toHaveBeenCalled();
      expect(mockCreate).toHaveBeenCalled();
      expect(mockUpdate).toHaveBeenCalled();
    });

    it("marks message as failed when email fails", async () => {
      mockFindMany.mockResolvedValue([]);
      mockCreate.mockResolvedValue({ id: "msg-1" });
      mockUpdate.mockResolvedValue({});
      mockSendEmail.mockResolvedValueOnce({ success: false, error: "Email error" });

      const { processUserMessage } = await import("@/lib/scheduler");

      await processUserMessage({
        userId: "user-1",
        email: "alice@example.com",
        name: "Alice",
        topics: ["Confidence"],
        deliveryTime: "08:00",
      });

      const updateCall = mockUpdate.mock.calls[0][0];
      expect(updateCall.where.id).toBe("msg-1");
    });

    it("returns true only when the email was delivered", async () => {
      mockCreate.mockResolvedValue({ id: "msg-1" });
      mockUpdate.mockResolvedValue({});
      mockSendEmail.mockResolvedValueOnce({ success: false, error: "Email error" });

      const { processUserMessage } = await import("@/lib/scheduler");

      const delivered = await processUserMessage({
        userId: "user-1",
        email: "alice@example.com",
        name: "Alice",
        topics: ["Confidence"],
        deliveryTime: "08:00",
      });

      expect(delivered).toBe(false);
    });
  });

  describe("runDailyDelivery", () => {
    const user = {
      userId: "user-1",
      email: "alice@example.com",
      name: "Alice",
      topics: ["Confidence"],
      deliveryTime: "08:00",
    };

    beforeEach(() => {
      mockFindMany.mockResolvedValue([
        {
          ...user,
          topics: '["Confidence"]',
          user: { email: user.email, name: user.name, active: true },
        },
      ]);
      mockCreate.mockResolvedValue({ id: "msg-1" });
      mockUpdate.mockResolvedValue({});
      mockSendEmail.mockResolvedValue({ success: true, id: "email-1" });
    });

    it("skips a user who already received a message today", async () => {
      mockFindFirst.mockResolvedValueOnce({ id: "msg-yesterday-today" });

      const { runDailyDelivery } = await import("@/lib/scheduler");
      const result = await runDailyDelivery();

      expect(result).toEqual({ sent: 0, failed: 0 });
      expect(mockGenerateMessage).not.toHaveBeenCalled();
    });

    it("sends to a user who has not received a message today", async () => {
      const { runDailyDelivery } = await import("@/lib/scheduler");
      const result = await runDailyDelivery();

      expect(result).toEqual({ sent: 1, failed: 0 });
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
    });

    it("forces delivery even when a message was already sent today", async () => {
      mockFindFirst.mockResolvedValueOnce({ id: "msg-today" });

      const { runDailyDelivery } = await import("@/lib/scheduler");
      const result = await runDailyDelivery(true);

      expect(result).toEqual({ sent: 1, failed: 0 });
      expect(mockGenerateMessage).toHaveBeenCalledTimes(1);
    });

    it("sends no email and saves no message when generation fails", async () => {
      mockGenerateMessage.mockRejectedValueOnce(new Error("Gemini failed after 3 attempts"));

      const { runDailyDelivery } = await import("@/lib/scheduler");
      const result = await runDailyDelivery(true);

      expect(result).toEqual({ sent: 0, failed: 1 });
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockSendEmail).not.toHaveBeenCalled();
    });
  });
});
