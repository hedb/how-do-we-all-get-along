// One-time LLM target generation. Writes a JSON target that the server and
// demo can load with --target. The file is the only record of the text:
// rerunning with the same seed gives the same tree shape but new wording.
import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { generateTarget } from '../src/target/targets.ts';
import { fixtureSentences } from '../src/target/sentences.ts';
import { createLlmSentenceSource, LLM_MODEL, overusedWords } from '../src/target/llm-sentences.ts';
import { parseTarget, repeatedPhrases } from '../src/target/target-file.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    'max-words': { type: 'string' },
    'max-depth': { type: 'string' },
    'leaf-probability': { type: 'string' },
    'depth-bias': { type: 'string' },
    balance: { type: 'string' },
    noise: { type: 'string' },
  },
});
const seed = positionals[0];
if (!seed) {
  console.error('Usage: npm run generate -- <seed> [--out file] [--max-words 300] [--max-depth 6]\n'
    + '         [--leaf-probability 0.4] [--depth-bias 0.65] [--balance 0.25] [--noise 0.25]');
  process.exit(1);
}
const number = (name) => (values[name] === undefined ? undefined : Number(values[name]));
const out = values.out ?? `targets/${seed}.json`;

const { source, stats } = createLlmSentenceSource({
  client: new Anthropic(),
  fallback: fixtureSentences,
  onSentence: ({ nodeId, sentence, attempts, fallback }) => {
    const note = fallback ? ' [fixture fallback]' : attempts > 1 ? ` [${attempts} attempts]` : '';
    console.log(`${nodeId.padEnd(6)} ${sentence}${note}`);
  },
});

let target;
try {
  target = await generateTarget({
    seed,
    maxWords: number('max-words'),
    maxDepth: number('max-depth'),
    leafProbability: number('leaf-probability'),
    depthBias: number('depth-bias'),
    balance: number('balance'),
    relativeNoise: number('noise'),
    sentenceSource: source,
  });
} catch (error) {
  if (error instanceof Anthropic.AuthenticationError || /credentials|api key|apiKey/i.test(String(error))) {
    console.error('\nNo usable Anthropic credentials. Export ANTHROPIC_API_KEY, or install the ant CLI and run `ant auth login`.');
    process.exit(1);
  }
  throw error;
}

target.source = { kind: 'llm', model: LLM_MODEL, generatedAt: new Date().toISOString() };
parseTarget(target);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(target, null, 2)}\n`);

console.log(`\nWrote ${out}: ${target.totalWords} words, ${stats.sentences} sentences.`);
console.log(`API calls: ${stats.calls} (${stats.retries} retries), fixture fallbacks: ${stats.fallbacks}.`);
console.log(`Tokens: ${stats.inputTokens} input, ${stats.outputTokens} output.`);
const repeats = repeatedPhrases(target);
if (repeats.length === 0) console.log('No four-word phrase appears in three or more sentences.');
else {
  console.log('Four-word phrases found in three or more sentences:');
  for (const { phrase, count } of repeats.slice(0, 15)) console.log(`  ${count}x  ${phrase}`);
}
const words = overusedWords(target.nodes.filter((n) => n.childIds.length > 0).map((n) => n.sentence), 3).slice(0, 10);
console.log(words.length === 0 ? 'No content word appears in three or more sentences.'
  : `Content words in three or more sentences: ${words.map(({ word, count }) => `${word} (${count})`).join(', ')}`);
