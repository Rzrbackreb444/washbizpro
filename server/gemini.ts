/**
 * Gemini vision access for scan-to-weight.
 *
 * Set GEMINI_API_KEY (or GOOGLE_AI_API_KEY) — a Google AI Studio key.
 * GEMINI_MODEL optionally overrides the default model. When no key is
 * configured the scan endpoint returns an honest 503 — it never invents
 * a weight.
 */

export function getGeminiApiKey(): string | null {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || null;
}

export function isGeminiConfigured(): boolean {
  return !!getGeminiApiKey();
}

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

export const GEMINI_NOT_CONFIGURED_ERROR =
  "Scan-to-weight is not configured for this store yet (GEMINI_API_KEY is not set). Weigh the order on a scale instead.";

export interface WeightEstimateResult {
  estimatedWeightLb: number;
  confidenceNote: string;
}

/**
 * Ask Gemini to estimate the weight (pounds) of the laundry in a photo.
 * Returns null when the model response can't be parsed into a sane
 * number — callers must treat null as "no estimate", never guess.
 */
export async function estimateWeightFromPhoto(input: {
  imageBase64: string;
  mimeType: string;
  apiKey: string;
  model?: string;
  fetchFn?: typeof fetch;
}): Promise<WeightEstimateResult | null> {
  const model = input.model || GEMINI_MODEL;
  const doFetch = input.fetchFn || fetch;
  const prompt = [
    "You estimate the weight of laundry in a photo for a laundromat wash-and-fold service.",
    "Look at the bag(s) or pile of laundry shown. Standard reference points: a full 13-gallon kitchen trash bag of mixed laundry weighs roughly 12-18 lb; a standard laundry basket load is roughly 8-12 lb; a large 30-gallon bag is roughly 25-35 lb.",
    "Respond with ONLY a JSON object, no markdown, in this exact shape:",
    '{"estimatedWeightLb": <number>, "confidence": "<one short sentence about what you could and could not see>"}',
    "If the photo does not show laundry at all, respond {\"estimatedWeightLb\": 0, \"confidence\": \"No laundry visible in the photo.\"}",
  ].join("\n");

  const resp = await doFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${input.apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: input.mimeType, data: input.imageBase64 } },
            ],
          },
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 256 },
      }),
    }
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`Gemini request failed (${resp.status}): ${text.slice(0, 200)}`);
  }
  const data: any = await resp.json();
  const text: string =
    data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text || "").join("") || "";
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const weight = Number(parsed.estimatedWeightLb);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) return null;
  return {
    estimatedWeightLb: Math.round(weight * 100) / 100,
    confidenceNote: typeof parsed.confidence === "string" ? parsed.confidence : "",
  };
}
