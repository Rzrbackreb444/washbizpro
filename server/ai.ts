import OpenAI from "openai";

/**
 * Direct OpenAI access for the service-guy AI and diagnostics.
 *
 * Replaces the Replit AI Integrations env vars (AI_INTEGRATIONS_OPENAI_*)
 * the monolith depended on. Set OPENAI_API_KEY (and optionally
 * OPENAI_MODEL) in the environment. When no key is configured the AI
 * endpoints return an honest 503 — they never fake an answer.
 */

let client: OpenAI | null | undefined;

export function getOpenAI(): OpenAI | null {
  if (client === undefined) {
    const apiKey = process.env.OPENAI_API_KEY;
    client = apiKey ? new OpenAI({ apiKey }) : null;
  }
  return client;
}

export const AI_MODEL = process.env.OPENAI_MODEL || "gpt-4o";

export const AI_NOT_CONFIGURED_ERROR =
  "AI features are not configured for this store yet (OPENAI_API_KEY is not set).";
