import { GoogleGenAI, Type } from "@google/genai";
import type { Topic } from "@/types";

const MAX_MESSAGE_WORDS = 25;

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!client) {
    client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return client;
}

export interface GenerateMessageInput {
  topic: Topic;
  recentMessages: string[];
}

export interface GeneratedMessage {
  content: string;
  topic: Topic;
}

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

const FALLBACK_MESSAGES = [
  "I know you're tired. Rest if you need to, but don't leave the person you promised yourself you'd become. One deep breath, then one small step. 💫",
  "Every small honest step you take today is building a life your future self will thank you for. 🌱",
  "You have carried more than anyone can see. Give yourself real credit for how far you have come. 🌟",
  "One calm breath at a time, you are becoming someone your younger self would admire. 🌿",
  "Progress is measured in inches, and every single inch you make today genuinely counts. ✨",
  "You do not need to be perfect today. All you need is to be a little more kind to yourself. 🌼",
  "Quiet consistency is its own kind of courage. Show up softly, and let today unfold. ☀️",
  "Your harder today than yesterday is enough. Keep walking, even slow, in the direction you want. 💪",
];

// Picks a fallback that hasn't been sent recently, so even when the AI is
// unavailable or quota is exhausted the daily message stays fresh.
export function pickFallbackMessage(recentMessages: string[]): string {
  const available = FALLBACK_MESSAGES.filter(
    (fallback) => !isDuplicateMessage(fallback, recentMessages),
  );
  const pool = available.length > 0 ? available : FALLBACK_MESSAGES;
  return pool[Math.floor(Math.random() * pool.length)] ?? FALLBACK_MESSAGES[0];
}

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
  valid: boolean;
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
    return shorter > 0 && overlap / shorter >= 0.75;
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
      typeof (parsed as Record<string, unknown>).message === "string" &&
      typeof (parsed as Record<string, unknown>).valid === "boolean"
    ) {
      return {
        message: (parsed as Record<string, unknown>).message as string,
        valid: (parsed as Record<string, unknown>).valid as boolean,
      };
    }
  } catch {
    // not valid JSON — fall through
  }

  return null;
}

export async function generateMessage(input: GenerateMessageInput): Promise<GeneratedMessage> {
  const { topic, recentMessages } = input;

  const recentContext =
    recentMessages.length > 0
      ? `Recent messages to avoid repeating (must be clearly different in wording and idea):\n${recentMessages
          .map((m, i) => `${i + 1}. ${m}`)
          .join("\n")}`
      : "No recent messages.";

  const systemInstruction = `You are Sipra, a daily motivational message writer.

Voice: warm, wise, honest, direct, uplifting, and human — like the world's best life coaches and thinkers (e.g. Oprah Winfrey, Mel Robbins, Jay Shetty, Steven Bartlett, Tony Robbins, Brené Brown, James Clear, and similar). Do not imitate or quote them; use their style of clarity, compassion, and practical encouragement.

Rules:
- Output exactly 1-2 complete sentences, 10-25 words total.
- End with a period (full stop). No fragments, no trailing ellipses.
- Make it warm, direct, empowering, and easy to understand.
- Land one small, doable nudge.
- One optional emoji at the very end.
- No clichés ("crush it", "hustle hard", "you've got this", "level up", "boss up"), no preaching, no fear/guilt/shame.
- No medical, legal, financial, or political advice.
- Do not claim personal details about the user.
- Must be clearly different from recent messages.
- Return JSON only matching the schema.`;

  const prompt = `Topic: ${topic}

${recentContext}

Write one fresh daily motivational message for this topic.`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await getClient().models.generateContent({
        model: "gemini-3.6-flash",
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }],
          },
        ],
        config: {
          systemInstruction,
          maxOutputTokens: 250,
          temperature: 0.7,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              message: { type: Type.STRING },
              valid: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            },
            required: ["message", "valid", "reason"],
          },
        },
      });

      const rawText = response.text ?? "";
      const parsed = parseSipraPayload(rawText);
      if (!parsed) {
        console.warn(
          `Gemini attempt ${attempt + 1} returned unparseable payload:`,
          rawText.slice(0, 300),
        );
        continue;
      }

      const normalized = normalizeMessage(parsed.message);

      if (!parsed.valid) {
        console.warn(`Gemini attempt ${attempt + 1} marked message invalid: ${parsed.message}`);
        continue;
      }
      if (!normalized) {
        console.warn(`Gemini attempt ${attempt + 1} produced empty normalized message.`);
        continue;
      }
      if (!isCompleteSentence(normalized)) {
        console.warn(`Gemini attempt ${attempt + 1} failed sentence check: ${normalized}`);
        continue;
      }
      if (isDuplicateMessage(normalized, recentMessages)) {
        console.warn(`Gemini attempt ${attempt + 1} produced duplicate message: ${normalized}`);
        continue;
      }

      return { content: normalized, topic };
    } catch (e) {
      console.error(`Gemini attempt ${attempt + 1} failed:`, e);
      if (attempt < 2) {
        const delay =
          process.env.AI_RETRY_DELAY_MS !== undefined
            ? Number(process.env.AI_RETRY_DELAY_MS)
            : (attempt + 1) * 35000;
        await new Promise((r) => setTimeout(r, delay));
      }
      if (attempt === 2) {
        console.error("Gemini quota exhausted, using fallback message");
      }
    }
  }

  console.warn(`Gemini failed after 3 attempts for topic "${topic}", using fallback message`);
  return {
    content: normalizeMessage(pickFallbackMessage(recentMessages)),
    topic,
  };
}
