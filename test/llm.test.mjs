import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTarget } from '../src/target/targets.ts';
import { fixtureSentences, wordsIn } from '../src/target/sentences.ts';
import { createLlmSentenceSource, checkSentence } from '../src/target/llm-sentences.ts';
import { parseTarget, repeatedPhrases } from '../src/target/target-file.ts';
import { startServer } from '../src/target/server.ts';

const reply = (text, stop_reason = 'end_turn') => ({
  content: [{ type: 'text', text }], stop_reason, usage: { input_tokens: 10, output_tokens: 5 },
});

// Answers each prompt with a sentence of the requested length, built from
// unique filler words, so the tree shape follows the seed exactly.
function obedientClient() {
  let counter = 0;
  const requests = [];
  return {
    requests,
    messages: {
      async create(params) {
        requests.push(params);
        const text = params.messages[0].content;
        const total = Number(text.match(/exactly (\d+) words/)[1]);
        const anchor = text.match(/begins with the word "([^"]+)"/)?.[1];
        const words = anchor ? [anchor] : [];
        while (words.length < total) words.push(`word${counter++}`);
        return reply(`${words.join(' ')}.`);
      },
    },
  };
}

function scriptedClient(texts) {
  const calls = [];
  return {
    calls,
    messages: { async create(params) { calls.push(params); return texts.shift() ?? reply('no.'); } },
  };
}

const request = (anchor, maxNewWords = 50) => ({ nodeId: 'n1', anchor, maxNewWords, random: () => 0.5 });

test('checkSentence keeps the anchor exact, strips quotes, and enforces length', () => {
  assert.deepEqual(checkSentence('"After the rain we left."', 'after', 4, 50), { sentence: 'after the rain we left.' });
  assert.match(checkSentence('Before the rain we left.', 'after', 4, 50).problem, /begin with/);
  assert.match(checkSentence('after: the rain we left.', 'after', 4, 50).problem, /label/);
  assert.match(checkSentence('after we left.', 'after', 8, 50).problem, /write exactly 9/);
  assert.match(checkSentence('after the rain we left.', 'after', 4, 3).problem, /words/);
  assert.match(checkSentence('after the rain.\nSecond line.', 'after', 4, 50).problem, /line/);
});

test('the LLM source uses Haiku at low effort and returns a validated sentence', async () => {
  const client = obedientClient();
  const { source, stats } = createLlmSentenceSource({ client, fallback: fixtureSentences });
  const sentence = await source(request('Trade'));
  assert.equal(wordsIn(sentence)[0], 'Trade');
  assert.equal(client.requests[0].model, 'claude-haiku-5-5');
  assert.deepEqual(client.requests[0].output_config, { effort: 'low' });
  assert.equal('temperature' in client.requests[0], false);
  assert.deepEqual({ calls: stats.calls, retries: stats.retries, fallbacks: stats.fallbacks }, { calls: 1, retries: 0, fallbacks: 0 });
});

test('later prompts list overused content words, without stopwords or the anchor', async () => {
  const client = scriptedClient([
    reply('Bread rises slowly in the warm oven every single morning.'),
    reply('bread cools near the oven on quiet mornings.'),
    reply('oven glows red while the bakers rest tonight.'),
  ]);
  const { source } = createLlmSentenceSource({ client, fallback: fixtureSentences });
  await source(request(null));
  assert.doesNotMatch(client.calls[0].messages[0].content, /avoid them/);
  await source(request('bread'));
  await source(request('oven'));
  assert.equal(client.calls.length, 3, 'each scripted sentence should pass validation');
  const third = client.calls[2].messages[0].content;
  assert.match(third, /avoid them: bread\./);
  assert.doesNotMatch(third, /avoid them:[^.]*\b(oven|the)\b/);
  assert.match(third, /any sense or as any part of speech/);
});

test('a rejected sentence is retried with feedback, then falls back to fixtures', async () => {
  const retry = scriptedClient([reply('Wrong start here.'), reply('after the rain we left early today.')]);
  const first = createLlmSentenceSource({ client: retry, fallback: fixtureSentences });
  const random = () => 0.5;
  const sentence = await first.source({ nodeId: 'n1', anchor: 'after', maxNewWords: 50, random });
  assert.ok(sentence.startsWith('after '));
  assert.equal(retry.calls.length, 2);
  assert.match(retry.calls[1].messages.at(-1).content, /must begin with the word "after"/);
  assert.equal(first.stats.retries, 1);

  const failing = scriptedClient([reply('Nope.'), reply('Nope.'), reply('Nope.')]);
  const second = createLlmSentenceSource({ client: failing, fallback: () => 'after fallback.' });
  assert.equal(await second.source(request('after')), 'after fallback.');
  assert.equal(second.stats.fallbacks, 1);
  assert.equal(failing.calls.length, 3);

  const refusing = scriptedClient([reply('', 'refusal')]);
  const third = createLlmSentenceSource({ client: refusing, fallback: () => 'after fallback.' });
  assert.equal(await third.source(request('after')), 'after fallback.');
  assert.equal(refusing.calls.length, 1);
});

test('LLM targets keep the seeded shape and pass file validation', async () => {
  const options = { seed: 'llm-shape', maxWords: 120 };
  const a = await generateTarget({ ...options, sentenceSource: createLlmSentenceSource({ client: obedientClient(), fallback: fixtureSentences }).source });
  const b = await generateTarget({ ...options, sentenceSource: createLlmSentenceSource({ client: obedientClient(), fallback: fixtureSentences }).source });
  const shape = (t) => t.nodes.map((n) => [n.id, n.childIds.length]);
  assert.deepEqual(shape(a), shape(b));
  assert.equal(parseTarget(structuredClone(a)).totalWords, a.totalWords);
});

test('parseTarget rejects inconsistent files and defaults a missing balance', async () => {
  const target = await generateTarget({ seed: 'file-check', maxWords: 80 });
  const old = structuredClone(target);
  delete old.config.balance;
  assert.equal(parseTarget(old).config.balance, 0);
  const wrongCount = structuredClone(target);
  wrongCount.nodes[1].subtreeWords += 1;
  assert.throws(() => parseTarget(wrongCount), /Subtree count/);
  const wrongText = structuredClone(target);
  const parent = wrongText.nodes.find((n) => n.anchor !== null && n.childIds.length > 0);
  parent.sentence = `${parent.anchor} changed.`;
  assert.throws(() => parseTarget(wrongText), /do not match/);
  assert.throws(() => parseTarget({ version: 2 }), /version 1/);
});

test('repeatedPhrases finds phrases shared across sentences', async () => {
  const target = await generateTarget({ seed: 'repeats', maxWords: 300, leafProbability: 0.1 });
  const phrases = repeatedPhrases(target, 4, 3);
  for (const { phrase, count } of phrases) {
    assert.ok(count >= 3);
    assert.equal(target.nodes.filter((n) => wordsIn(n.sentence).join(' ').toLowerCase().includes(phrase)).length >= 3, true);
  }
});

test('the server can start with a saved target', async () => {
  const target = await generateTarget({ seed: 'saved', maxWords: 50 });
  const server = await startServer(0, target);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const truth = await (await fetch(`${base}/api/observer`)).json();
    assert.deepEqual(truth, JSON.parse(JSON.stringify(target)));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
