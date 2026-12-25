/**
 * The AI coworkers. Each job has a preferred provider and falls back to the next one that has a key.
 * Gemini leads because it is the cheapest; the others help where they are set up.
 */

export type Provider = "gemini" | "openai" | "anthropic" | "xai";
export type Role = "researcher" | "writer" | "editor" | "seo";

export const ROLES: Record<Role, { job: string; order: Provider[] }> = {
  researcher: { job: "Reads the market and lists what people ask", order: ["gemini", "xai", "openai", "anthropic"] },
  writer: { job: "Writes the first draft from your store facts", order: ["gemini", "anthropic", "openai", "xai"] },
  editor: { job: "Cuts filler and flags claims you cannot back up", order: ["anthropic", "openai", "gemini", "xai"] },
  seo: { job: "Writes titles, descriptions and addresses", order: ["gemini", "openai", "anthropic", "xai"] },
};

export const PROVIDER_LABEL: Record<Provider, string> = { gemini: "Gemini", openai: "GPT", anthropic: "Claude", xai: "Grok" };

type Env = Record<string, string | undefined>;

const keyFor = (p: Provider, env: Env) =>
  p === "gemini"
    ? env.GEMINI_API_KEY || env.GOOGLE_AI_API_KEY
    : p === "openai"
      ? env.OPENAI_API_KEY
      : p === "anthropic"
        ? env.ANTHROPIC_API_KEY
        : env.XAI_API_KEY;

export function modelFor(p: Provider, role: Role, env: Env): string {
  if (p === "gemini") return (role === "writer" ? env.GEMINI_WRITER_MODEL : env.GEMINI_MODEL) || (role === "writer" ? "gemini-3.8-flash" : "gemini-3.5-flash-lite");
  if (p === "openai") return env.OPENAI_MODEL || "gpt-4o";
  if (p === "anthropic") return env.ANTHROPIC_MODEL || "claude-sonnet-5-6";
  return env.XAI_MODEL || "grok-4.7";
}

export function teamStatus(env: Env = process.env) {
  return (Object.keys(ROLES) as Role[]).map((role) => {
    const provider = ROLES[role].order.find((p) => !!keyFor(p, env)) || null;
    return { role, job: ROLES[role].job, provider: provider ? PROVIDER_LABEL[provider] : null };
  });
}

export interface AiAnswer {
  text: string;
  provider: string;
  sources: Array<{ title: string; url: string }>;
}

async function call(p: Provider, role: Role, system: string, user: string, env: Env, doFetch: typeof fetch): Promise<AiAnswer> {
  const model = modelFor(p, role, env);
  const key = keyFor(p, env)!;
  const post = async (url: string, headers: Record<string, string>, body: unknown) => {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`${PROVIDER_LABEL[p]} answered ${res.status}`);
    return (await res.json()) as any;
  };
  const done = (text: unknown, sources: AiAnswer["sources"] = []): AiAnswer => {
    if (typeof text !== "string" || !text.trim()) throw new Error(`${PROVIDER_LABEL[p]} sent an empty answer`);
    return { text, provider: PROVIDER_LABEL[p], sources };
  };

  if (p === "gemini") {
    const data = await post(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      { "x-goog-api-key": key },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        // Research looks things up on Google, so it can name its sources.
        ...(role === "researcher" ? { tools: [{ google_search: {} }] } : {}),
      }
    );
    const candidate = data.candidates?.[0];
    const sources = (candidate?.groundingMetadata?.groundingChunks || [])
      .map((c: any) => ({ title: String(c.web?.title || ""), url: String(c.web?.uri || "") }))
      .filter((s: any) => s.url.startsWith("https://"))
      .slice(0, 8);
    return done((candidate?.content?.parts || []).map((x: any) => x.text || "").join(""), sources);
  }
  if (p === "anthropic") {
    const data = await post(
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": key, "anthropic-version": "2023-06-01" },
      { model, max_tokens: 4096, system, messages: [{ role: "user", content: user }] }
    );
    return done((data.content || []).map((x: any) => x.text || "").join(""));
  }
  const data = await post(
    p === "openai" ? "https://api.openai.com/v1/chat/completions" : "https://api.x.ai/v1/chat/completions",
    { Authorization: `Bearer ${key}` },
    { model, messages: [{ role: "system", content: system }, { role: "user", content: user }] }
  );
  return done(data.choices?.[0]?.message?.content);
}

export class NoAiKey extends Error {
  constructor() {
    super("No AI key is set. Add GEMINI_API_KEY (or OpenAI, Anthropic or xAI) to use the AI team.");
  }
}

/** Ask the coworker for a job. If its provider fails, the next one with a key takes over. */
export async function askTeam(role: Role, system: string, user: string, env: Env = process.env, doFetch: typeof fetch = fetch): Promise<AiAnswer> {
  const ready = ROLES[role].order.filter((p) => !!keyFor(p, env));
  if (!ready.length) throw new NoAiKey();
  let last: unknown;
  for (const p of ready) {
    try {
      return await call(p, role, system, user, env, doFetch);
    } catch (error) {
      last = error;
      console.error(`AI ${role} via ${p} failed:`, (error as Error).message);
    }
  }
  throw last;
}

/** Models often wrap JSON in prose or fences; take the outermost object. */
export function readJson(text: string): any | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
