// Minimal OpenAI-compatible chat client (works for Nosana and Qwen Cloud).
// No SDK dependency — just fetch — so it is easy to point at any endpoint.

import type { ProviderConfig } from '../config.ts';

export type ChatText = { type: 'text'; text: string };
export type ChatImage = { type: 'image_url'; image_url: { url: string } };
export type ChatContent = string | Array<ChatText | ChatImage>;
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: ChatContent };

export async function chat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; timeoutMs?: number } = {},
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    const res = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 512,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`${provider.model} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}

/** Pull the first JSON object/array out of a model reply that may wrap it in prose or fences. */
export function extractJson<T>(text: string): T | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start === -1) return null;
  for (let end = candidate.length; end > start; end--) {
    const slice = candidate.slice(start, end);
    if (!/[\]}]$/.test(slice.trim())) continue;
    try {
      return JSON.parse(slice.trim()) as T;
    } catch {
      /* keep shrinking */
    }
  }
  return null;
}
