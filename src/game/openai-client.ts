import type Anthropic from '@anthropic-ai/sdk';
import type { MessagesClient } from '../target/llm-sentences.ts';

// Runs the agent harness on OpenAI models. The harness keeps its transcript
// in Anthropic message format; this adapter translates each request to the
// OpenAI Responses API and translates the reply back. Nothing is stored on
// OpenAI's side, so the whole conversation is sent every call.

type Json = Record<string, unknown>;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>;
}>;

export interface OpenAiClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: FetchLike;
  /** Reasoning models spend output tokens on reasoning, so the floor is higher than for Claude. */
  minOutputTokens?: number;
  /** Reasoning effort sent with every request. */
  reasoningEffort?: string;
}

/** A thinking block that also carries the OpenAI reasoning item it came from. */
interface CarriedThinking { type: 'thinking'; thinking: string; signature: string; openai: Json }

function toInput(messages: Anthropic.MessageParam[]): Json[] {
  const input: Json[] = [];
  for (const message of messages) {
    const blocks = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content } as Anthropic.TextBlockParam]
      : message.content;
    for (const block of blocks) {
      if (block.type === 'text') {
        input.push({ role: message.role, content: block.text });
      } else if (block.type === 'thinking') {
        // Reasoning items go back unchanged, in their original position.
        const carried = (block as unknown as CarriedThinking).openai;
        if (carried) input.push(carried);
      } else if (block.type === 'tool_use') {
        input.push({ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) });
      } else if (block.type === 'tool_result') {
        const output = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
        input.push({ type: 'function_call_output', call_id: block.tool_use_id, output });
      }
    }
  }
  return input;
}

function parseArguments(text: unknown): Json {
  try { return JSON.parse(String(text || '{}')) as Json; } catch { return {}; }
}

export function createOpenAiClient(options: OpenAiClientOptions = {}): MessagesClient {
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set.');
  const baseUrl = options.baseUrl ?? 'https://api.openai.com/v1';
  const send = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const minOutput = options.minOutputTokens ?? 16_000;
  // Some accounts may not request reasoning summaries. After one such error, stop asking.
  let summaries = true;
  const effort = options.reasoningEffort ?? 'medium';

  async function request(body: Json): Promise<Json> {
    const response = await send(`${baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`OpenAI request failed with status ${response.status}: ${text.slice(0, 500)}`);
    return JSON.parse(text) as Json;
  }

  return {
    messages: {
      async create(params) {
        const system = typeof params.system === 'string'
          ? params.system
          : (params.system ?? []).map((block) => block.text).join('\n');
        const body = (withSummary: boolean): Json => ({
          model: params.model,
          instructions: system,
          input: toInput(params.messages),
          tools: (params.tools ?? []).map((tool) => {
            const t = tool as Anthropic.Tool;
            return { type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false };
          }),
          max_output_tokens: Math.max(params.max_tokens, minOutput),
          store: false,
          include: ['reasoning.encrypted_content'],
          // Without an effort setting some models do not reason at all.
          reasoning: withSummary ? { effort, summary: 'auto' } : { effort },
        });
        let data: Json;
        try {
          data = await request(body(summaries));
        } catch (error) {
          if (!summaries || !/summary/i.test((error as Error).message)) throw error;
          summaries = false;
          data = await request(body(false));
        }

        const content: unknown[] = [];
        let calls = 0;
        for (const item of (data.output ?? []) as Json[]) {
          if (item.type === 'reasoning') {
            const thinking = ((item.summary ?? []) as Json[]).map((part) => String(part.text ?? '')).join('\n');
            content.push({ type: 'thinking', thinking, signature: '', openai: item } satisfies CarriedThinking);
          } else if (item.type === 'message') {
            for (const part of (item.content ?? []) as Json[]) {
              if (part.type === 'output_text') content.push({ type: 'text', text: String(part.text ?? '') });
              else if (part.type === 'refusal') content.push({ type: 'text', text: String(part.refusal ?? '') });
            }
          } else if (item.type === 'function_call') {
            calls++;
            content.push({ type: 'tool_use', id: String(item.call_id), name: String(item.name), input: parseArguments(item.arguments) });
          }
        }
        const incomplete = (data.incomplete_details as Json | null)?.reason;
        const stop = incomplete === 'max_output_tokens' ? 'max_tokens' : calls > 0 ? 'tool_use' : 'end_turn';
        const usage = (data.usage ?? {}) as Json;
        const cached = Number((usage.input_tokens_details as Json | undefined)?.cached_tokens ?? 0);
        return {
          id: String(data.id ?? ''), type: 'message', role: 'assistant', model: String(data.model ?? params.model),
          content, stop_reason: stop, stop_sequence: null,
          usage: {
            input_tokens: Number(usage.input_tokens ?? 0) - cached,
            cache_read_input_tokens: cached,
            cache_creation_input_tokens: 0,
            output_tokens: Number(usage.output_tokens ?? 0),
          },
        } as unknown as Anthropic.Message;
      },
    },
  };
}
