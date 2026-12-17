// lib/ai-providers.ts
'use server';

import { createStreamableValue } from 'ai/rsc';

// ──────────────────────────────────────
// 📋 Types
// ──────────────────────────────────────
export type AIModel = 'openai/gpt-4o' | 'openai/gpt-4o-mini' | 'anthropic/claude-3-5-sonnet' | 'google/gemini-2.0-flash';

const ALLOWED_MODELS: ReadonlySet<AIModel> = new Set([
  'openai/gpt-4o',
  'openai/gpt-4o-mini',
  'anthropic/claude-3-5-sonnet',
  'google/gemini-2.0-flash',
]);

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface StreamResponse {
  text: string;
  done: boolean;
}

export interface ProviderConfig {
  apiKey: string;
  baseUrl?: string;
  defaultModel: string;
  models: AIModel[];
}

export interface ChatOptions {
  model?: AIModel;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
}

// ──────────────────────────────────────
// ⚙️ Provider Configurations
// ──────────────────────────────────────
const providers: Record<string, ProviderConfig> = {
  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: ['openai/gpt-4o', 'openai/gpt-4o-mini'],
  },
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'anthropic/claude-3-5-sonnet',
    models: ['anthropic/claude-3-5-sonnet'],
  },
  google: {
    apiKey: process.env.GOOGLE_GENERATIVE_AI_KEY || '',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'google/gemini-2.0-flash',
    models: ['google/gemini-2.0-flash'],
  },
};

// ──────────────────────────────────────
// 🔧 Internal Helpers
// ──────────────────────────────────────
function getModelDescriptor(model: AIModel): { provider: 'openai' | 'anthropic' | 'google'; modelId: string } {
  switch (model) {
    case 'openai/gpt-4o':
      return { provider: 'openai', modelId: 'gpt-4o' };
    case 'openai/gpt-4o-mini':
      return { provider: 'openai', modelId: 'gpt-4o-mini' };
    case 'anthropic/claude-3-5-sonnet':
      return { provider: 'anthropic', modelId: 'claude-3-5-sonnet' };
    case 'google/gemini-2.0-flash':
      return { provider: 'google', modelId: 'gemini-2.0-flash' };
  }
}

function assertValidModel(model: string): asserts model is AIModel {
  if (!ALLOWED_MODELS.has(model as AIModel)) {
    throw new Error(`Unsupported model: ${model}`);
  }
}

function getProvider(model: AIModel): ProviderConfig {
  const { provider } = parseModelString(model);
  const config = providers[provider];
  if (!config) throw new Error(`Unknown provider: ${provider}`);
  if (!config.apiKey) throw new Error(`Missing API key for provider: ${provider}`);
  return config;
}

// ──────────────────────────────────────
// 📤 Public API — List Models
// ──────────────────────────────────────
export function getAvailableModels(): AIModel[] {
  const available: AIModel[] = [];
  for (const [name, config] of Object.entries(providers)) {
    if (config.apiKey) available.push(...config.models);
  }
  return available;
}

export function getDefaultModel(): AIModel {
  for (const config of Object.values(providers)) {
    if (config.apiKey) return config.defaultModel;
  }
  throw new Error('No AI provider configured. Check your environment variables.');
}

// ──────────────────────────────────────
// 🚀 Core — Non-Streaming Chat
// ──────────────────────────────────────
export async function chatComplete(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<string> {
  const selectedModel = options.model ?? getDefaultModel();
  assertValidModel(selectedModel);
  const model: AIModel = selectedModel;
  const temperature = options.temperature ?? 0.7;
  const maxTokens = options.maxTokens ?? 1024;

  const config = getProvider(model);
  const { provider, modelId } = parseModelString(model);

  if (provider === 'openai') {
    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        messages,
        temperature,
        max_tokens: maxTokens,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'OpenAI API error');
    return data.choices[0].message.content;
  }

  if (provider === 'anthropic') {
    const systemMsg = messages.find(m => m.role === 'system')?.content;
    const userMsgs = messages.filter(m => m.role !== 'system');
    const res = await fetch(`${config.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        system: systemMsg,
        messages: userMsgs.map(m => ({ role: m.role, content: m.content })),
        temperature,
        max_tokens: maxTokens,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Anthropic API error');
    return data.content[0].text;
  }

  if (provider === 'google') {
    const contents = messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
    const res = await fetch(`${config.baseUrl}/models/${modelId}:generateContent?key=${config.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents,
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Google API error');
    return data.candidates[0].content.parts[0].text;
  }

  throw new Error(`Provider ${provider} not implemented`);
}

// ──────────────────────────────────────
// ⚡ Streaming Chat (Recommended!)
// ──────────────────────────────────────
export async function* chatStream(
  messages: ChatMessage[],
  options: ChatOptions = {},
): AsyncGenerator<StreamResponse, void, unknown> {
  const model = options.model || getDefaultModel();
  assertValidModel(model);
  const temperature = options.temperature ?? 0.7;
  const maxTokens = options.maxTokens ?? 1024;

  const config = getProvider(model);
  const { provider, modelId } = getModelDescriptor(model);

  let url: string, body: any, headers: Record<string, string>;

  if (provider === 'openai') {
    const endpoint = new URL('/v1/chat/completions', 'https://api.openai.com');
    url = endpoint.toString();
    headers = {
      'Authorization': `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    };
    body = { model: modelId, messages, temperature, max_tokens: maxTokens, stream: true };
  } else if (provider === 'anthropic') {
    const endpoint = new URL('/v1/messages', 'https://api.anthropic.com');
    url = endpoint.toString();
    headers = {
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    };
    const systemMsg = messages.find(m => m.role === 'system')?.content;
    const userMsgs = messages.filter(m => m.role !== 'system');
    body = {
      model: modelId,
      system: systemMsg,
      messages: userMsgs,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    };
  } else if (provider === 'google') {
    const endpoint = new URL('/v1beta/', 'https://generativelanguage.googleapis.com');
    endpoint.pathname += `models/${encodeURIComponent(modelId)}:streamGenerateContent`;
    endpoint.searchParams.set('key', config.apiKey);
    endpoint.searchParams.set('alt', 'sse');
    url = endpoint.toString();
    headers = { 'Content-Type': 'application/json' };
    body = {
      contents: messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: { temperature, maxOutputTokens: maxTokens },
    };
  } else {
    throw new Error(`Provider ${provider} not supported for streaming`);
  }

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  if (!res.body) throw new Error('No response body');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value);
      const lines = chunk.split('\n').filter(line => line.trim() !== '');

      for (const line of lines) {
        try {
          if (provider === 'openai' && line.startsWith('data: ')) {
            if (line === 'data: [DONE]') continue;
            const data = JSON.parse(line.slice(6));
            const text = data.choices?.[0]?.delta?.content || '';
            if (text) yield { text, done: false };
          } else if (provider === 'anthropic') {
            if (line.startsWith('event:')) continue;
            if (line.startsWith('data: ')) {
              const data = JSON.parse(line.slice(6));
              if (data.type === 'content_block_delta') {
                yield { text: data.delta.text, done: false };
              }
            }
          } else if (provider === 'google') {
            if (line.startsWith('data: ')) {
              const data = JSON.parse(line.slice(6));
              const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
              if (text) yield { text, done: false };
            }
          }
        } catch {
          // Skip malformed lines silently
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  yield { text: '', done: true };
}
