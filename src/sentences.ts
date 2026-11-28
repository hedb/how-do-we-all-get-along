import type { Random } from './random.ts';

export interface SentenceRequest {
  nodeId: string;
  anchor: string | null;
  maxNewWords: number;
  random: Random;
}

/** Return a sentence beginning with anchor, or any sentence for the root. */
export type SentenceSource = (request: SentenceRequest) => string | Promise<string>;

export function wordsIn(text: string): string[] {
  return text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’\-]*/gu) ?? [];
}

// Offline fixtures span topics and lengths; they are not researched facts.
const sentences = [
  'Purple foxes trade moonlit secrets.',
  'The printer is jammed again.',
  'Trade secrets caused a dispute between two former business partners.',
  'Why did the committee reject the second proposal?',
  'Seven customers requested refunds before lunch.',
  'Please close the window.',
  'A triangle has three sides.',
  'Nobody remembered which account owned the backup files.',
  'The recipe calls for flour, salt, water, and a little patience.',
  'Sales fell.',
  'An engineer proposed replacing the queue with a small table.',
  'Do we really need another meeting about parking?',
  'The defendant disputed every figure in the report.',
  'Tickets expire tomorrow.',
  'Under the old rules, the final bidder could withdraw without paying a fee.',
  'Children argued over the last biscuit while their parents looked for the car keys.',
  'Four experiments failed before anyone checked the battery.',
  'The password was changed after the contractor left.',
  'Is this seat taken?',
  'A bus arrived early and departed empty.',
  'Interest accumulated faster than the borrower expected.',
  'The referee stopped play because a dog had stolen the ball.',
  'Some entries contain nothing useful.',
  'Entries in the register were removed after the audit.',
  'Entries require verification.',
  'Entries disagree.',
  'We counted twice.',
  'Stop.',
  'Continue.',
];

/** Offline fixture source; swap this for an LLM-backed source later. */
export const fixtureSentences: SentenceSource = ({ anchor, maxNewWords, random }) => {
  if (anchor !== null) {
    const matching = sentences
      .filter(sentence => wordsIn(sentence)[0]!.toLowerCase() === anchor.toLowerCase())
      .map(sentence => anchor + sentence.slice(wordsIn(sentence)[0]!.length));
    // Unknown anchors are treated as vocabulary terms in grammatical example sentences.
    // This finite offline source is intentionally simpler than a future LLM source.
    const examples = [
      `${anchor} appears in the revised document.`,
      `${anchor} was omitted from the index by mistake.`,
      `${anchor} means different things in different contexts.`,
      `${anchor} remains.`,
    ];
    const fits = (sentence: string) => wordsIn(sentence).length - 1 <= maxNewWords;
    const preferred = matching.filter(fits);
    const pool = preferred.length ? preferred : examples.filter(fits);
    return pool.length ? pool[Math.floor(random() * pool.length)]! : `${anchor}.`;
  }
  const candidates = sentences.filter(sentence => wordsIn(sentence).length <= maxNewWords);
  if (candidates.length === 0) throw new Error('No sentence fits the remaining word budget.');
  const multiBranchRoots = candidates.filter(sentence => wordsIn(sentence).length >= 4);
  const pool = multiBranchRoots.length ? multiBranchRoots : candidates;
  return pool[Math.floor(random() * pool.length)]!;
};
