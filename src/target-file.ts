import { readFile } from 'node:fs/promises';
import { wordsIn } from './sentences.ts';
import type { ResearchTarget, TargetNode } from './targets.ts';

/**
 * Checks that a saved target obeys the target rules, so a hand-edited or
 * truncated file fails on load instead of during exploration.
 */
export function parseTarget(value: unknown): ResearchTarget {
  const target = value as ResearchTarget;
  if (!target || target.version !== 1 || !Array.isArray(target.nodes) || typeof target.rootId !== 'string') {
    throw new Error('Not a version 1 research target.');
  }
  // Files saved before the balance option existed were generated without it.
  target.config = { ...target.config, balance: target.config?.balance ?? 0 };
  const byId = new Map<string, TargetNode>(target.nodes.map((node) => [node.id, node]));
  if (byId.size !== target.nodes.length) throw new Error('Duplicate node IDs.');
  const seen = new Set<string>();
  function visit(id: string): number {
    const node = byId.get(id);
    if (!node) throw new Error(`Missing node ${id}.`);
    if (seen.has(id)) throw new Error(`Node ${id} has more than one parent.`);
    seen.add(id);
    const words = wordsIn(node.sentence);
    if (node.anchor !== null && words[0] !== node.anchor) throw new Error(`Sentence for ${id} must start with ${node.anchor}.`);
    const spawned = node.anchor === null ? words : words.slice(1);
    const children = node.childIds.map((childId) => byId.get(childId));
    if (spawned.length !== children.length || children.some((child, i) => child?.anchor !== spawned[i])) {
      throw new Error(`Children of ${id} do not match its sentence.`);
    }
    const count = (node.anchor === null ? 0 : 1) + node.childIds.reduce((sum, childId) => sum + visit(childId), 0);
    if (node.subtreeWords !== count) throw new Error(`Subtree count for ${id} is wrong.`);
    if (!Number.isInteger(node.estimatedSubtreeWords) || node.estimatedSubtreeWords < 1) throw new Error(`Bad estimate for ${id}.`);
    return count;
  }
  if (visit(target.rootId) !== target.totalWords) throw new Error('totalWords does not match the tree.');
  if (seen.size !== target.nodes.length) throw new Error('Some nodes are not reachable from the root.');
  return target;
}

export async function loadTarget(path: string): Promise<ResearchTarget> {
  return parseTarget(JSON.parse(await readFile(path, 'utf8')));
}

/** Word sequences of length n that appear in at least `min` different sentences. */
export function repeatedPhrases(target: ResearchTarget, n = 4, min = 3): { phrase: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const node of target.nodes) {
    const words = wordsIn(node.sentence).map((word) => word.toLowerCase());
    const phrases = new Set<string>();
    for (let i = 0; i + n <= words.length; i++) phrases.add(words.slice(i, i + n).join(' '));
    for (const phrase of phrases) counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count >= min)
    .map(([phrase, count]) => ({ phrase, count }))
    .sort((a, b) => b.count - a.count);
}
