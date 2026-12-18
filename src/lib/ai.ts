import { GoogleGenAI, Type } from "@google/genai";
import type { Topic } from "@/types";

const MAX_MESSAGE_WORDS = 25;
const PRIMARY_MODEL = "gemini-3.5-flash-lite";
const SECONDARY_MODEL = "gemini-2.5-flash";
const ATTEMPT_TIMEOUT_MS = 18_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;
const ATTEMPT_COUNT = 3;

export class GeminiApiKeyError extends Error {
  constructor() {
    super("Gemini API key is missing or invalid");
    this.name = "GeminiApiKeyError";
  }
}

export class GeminiGenerationError extends Error {
  constructor(topic: Topic) {
    super(`Gemini failed after ${ATTEMPT_COUNT} attempts for topic "${topic}"`);
    this.name = "GeminiGenerationError";
  }
}

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new GeminiApiKeyError();
    }
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

function isApiKeyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("API key not valid") || message.includes("API_KEY_INVALID");
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\b(?:429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|rate limit|aborted|ETIMEDOUT|ECONNRESET|fetch failed)\b/i.test(
    message,
  );
}

function retryDelayMs(): number {
  const configured = Number(process.env.AI_RETRY_DELAY_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_RETRY_DELAY_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GenerateMessageInput {
  topic: Topic;
  recentMessages: string[];
}

export interface GeneratedMessage {
  content: string;
  topic: Topic;
}

interface GenerationAttempt {
  model: string;
  structured: boolean;
}

const ATTEMPTS: GenerationAttempt[] = [
  { model: PRIMARY_MODEL, structured: true },
  { model: PRIMARY_MODEL, structured: false },
  { model: SECONDARY_MODEL, structured: false },
];

const SENTENCE_END = /[.!?]$/;

// If the message ends with a subordinating conjunction, preposition, or other
// connector, it is an unfinished fragment (e.g. "The work you do when.").
const FRAGMENT_END_WORDS = new Set([
  "the",
  "a",
  "an",
  "when",
  "how",
  "what",
  "why",
  "because",
  "if",
  "but",
  "and",
  "or",
  "that",
  "while",
  "before",
  "after",
  "until",
  "about",
  "with",
  "of",
  "for",
  "to",
  "so",
  "as",
  "than",
  "where",
  "who",
  "which",
  "then",
]);

export function isCompleteSentence(text: string): boolean {
  const trimmed = text.trim();

  if (!trimmed || !SENTENCE_END.test(trimmed)) {
    return false;
  }

  const words = trimmed.split(/\s+/).filter(Boolean);

  if (words.length < 3) {
    return false;
  }

  const lastWord = (words[words.length - 1] ?? "").replace(/[.!?]$/, "").toLowerCase();

  if (FRAGMENT_END_WORDS.has(lastWord)) {
    return false;
  }

  // Reject obvious bare noun phrases like "Your unique perspective." without a brittle
  // hardcoded verb allowlist that blocks valid imperatives ("Rise...", "Own...", "Embrace...").
  const normalizedWords = words.map((w) => w.toLowerCase().replace(/[^a-z']/g, ""));
  const clauseMarkers = new Set([
    "i",
    "you",
    "we",
    "they",
    "he",
    "she",
    "it",
    "this",
    "that",
    "there",
    "here",
    "who",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "am",
    "do",
    "does",
    "did",
    "have",
    "has",
    "had",
    "can",
    "could",
    "will",
    "would",
    "shall",
    "should",
    "may",
    "might",
    "must",
    "let",
    "lets",
    "let's",
  ]);

  if (normalizedWords.some((w) => clauseMarkers.has(w))) {
    return true;
  }

  const nounPhraseStarters = new Set([
    "your",
    "my",
    "our",
    "their",
    "his",
    "her",
    "its",
    "the",
    "a",
    "an",
    "this",
    "that",
    "these",
    "those",
    "every",
    "each",
    "another",
    "more",
    "less",
  ]);

  const first = normalizedWords[0] ?? "";
  if (!nounPhraseStarters.has(first)) {
    // Imperative/action-led sentence (e.g. "Rise and own your morning.").
    return true;
  }

  // Noun-phrase starter with no clause marker: accept only when there's a clear verb form.
  const commonPresentVerbs = new Set([
    "matters",
    "means",
    "makes",
    "takes",
    "gives",
    "keeps",
    "brings",
    "helps",
    "shows",
    "finds",
    "feels",
    "holds",
    "builds",
    "creates",
    "starts",
    "begins",
    "opens",
    "leads",
    "moves",
    "grows",
    "works",
    "wins",
    "stands",
    "turns",
    "lives",
    "loves",
    "deserves",
    "belongs",
    "shines",
    "changes",
    "becomes",
    "comes",
    "goes",
    "runs",
    "speaks",
    "tells",
    "reminds",
    "inspires",
    "proves",
    "marks",
    "sets",
    "needs",
    "wants",
    "knows",
    "sees",
    "puts",
    "gets",
    "lets",
  ]);

  return normalizedWords.slice(1).some((w) => /(?:ing|ed)$/.test(w) || commonPresentVerbs.has(w));
}

export function normalizeMessage(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const capped = words.length > MAX_MESSAGE_WORDS ? words.slice(0, MAX_MESSAGE_WORDS) : words;

  let text = capped.join(" ").trim();
  const sentenceEnd = Math.max(text.lastIndexOf("."), text.lastIndexOf("!"));

  if (sentenceEnd > 0) {
    text = text.slice(0, sentenceEnd + 1);
  } else if (text.length > 0 && !/[.!?]$/.test(text)) {
    text = `${text}.`;
  }
  return text;
}

interface SipraPayload {
  message: string;
}

function normalizedKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// True if the new message essentially repeats a recent one (same wording or
// largely overlapping), so we retry instead of mailing a duplicate.
export function isDuplicateMessage(message: string, recentMessages: string[]): boolean {
  const fresh = normalizedKey(message);
  if (!fresh) {
    return true;
  }

  const freshWords = fresh.split(" ");

  return recentMessages.some((recent) => {
    const key = normalizedKey(recent);
    if (!key) {
      return false;
    }
    if (key === fresh) {
      return true;
    }
    const recentWords = key.split(" ");
    const overlap = freshWords.filter((w) => recentWords.includes(w)).length;
    const shorter = Math.min(freshWords.length, recentWords.length);
    return shorter > 0 && overlap / shorter >= 0.85;
  });
}

function parseSipraPayload(raw: string | undefined | null): SipraPayload | null {
  if (!raw) {
    return null;
  }

  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  try {
    const parsed = JSON.parse(stripped) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as Record<string, unknown>).message === "string"
    ) {
      return {
        message: (parsed as Record<string, unknown>).message as string,
      };
    }
  } catch {
    // not valid JSON — fall through
  }

  return null;
}

function extractMessage(rawText: string, structured: boolean): string | null {
  if (structured) {
    return parseSipraPayload(rawText)?.message ?? null;
  }

  const message = parseSipraPayload(rawText)?.message ?? rawText.trim();
  return message || null;
}

export async function generateMessage(input: GenerateMessageInput): Promise<GeneratedMessage> {
  const { topic, recentMessages } = input;

  const recentContext =
    recentMessages.length > 0
      ? `Recent messages to avoid repeating (must be clearly different in wording and idea):\n${recentMessages
          .map((m, i) => `${i + 1}. ${m}`)
          .join("\n")}`
      : "No recent messages.";

  const baseSystemInstruction = `You are Sipra, a daily motivational message writer.

Voice: warm, wise, honest, direct, uplifting, and human — like the world's best life coaches and thinkers (e.g. Oprah Winfrey, Mel Robbins, Jay Shetty, Steven Bartlett, Tony Robbins, Brené Brown, James Clear, and similar). Do not imitate or quote them; use their style of clarity, compassion, and practical encouragement.

Rules:
- Output exactly 1-2 complete sentences, 10-25 words total.
- End with a period (full stop). No fragments, no trailing ellipses.
- Make it warm, direct, empowering, and easy to understand.
- Land one small, doable nudge.
- One optional emoji at the very end.
- No clichés ("crush it", "hustle hard", "you've got this", "level up", "boss up"), no preaching, no fear/guilt/shame.
- No medical, legal, financial, or political advice.
- Never make health, wellness, fitness, diet, or exercise the focus of the message.
- Do not claim personal details about the user.
- Must be clearly different from recent messages.`;

  const systemInstructionFor = (structured: boolean): string =>
    structured
      ? `${baseSystemInstruction}\n- Return JSON only matching the schema.`
      : `${baseSystemInstruction}\n- Return only the message text with no labels, quotes, or JSON.`;

  const basePrompt = `Topic: ${topic}

${recentContext}

Write one fresh daily motivational message for this topic.`;

  const promptFor = (structured: boolean): string =>
    structured ? basePrompt : `${basePrompt}\n\nReturn only the message text.`;

  for (let attempt = 0; attempt < ATTEMPTS.length; attempt++) {
    const { model, structured } = ATTEMPTS[attempt];

    try {
      const response = await getClient().models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [{ text: promptFor(structured) }],
          },
        ],
        config: {
          systemInstruction: systemInstructionFor(structured),
          // maxOutputTokens includes thinking tokens, so leave room for both
          // the reasoning and the short final message.
          maxOutputTokens: 2048,
          abortSignal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
          ...(structured
            ? {
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    message: { type: Type.STRING },
                  },
                  required: ["message"],
                },
              }
            : {}),
        },
      });

      const messageText = extractMessage(response.text ?? "", structured);
      if (!messageText) {
        console.warn(`Gemini attempt ${attempt + 1} (${model}) returned empty text.`);
        continue;
      }

      const normalized = normalizeMessage(messageText);

      if (!normalized) {
        console.warn(`Gemini attempt ${attempt + 1} (${model}) produced empty normalized message.`);
        continue;
      }
      if (!isCompleteSentence(normalized)) {
        console.warn(
          `Gemini attempt ${attempt + 1} (${model}) failed sentence check: ${normalized}`,
        );
        continue;
      }
      if (isDuplicateMessage(normalized, recentMessages)) {
        console.warn(`Gemini attempt ${attempt + 1} (${model}) produced duplicate: ${normalized}`);
        continue;
      }

      return { content: normalized, topic };
    } catch (e) {
      console.error(`Gemini attempt ${attempt + 1} failed (${model}):`, e);
      if (isApiKeyError(e)) {
        throw new GeminiApiKeyError();
      }
      if (attempt < ATTEMPTS.length - 1 && isRetryableError(e)) {
        await sleep(retryDelayMs());
      }
    }
  }

  throw new GeminiGenerationError(topic);
}
