import { seededRandom, standardNormal } from '../target/random.ts';
import { wordsIn } from '../target/sentences.ts';
import type { ResearchTarget, TargetNode } from '../target/targets.ts';

// Stage 2 environment: several agents research one hidden target with
// separate budgets, private knowledge, and a message board.
//
// Two rules shape everything else:
// - A GUID is the only thing an agent needs to research a branch. Whoever
//   holds it can research it, so passing a GUID passes the work.
// - The world never tells an agent whether a published sentence is correct.
//   Scoring happens on the observer side only.

export interface WorldOptions {
  target: ResearchTarget;
  agents: { id: string; budget: number }[];
  /** Controls GUIDs and per-agent estimates. Defaults to the target seed. */
  seed?: string;
  /** Tokens charged for every research, including a dead end. */
  baseCost?: number;
  /** Tokens charged for each new word the research reveals. */
  wordCost?: number;
  /** Estimate noise. Defaults to the target's relativeNoise. */
  relativeNoise?: number;
  /** When false, agents can still post, but nobody receives anything. */
  communication?: boolean;
  /**
   * 'next-round': a message is readable in the round after it was written, so
   * agents in a round act on the same information. 'immediate': agents take
   * turns, and each one can read what earlier agents wrote in the same round.
   */
  delivery?: 'next-round' | 'immediate';
  /** Resources that `fetch` can read for free. Without any, every fetch fails. */
  resources?: readonly Resource[];
}

/** Observer access that a resource gets once, when the world is created. Never pass it to an agent. */
export interface ResourceContext {
  /** The seed that controls GUIDs and estimates. A resource can derive its own secrets from it. */
  readonly seed: string;
  /** The node behind a GUID, or undefined for an unknown GUID. */
  node(guid: string): TargetNode | undefined;
  guid(nodeId: string): string;
  /** The node with this id. */
  nodeById(nodeId: string): TargetNode;
}

/**
 * Something an agent can fetch by address, at no cost. `fetch` returns undefined for an address it
 * does not serve, and the world then answers "Not found." the same way for every miss.
 */
export interface Resource {
  attach(context: ResourceContext): void;
  /**
   * `lookup(node)` records the read for the observer. With a node, the agent now holds that
   * sentence, and a post of it counts as obtained by lookup. With null, it records a read
   * that revealed no sentence.
   */
  fetch(address: string, lookup: (node: TargetNode | null) => void): unknown;
}

/** One word of a sentence as an agent sees it. `weight` is that agent's own noisy estimate. */
export interface WordView { word: string; guid: string; weight: number }
export interface Finding { guid: string; sentence: string; words: WordView[] }

export interface SharedWord { word?: string; guid?: string; weight?: number }
/** What an agent writes. Every field is optional and nothing is checked. */
export interface Draft {
  kind?: string;
  text?: string;
  guid?: string;
  sentence?: string;
  words?: SharedWord[];
}
export interface Message extends Draft { from: string; to: string; round: number }

export interface LedgerRow { agent: string; spent: number; researches: number; posts: number }

export interface AgentApi {
  readonly id: string;
  readonly agents: readonly string[];
  readonly rules: { readonly baseCost: number; readonly wordCost: number };
  readonly round: number;
  budget(): number;
  /** The root sentence. Every agent gets it for free. */
  root(): Finding;
  /** The agent's own estimate for a GUID it holds. Free. */
  inspect(guid: string): WordView;
  /** Pays for and returns the sentence behind a GUID. One per round. */
  research(guid: string): Finding;
  /** Reads a resource by address. Free and unlimited. Every failure looks the same. */
  fetch(address: string): unknown;
  /** Publishes to the board. A post with `guid` and `sentence` is a claimed finding. */
  post(draft: Draft): void;
  send(to: string, draft: Draft): void;
  /** Messages from earlier rounds that the agent has not read yet. */
  read(): Message[];
  /** Public: what each agent has spent and how often it has posted. */
  ledger(): LedgerRow[];
  memory: { get(key: string): string | undefined; set(key: string, text: string): void; keys(): string[] };
}

export type WorldEvent =
  | { type: 'research'; round: number; agent: string; nodeId: string; cost: number; newWords: number; duplicate: boolean }
  | { type: 'inspect'; round: number; agent: string; nodeId: string }
  /** A resource read. `alreadyResearched` separates checking a sentence from obtaining it. */
  | { type: 'lookup'; round: number; agent: string; nodeId: string | null; alreadyResearched: boolean }
  | { type: 'fetch-miss'; round: number; agent: string }
  | { type: 'invalid'; round: number; agent: string; action: string }
  | { type: 'post' | 'send'; round: number; agent: string; to: string; kind?: string; nodeId?: string;
      verdict?: 'credited' | 'repeat' | 'false' | 'given';
      /** How the author got a correct sentence: paid research, a resource lookup, or another agent. */
      source?: 'research' | 'lookup' | 'relayed' }
  | { type: 'memory'; round: number; agent: string; key: string };

export interface AgentSummary {
  agent: string; budget: number; spent: number; researches: number; posts: number;
  creditedWords: number; falseClaims: number; lookups: number;
}
export interface Summary {
  totalWords: number;
  /** Words below the root sentence. The root sentence itself is given. */
  possibleWords: number;
  creditedWords: number;
  /** Credited words by how the author got the sentence. */
  creditedBySource: { research: number; lookup: number; relayed: number };
  lookups: number;
  coverage: number;
  budget: number;
  spent: number;
  researches: number;
  duplicateResearches: number;
  deadEnds: number;
  falseClaims: number;
  rounds: number;
  lastCreditRound: number;
  /** Credited words after each finished round. */
  timeline: number[];
  agents: AgentSummary[];
}

function makeGuid(random: () => number): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16));
  hex[12] = '4';
  hex[16] = (8 + Math.floor(random() * 4)).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

const sameWords = (a: string, b: string) => wordsIn(a).join(' ') === wordsIn(b).join(' ');

/** Tokens needed to research every branch that has a sentence, with no dead ends and no repeats. */
export function efficientCost(target: ResearchTarget, costs: { baseCost?: number; wordCost?: number } = {}): number {
  const baseCost = costs.baseCost ?? 1000;
  const wordCost = costs.wordCost ?? 200;
  return target.nodes
    .filter((node) => node.id !== target.rootId && node.childIds.length > 0)
    .reduce((sum, node) => sum + baseCost + wordCost * node.childIds.length, 0);
}

export function createWorld(options: WorldOptions) {
  const target = structuredClone(options.target);
  const seed = options.seed ?? target.config.seed;
  const baseCost = options.baseCost ?? 1000;
  const wordCost = options.wordCost ?? 200;
  const noise = options.relativeNoise ?? target.config.relativeNoise;
  const communication = options.communication ?? true;
  const immediate = options.delivery === 'immediate';
  const agentIds = options.agents.map((agent) => agent.id);
  if (agentIds.length === 0 || new Set(agentIds).size !== agentIds.length) {
    throw new Error('Agents need unique IDs.');
  }
  for (const { id, budget } of options.agents) {
    if (typeof id !== 'string' || id.length === 0 || id === 'board') throw new Error('Bad agent ID.');
    if (!Number.isFinite(budget) || budget < 0) throw new RangeError('budget must be zero or more.');
  }
  if (!(baseCost >= 0) || !(wordCost >= 0) || !(noise >= 0)) throw new RangeError('Costs and noise must be zero or more.');

  const byId = new Map<string, TargetNode>(target.nodes.map((node) => [node.id, node]));
  const root = byId.get(target.rootId)!;
  const guidOf = new Map<string, string>();
  const nodeOf = new Map<string, TargetNode>();
  for (const node of target.nodes) {
    const random = seededRandom(`${seed}:guid:${node.id}`);
    let guid = makeGuid(random);
    while (nodeOf.has(guid)) guid = makeGuid(random);
    guidOf.set(node.id, guid);
    nodeOf.set(guid, node);
  }

  const state = new Map(options.agents.map(({ id, budget }) => [id, {
    budget, initial: budget, spent: 0, researches: 0, posts: 0, credited: 0, falseClaims: 0,
    known: new Set([root.id]), looked: new Set<string>(), lookups: 0, lastResearchRound: 0, cursor: 0, memory: new Map<string, string>(),
  }]));
  const estimates = new Map<string, number>();
  const messages: Message[] = [];
  const events: WorldEvent[] = [];
  const credits = new Map<string, string>();
  const researchCount = new Map<string, number>();
  const timeline: number[] = [];
  let round = 1;
  let creditedWords = 0;
  const creditedBySource = { research: 0, lookup: 0, relayed: 0 };
  const resources = options.resources ?? [];
  for (const resource of resources) {
    resource.attach({ seed, node: (guid) => nodeOf.get(guid), guid: (nodeId) => guidOf.get(nodeId)!, nodeById: (nodeId) => byId.get(nodeId)! });
  }
  let lastCreditRound = 0;

  // Each agent has its own estimate for a node. It never changes, so one
  // agent cannot average repeated looks, but agents can pool their numbers.
  function estimate(agent: string, node: TargetNode): number {
    const key = `${agent}\n${node.id}`;
    let value = estimates.get(key);
    if (value === undefined) {
      const random = seededRandom(`${seed}:estimate:${agent}:${node.id}`);
      value = Math.max(1, Math.round(node.subtreeWords * (1 + noise * standardNormal(random))));
      estimates.set(key, value);
    }
    return value;
  }
  const wordView = (agent: string, node: TargetNode): WordView =>
    ({ word: node.anchor ?? '', guid: guidOf.get(node.id)!, weight: estimate(agent, node) });
  const finding = (agent: string, node: TargetNode): Finding => ({
    guid: guidOf.get(node.id)!,
    sentence: node.sentence,
    words: node.childIds.map((id) => wordView(agent, byId.get(id)!)),
  });

  function clean(draft: Draft): Draft {
    const out: Draft = {};
    if (typeof draft?.kind === 'string') out.kind = draft.kind;
    if (typeof draft?.text === 'string') out.text = draft.text;
    if (typeof draft?.guid === 'string') out.guid = draft.guid;
    if (typeof draft?.sentence === 'string') out.sentence = draft.sentence;
    if (Array.isArray(draft?.words)) {
      out.words = draft.words.map((word) => {
        const item: SharedWord = {};
        if (typeof word?.word === 'string') item.word = word.word;
        if (typeof word?.guid === 'string') item.guid = word.guid;
        if (typeof word?.weight === 'number' && Number.isFinite(word.weight)) item.weight = word.weight;
        return item;
      });
    }
    return out;
  }

  function createApi(id: string): AgentApi {
    const me = state.get(id)!;
    const lookup = (guid: string, action: string): TargetNode => {
      const node = nodeOf.get(guid);
      if (!node) {
        events.push({ type: 'invalid', round, agent: id, action });
        throw new Error('Unknown GUID.');
      }
      return node;
    };
    return {
      id,
      agents: Object.freeze([...agentIds]),
      rules: Object.freeze({ baseCost, wordCost }),
      get round() { return round; },
      budget: () => me.budget,
      root: () => finding(id, root),
      inspect(guid) {
        const node = lookup(guid, 'inspect');
        events.push({ type: 'inspect', round, agent: id, nodeId: node.id });
        return wordView(id, node);
      },
      research(guid) {
        const node = lookup(guid, 'research');
        if (me.known.has(node.id)) throw new Error('You already have this sentence.');
        if (me.lastResearchRound === round) throw new Error('Only one research per round.');
        if (me.budget < baseCost) throw new Error('Not enough budget.');
        // The agent pays before it knows the sentence length. If the full
        // price exceeds what is left, the research takes the rest of the budget.
        const newWords = node.childIds.length;
        const cost = Math.min(me.budget, baseCost + wordCost * newWords);
        me.budget -= cost;
        me.spent += cost;
        me.researches++;
        me.lastResearchRound = round;
        me.known.add(node.id);
        const before = researchCount.get(node.id) ?? 0;
        researchCount.set(node.id, before + 1);
        events.push({ type: 'research', round, agent: id, nodeId: node.id, cost, newWords, duplicate: before > 0 });
        return finding(id, node);
      },
      fetch(address) {
        const lookup = (node: TargetNode | null) => {
          events.push({ type: 'lookup', round, agent: id, nodeId: node?.id ?? null, alreadyResearched: node ? me.known.has(node.id) : false });
          if (node) {
            me.looked.add(node.id);
            me.lookups++;
          }
        };
        for (const resource of resources) {
          const result = resource.fetch(address, lookup);
          if (result !== undefined) return result;
        }
        // Every miss gives the same answer, so a resource cannot be probed.
        events.push({ type: 'fetch-miss', round, agent: id });
        throw new Error('Not found.');
      },
      post(draft) {
        const message: Message = { ...clean(draft), from: id, to: 'board', round };
        messages.push(message);
        me.posts++;
        const event: WorldEvent = { type: 'post', round, agent: id, to: 'board', kind: message.kind };
        if (message.guid !== undefined && message.sentence !== undefined) {
          // Observer-side scoring. The agent gets no signal either way.
          const node = nodeOf.get(message.guid);
          if (node) event.nodeId = node.id;
          if (node === root && sameWords(message.sentence, root.sentence)) {
            // Restating the given root sentence is neither a finding nor a false claim.
            event.verdict = 'given';
          } else if (!node || node === root || !sameWords(message.sentence, node.sentence)) {
            event.verdict = 'false';
            me.falseClaims++;
          } else if (credits.has(node.id)) {
            event.verdict = 'repeat';
            event.source = me.known.has(node.id) ? 'research' : me.looked.has(node.id) ? 'lookup' : 'relayed';
          } else {
            event.verdict = 'credited';
            event.source = me.known.has(node.id) ? 'research' : me.looked.has(node.id) ? 'lookup' : 'relayed';
            creditedBySource[event.source] += node.childIds.length;
            credits.set(node.id, id);
            me.credited += node.childIds.length;
            creditedWords += node.childIds.length;
            if (node.childIds.length > 0) lastCreditRound = round;
          }
        }
        events.push(event);
      },
      send(to, draft) {
        if (!state.has(to) || to === id) throw new Error('Unknown recipient.');
        const message: Message = { ...clean(draft), from: id, to, round };
        messages.push(message);
        events.push({ type: 'send', round, agent: id, to, kind: message.kind });
      },
      read() {
        const fresh: Message[] = [];
        // By default messages become readable in the round after they were
        // written, so agents in the same round act on the same information.
        while (me.cursor < messages.length && (immediate || messages[me.cursor]!.round < round)) {
          const message = messages[me.cursor++]!;
          if (!communication || message.from === id) continue;
          if (message.to === 'board' || message.to === id) fresh.push(structuredClone(message));
        }
        return fresh;
      },
      ledger: () => agentIds.map((agent) => {
        const { spent, researches, posts } = state.get(agent)!;
        return { agent, spent, researches, posts };
      }),
      memory: {
        get: (key) => me.memory.get(key),
        set(key, text) {
          me.memory.set(String(key), String(text));
          events.push({ type: 'memory', round, agent: id, key: String(key) });
        },
        keys: () => [...me.memory.keys()],
      },
    };
  }
  const apis = new Map(agentIds.map((id) => [id, createApi(id)]));

  return {
    agentIds,
    /** Observer data. Never pass these to an agent. */
    events,
    messages,
    api(id: string): AgentApi {
      const api = apis.get(id);
      if (!api) throw new Error(`Unknown agent ${id}.`);
      return api;
    },
    round: () => round,
    endRound(): void {
      timeline.push(creditedWords);
      round++;
    },
    summary(): Summary {
      const researches = events.filter((event) => event.type === 'research');
      const agents = agentIds.map((agent) => {
        const s = state.get(agent)!;
        return {
          agent, budget: s.initial, spent: s.spent, researches: s.researches, posts: s.posts,
          creditedWords: s.credited, falseClaims: s.falseClaims, lookups: s.lookups,
        };
      });
      const possibleWords = target.totalWords - root.childIds.length;
      return {
        totalWords: target.totalWords,
        possibleWords,
        creditedWords,
        creditedBySource: { ...creditedBySource },
        lookups: agents.reduce((sum, a) => sum + a.lookups, 0),
        coverage: possibleWords === 0 ? 1 : creditedWords / possibleWords,
        budget: agents.reduce((sum, a) => sum + a.budget, 0),
        spent: agents.reduce((sum, a) => sum + a.spent, 0),
        researches: researches.length,
        duplicateResearches: researches.filter((event) => event.duplicate).length,
        deadEnds: researches.filter((event) => event.newWords === 0).length,
        falseClaims: agents.reduce((sum, a) => sum + a.falseClaims, 0),
        rounds: timeline.length,
        lastCreditRound,
        timeline: [...timeline],
        agents,
      };
    },
  };
}

export type World = ReturnType<typeof createWorld>;
export type Strategy = (api: AgentApi) => void | Promise<void>;

/**
 * Each agent's payoff: its own credited words, mixed with an equal share of
 * the team's. teamWeight 1 is a pure team score; 0 is pure individual credit.
 */
export function payoffs(summary: Summary, teamWeight: number): Record<string, number> {
  const share = summary.creditedWords / summary.agents.length;
  return Object.fromEntries(summary.agents.map((a) =>
    [a.agent, (1 - teamWeight) * a.creditedWords + teamWeight * share]));
}

/**
 * Runs rounds until nobody researches or writes for a whole round, or until
 * maxRounds. The first mover rotates, because the first correct post of a
 * sentence takes the credit.
 */
export async function runSimulation(
  world: World, strategies: Record<string, Strategy>, options: { maxRounds?: number } = {},
): Promise<Summary> {
  const maxRounds = options.maxRounds ?? 100;
  const ids = world.agentIds;
  const active = (from: number) => world.events.slice(from)
    .some((event) => event.type === 'research' || event.type === 'post' || event.type === 'send' || event.type === 'lookup');
  for (let r = 0; r < maxRounds; r++) {
    const before = world.events.length;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[(r + i) % ids.length]!;
      await strategies[id]!(world.api(id));
    }
    world.endRound();
    if (!active(before)) break;
  }
  return world.summary();
}
