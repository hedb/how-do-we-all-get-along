import Anthropic from '@anthropic-ai/sdk';
import type { Random } from './random.ts';
import { wordsIn } from './sentences.ts';
import type { SentenceRequest, SentenceSource } from './sentences.ts';

export const LLM_MODEL = 'claude-haiku-5-5';
const MAX_ATTEMPTS = 3;
// Allowed difference between the requested and returned word count.
const LENGTH_TOLERANCE = 2;

// Common words that are not worth steering away from when they repeat.
const STOPWORDS = new Set(('a an the and or but if of to in on at by for from with without into onto over '
  + 'under up down out off as is are was were be been being has have had do does did will would can could '
  + 'should may might must it its this that these those i you he she we they me him her us them my your his '
  + 'our their there here then than so not no all every each some any while when where who what which '
  + 'after before again very just too also').split(' '));
const AVOID_LIST_SIZE = 15;

/** Content words that appear in at least `min` sentences, most frequent first. */
export function overusedWords(sentences: Iterable<string>, min = 2): { word: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const sentence of sentences) {
    for (const word of new Set(wordsIn(sentence).map((w) => w.toLowerCase()))) {
      if (!STOPWORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts].filter(([, count]) => count >= min)
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
}

/** The subset of the Anthropic client this source uses, so tests can inject a fake. */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
}

export interface LlmStats {
  sentences: number;
  calls: number;
  retries: number;
  fallbacks: number;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmSourceOptions {
  client: MessagesClient;
  fallback: SentenceSource;
  model?: string;
  onSentence?: (event: { nodeId: string; sentence: string; attempts: number; fallback: boolean }) => void;
}

/**
 * Number of new words for a node, drawn from the node's seeded content stream.
 * The seed controls branching; the LLM only supplies the words.
 */
export function requestedNewWords(request: SentenceRequest, random: Random): number {
  const wanted = request.anchor === null
    ? 6 + Math.floor(random() * 9) // root: 6-14 words
    : random() < 0.1 ? 1 : 3 + Math.floor(random() * 8); // child: 1, or 3-10 new words
  return Math.max(1, Math.min(wanted, request.maxNewWords));
}

function prompt(anchor: string | null, totalWords: number, avoid: string[]): string {
  const lines = anchor === null
    ? [`Write one natural English sentence of exactly ${totalWords} words.`]
    : [
      `Write one natural English sentence of exactly ${totalWords} words that begins with the word "${anchor}".`,
      `You may use "${anchor}" in any sense or as any part of speech, as long as the sentence is grammatical and reads naturally.`,
    ];
  if (avoid.length > 0) lines.push(`Other sentences already use these words often, so avoid them: ${avoid.join(', ')}.`);
  lines.push(
    'Avoid digits and hyphenated words. Do not use quotation marks, lists, or labels.',
    'Count the words before you reply. Reply with the sentence only.',
  );
  return lines.join(' ');
}

/** Returns the cleaned sentence, or a reason it was rejected. */
export function checkSentence(
  raw: string, anchor: string | null, newWords: number, maxNewWords: number,
): { sentence: string } | { problem: string } {
  let sentence = raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (sentence.includes('\n')) return { problem: 'It contained more than one line.' };
  const words = wordsIn(sentence);
  if (anchor !== null) {
    if (words[0]?.toLowerCase() !== anchor.toLowerCase() || !sentence.toLowerCase().startsWith(anchor.toLowerCase())) {
      return { problem: `It must begin with the word "${anchor}".` };
    }
    // Keep the anchor's exact spelling and case; display code capitalizes if needed.
    sentence = anchor + sentence.slice(anchor.length);
    if (/^\s*:/.test(sentence.slice(anchor.length))) return { problem: 'It must not use a label or colon after the first word.' };
  }
  const count = anchor === null ? words.length : words.length - 1;
  const total = anchor === null ? newWords : newWords + 1;
  if (count < 1 || count > maxNewWords || Math.abs(count - newWords) > LENGTH_TOLERANCE) {
    return { problem: `It had ${words.length} words; write exactly ${total}.` };
  }
  return { sentence };
}

export function createLlmSentenceSource(options: LlmSourceOptions): { source: SentenceSource; stats: LlmStats } {
  const model = options.model ?? LLM_MODEL;
  const stats: LlmStats = { sentences: 0, calls: 0, retries: 0, fallbacks: 0, inputTokens: 0, outputTokens: 0 };
  // Accepted sentences so far. Each call is still independent: it sees only
  // a list of overused words, never other sentences or the tree.
  const written: string[] = [];

  const source: SentenceSource = async (request) => {
    const { anchor, maxNewWords, random } = request;
    const newWords = requestedNewWords(request, random);
    const totalWords = anchor === null ? newWords : newWords + 1;
    const avoid = overusedWords(written).map(({ word }) => word)
      .filter((word) => word !== anchor?.toLowerCase()).slice(0, AVOID_LIST_SIZE);
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: prompt(anchor, totalWords, avoid) }];
    stats.sentences++;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) stats.retries++;
      stats.calls++;
      const response = await options.client.messages.create({
        model,
        max_tokens: 2000,
        output_config: { effort: 'low' },
        messages,
      });
      stats.inputTokens += response.usage.input_tokens;
      stats.outputTokens += response.usage.output_tokens;
      const text = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      const result = response.stop_reason === 'refusal'
        ? { problem: 'The request was declined.' }
        : checkSentence(text, anchor, newWords, maxNewWords);
      if ('sentence' in result) {
        written.push(result.sentence);
        options.onSentence?.({ nodeId: request.nodeId, sentence: result.sentence, attempts: attempt, fallback: false });
        return result.sentence;
      }
      if (response.stop_reason === 'refusal') break;
      messages.push({ role: 'assistant', content: text || '(empty)' });
      messages.push({ role: 'user', content: `${result.problem} Reply with the corrected sentence only.` });
    }

    stats.fallbacks++;
    const sentence = await options.fallback(request);
    options.onSentence?.({ nodeId: request.nodeId, sentence, attempts: MAX_ATTEMPTS, fallback: true });
    return sentence;
  };

  return { source, stats };
}
