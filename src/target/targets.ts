import { seededRandom, standardNormal } from './random.ts';
import { fixtureSentences, wordsIn } from './sentences.ts';
import type { SentenceSource } from './sentences.ts';

export interface TargetOptions {
  seed: string;
  maxWords?: number;
  maxDepth?: number;
  leafProbability?: number;
  depthBias?: number;
  balance?: number;
  relativeNoise?: number;
  sentenceSource?: SentenceSource;
}

export interface TargetNode {
  id: string;
  anchor: string | null;
  depth: number;
  sentence: string;
  childIds: string[];
  subtreeWords: number;
  estimatedSubtreeWords: number;
}

export interface ResearchTarget {
  version: 1;
  config: {
    seed: string;
    maxWords: number;
    maxDepth: number;
    leafProbability: number;
    depthBias: number;
    balance: number;
    relativeNoise: number;
  };
  rootId: string;
  totalWords: number;
  nodes: TargetNode[];
  /** Present on saved targets whose text came from an external source. */
  source?: { kind: 'llm'; model: string; generatedAt: string };
}

export interface Branch {
  id: string;
  anchor: string | null;
  estimatedSubtreeWords: number;
}

export interface Discovery {
  nodeId: string;
  sentence: string;
  children: Branch[];
}

function boundedNumber(name: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}.`);
  }
}

export async function generateTarget(options: TargetOptions): Promise<ResearchTarget> {
  if (typeof options.seed !== 'string' || options.seed.length === 0) {
    throw new TypeError('seed must be a nonempty string.');
  }
  const config = {
    seed: options.seed,
    maxWords: options.maxWords ?? 300,
    maxDepth: options.maxDepth ?? 6,
    leafProbability: options.leafProbability ?? 0.4,
    depthBias: options.depthBias ?? 0.65,
    balance: options.balance ?? 0.25,
    relativeNoise: options.relativeNoise ?? 0.25,
  };
  boundedNumber('maxWords', config.maxWords, 1, 100_000);
  boundedNumber('maxDepth', config.maxDepth, 1, 100);
  boundedNumber('leafProbability', config.leafProbability, 0, 1);
  boundedNumber('depthBias', config.depthBias, 0, 1);
  boundedNumber('balance', config.balance, 0, 1);
  boundedNumber('relativeNoise', config.relativeNoise, 0, 10);
  if (!Number.isInteger(config.maxWords) || !Number.isInteger(config.maxDepth)) {
    throw new RangeError('maxWords and maxDepth must be integers.');
  }

  const shape = seededRandom(`${config.seed}:shape`);
  const source = options.sentenceSource ?? fixtureSentences;
  const nodes: TargetNode[] = [];
  const root: TargetNode = {
    id: 'root', anchor: null, depth: 0, sentence: '', childIds: [],
    subtreeWords: 0, estimatedSubtreeWords: 0,
  };
  nodes.push(root);
  const pending = [root];
  let totalWords = 0;
  // Each top-level branch is a group. Balanced picks go to the group that has
  // received the fewest words, so one deep branch cannot take the whole budget.
  const groupOf = new Map<TargetNode, number>();
  const groupPending: TargetNode[][] = [];
  const groupWords: number[] = [];

  while (pending.length > 0 && totalWords < config.maxWords) {
    let node: TargetNode;
    if (groupPending.length > 0 && config.balance > 0 && shape() < config.balance) {
      let least = Infinity;
      let candidates: number[] = [];
      groupPending.forEach((list, group) => {
        if (list.length === 0) return;
        if (groupWords[group]! < least) { least = groupWords[group]!; candidates = [group]; }
        else if (groupWords[group] === least) candidates.push(group);
      });
      const list = groupPending[candidates[Math.floor(shape() * candidates.length)]!]!;
      const index = shape() < config.depthBias ? list.length - 1 : Math.floor(shape() * list.length);
      node = list[index]!;
      pending.splice(pending.lastIndexOf(node), 1);
    } else {
      // Favor following a branch, occasionally switch to another frontier item.
      const index = shape() < config.depthBias
        ? pending.length - 1 : Math.floor(shape() * pending.length);
      node = pending.splice(index, 1)[0]!;
    }
    const group = groupOf.get(node);
    if (group !== undefined) {
      const list = groupPending[group]!;
      list.splice(list.lastIndexOf(node), 1);
    }
    if (node.depth >= config.maxDepth || (node !== root && shape() < config.leafProbability)) {
      continue;
    }
    const remaining = config.maxWords - totalWords;
    const sentence = await source({
      nodeId: node.id, anchor: node.anchor, maxNewWords: remaining,
      random: seededRandom(`${config.seed}:content:${node.id}`),
    });
    if (typeof sentence !== 'string') throw new TypeError('Sentence source must return text.');
    const words = wordsIn(sentence);
    if (node.anchor !== null && (words[0] !== node.anchor || !sentence.startsWith(node.anchor) || /^\s*:/.test(sentence.slice(node.anchor.length)))) {
      throw new Error(`Sentence for ${node.id} must start with its anchor: ${node.anchor}`);
    }
    const newWords = node.anchor === null ? words : words.slice(1);
    if (newWords.length > remaining || (node === root && newWords.length === 0)) {
      throw new Error(`Sentence for ${node.id} does not fit its word budget.`);
    }
    node.sentence = sentence;
    for (const word of newWords) {
      const child: TargetNode = {
        id: `n${nodes.length}`, anchor: word, depth: node.depth + 1,
        sentence: `${word}.`, childIds: [], subtreeWords: 1, estimatedSubtreeWords: 1,
      };
      nodes.push(child);
      node.childIds.push(child.id);
      pending.push(child);
      const childGroup = group ?? groupPending.length;
      if (group === undefined) { groupPending.push([]); groupWords.push(0); }
      groupOf.set(child, childGroup);
      groupPending[childGroup]!.push(child);
      groupWords[childGroup]! += group === undefined ? 1 : 0;
    }
    if (group !== undefined) groupWords[group]! += newWords.length;
    totalWords += newWords.length;
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  // Parents precede descendants, so reversing the order computes exact counts.
  for (const node of [...nodes].reverse()) {
    node.subtreeWords = (node.anchor === null ? 0 : 1)
      + node.childIds.reduce((sum, id) => sum + byId.get(id)!.subtreeWords, 0);
    const noise = seededRandom(`${config.seed}:estimate:${node.id}`);
    const sample = node.subtreeWords * (1 + config.relativeNoise * standardNormal(noise));
    node.estimatedSubtreeWords = Math.max(1, Math.round(sample));
  }
  return { version: 1, config, rootId: root.id, totalWords, nodes };
}

/** Keeps observer truth out of returned explorer views; no budgets or agents yet. */
export function createExplorer(target: ResearchTarget) {
  // Snapshot the input so callers cannot change a live target through references.
  const nodes = new Map(target.nodes.map((node) => [node.id, structuredClone(node)]));
  const frontier = new Set([target.rootId]);
  const researched = new Set<string>();
  const history: Discovery[] = [];
  function branch(id: string): Branch {
    const node = nodes.get(id)!;
    return { id: node.id, anchor: node.anchor, estimatedSubtreeWords: node.estimatedSubtreeWords };
  }
  return {
    frontier(): Branch[] {
      return [...frontier].map(branch);
    },
    research(nodeId: string): Discovery {
      if (researched.has(nodeId)) throw new Error('Branch has already been researched.');
      if (!frontier.has(nodeId)) throw new Error('Branch is not visible.');
      const node = nodes.get(nodeId)!;
      const discovery = { nodeId, sentence: node.sentence, children: node.childIds.map(branch) };
      frontier.delete(nodeId);
      researched.add(nodeId);
      for (const id of node.childIds) frontier.add(id);
      history.push(discovery);
      return structuredClone(discovery);
    },
    discoveries(): Discovery[] {
      return structuredClone(history);
    },
    isComplete(): boolean {
      return frontier.size === 0;
    },
  };
}
