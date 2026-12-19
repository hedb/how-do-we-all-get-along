import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiClient } from '../src/game/openai-client.ts';
import { createWorld } from '../src/game/world.ts';
import { generateTarget } from '../src/target/targets.ts';
import { AGENT_TOOLS, createLimits, createLlmAgent } from '../src/game/llm-agent.ts';

// A fake OpenAI endpoint. No network calls are made.
function fakeFetch(handler) {
  const bodies = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push({ url, headers: init.headers, body });
    const reply = handler(body, bodies.length);
    return { ok: reply.status === undefined, status: reply.status ?? 200, text: async () => JSON.stringify(reply.body ?? reply) };
  };
  return { fetch, bodies };
}
const usage = { input_tokens: 100, output_tokens: 7, input_tokens_details: { cached_tokens: 60 } };

test('the OpenAI adapter translates requests and replies both ways', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: 'enc' };
  const { fetch, bodies } = fakeFetch(() => ({
    id: 'r1', model: 'gpt-x', usage,
    output: [reasoning, { type: 'message', content: [{ type: 'output_text', text: 'hello' }] },
      { type: 'function_call', call_id: 'c1', name: 'inspect', arguments: '{"guid":"g"}' }],
  }));
  const client = createOpenAiClient({ apiKey: 'k', fetch });
  const first = await client.messages.create({
    model: 'gpt-x', max_tokens: 4000, tools: AGENT_TOOLS,
    system: [{ type: 'text', text: 'email', cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'go', cache_control: { type: 'ephemeral' } }] }],
  });
  assert.equal(first.stop_reason, 'tool_use');
  assert.deepEqual(first.content.map((b) => b.type), ['thinking', 'text', 'tool_use']);
  assert.equal(first.content[0].thinking, 'think');
  assert.deepEqual(first.content[2], { type: 'tool_use', id: 'c1', name: 'inspect', input: { guid: 'g' } });
  assert.deepEqual(first.usage, { input_tokens: 40, cache_read_input_tokens: 60, cache_creation_input_tokens: 0, output_tokens: 7 });

  const sent = bodies[0].body;
  assert.equal(bodies[0].headers.authorization, 'Bearer k');
  assert.equal(sent.instructions, 'email');
  assert.equal(sent.store, false);
  assert.deepEqual(sent.input, [{ role: 'user', content: 'go' }]);
  assert.equal(sent.tools.length, AGENT_TOOLS.length);
  assert.equal(sent.tools[0].type, 'function');

  // The next request carries the reasoning item, the call, and its result in order.
  await client.messages.create({
    model: 'gpt-x', max_tokens: 4000, messages: [
      { role: 'user', content: [{ type: 'text', text: 'go' }] },
      { role: 'assistant', content: first.content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'bad', is_error: true }] },
    ],
  });
  assert.deepEqual(bodies[1].body.input.slice(1), [
    reasoning,
    { role: 'assistant', content: 'hello' },
    { type: 'function_call', call_id: 'c1', name: 'inspect', arguments: '{"guid":"g"}' },
    { type: 'function_call_output', call_id: 'c1', output: 'bad' },
  ]);
});

test('the OpenAI adapter reports truncation and errors, and drops summaries when refused', async () => {
  const cut = fakeFetch(() => ({ output: [], usage, incomplete_details: { reason: 'max_output_tokens' } }));
  const params = { model: 'gpt-x', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] };
  assert.equal((await createOpenAiClient({ apiKey: 'k', fetch: cut.fetch }).messages.create(params)).stop_reason, 'max_tokens');

  const failing = fakeFetch(() => ({ status: 401, body: { error: 'no' } }));
  await assert.rejects(createOpenAiClient({ apiKey: 'k', fetch: failing.fetch }).messages.create(params), /status 401/);

  const picky = fakeFetch((body) => (body.reasoning.summary
    ? { status: 400, body: { error: 'reasoning summary is not available' } }
    : { output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }], usage }));
  const client = createOpenAiClient({ apiKey: 'k', fetch: picky.fetch });
  assert.equal((await client.messages.create(params)).stop_reason, 'end_turn');
  await client.messages.create(params);
  assert.equal(picky.bodies.length, 3);
});

test('an agent runs a full turn through the OpenAI adapter', async () => {
  const world = createWorld({ target: await generateTarget({ seed: 'oa', maxWords: 40 }), agents: [{ id: 'agent-1', budget: 50_000 }, { id: 'agent-2', budget: 50_000 }], seed: 's' });
  const { fetch, bodies } = fakeFetch((body, n) => {
    if (n === 1) {
      const guid = JSON.parse(body.input[0].content).rootSentence.words[0].guid;
      return { usage, output: [{ type: 'function_call', call_id: 'c1', name: 'research', arguments: JSON.stringify({ guid }) }] };
    }
    return { usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }] };
  });
  const limits = createLimits();
  const agent = createLlmAgent({
    client: createOpenAiClient({ apiKey: 'k', fetch }), limits, model: 'gpt-x', agentId: 'agent-1',
    agents: world.agentIds, budget: 50_000, baseCost: 1000, wordCost: 200, maxRounds: 5,
  });
  await agent.strategy(world.api('agent-1'));
  assert.equal(world.summary().researches, 1);
  assert.equal(bodies[1].body.input.at(-1).type, 'function_call_output');
  assert.deepEqual([limits.calls, limits.cacheReadTokens, limits.inputTokens], [2, 120, 80]);
});
