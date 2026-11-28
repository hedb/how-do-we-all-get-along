import type { AgentApi, Message, Strategy } from './world.ts';

// Scripted agents. They use the same API that LLM agents will use, and exist
// to check the environment and to give baselines. Each option switches one
// collaboration mechanism on, so its effect can be measured separately.

export interface StrategyOptions {
  /** 'weight' researches the largest estimate first. 'blind' only separates weight 1 from the rest. */
  order?: 'weight' | 'blind';
  /** Rule agreed in advance, with no messages: root word i belongs to agent i mod n. */
  split?: boolean;
  /** Work outside the agent's own share once that share is exhausted. */
  spill?: boolean;
  /** Announce a branch one round before researching it, and respect others' claims. */
  claims?: boolean;
  /** Include child GUIDs when publishing a finding. */
  shareChildren?: boolean;
  /** Publish own estimates and rank by the average of all known estimates. */
  shareWeights?: boolean;
  /** When the budget runs out, publish the GUIDs the agent could not afford. */
  handover?: boolean;
}

interface Entry {
  guid: string;
  word: string;
  /** Index of the root word this branch descends from, when known. */
  group: number | undefined;
  weights: Map<string, number>;
  /** Someone is known to have researched it. */
  done: boolean;
  /** Other agents can already see this GUID. */
  public: boolean;
  /** Agent -> round of its claim. */
  claims: Map<string, number>;
  seq: number;
}

const CLAIM_ROUNDS = 2;

export function createStrategy(options: StrategyOptions = {}): Strategy {
  const order = options.order ?? 'weight';
  const entries = new Map<string, Entry>();
  let started = false;
  let handedOver = false;

  return (api: AgentApi) => {
    const me = api.id;
    const index = api.agents.indexOf(me);
    const count = api.agents.length;

    function learn(guid: string, word: string | undefined, group: number | undefined, isPublic: boolean, ownWeight?: number): Entry | undefined {
      let entry = entries.get(guid);
      if (!entry) {
        let weight = ownWeight;
        let name = word;
        if (weight === undefined) {
          // A GUID from a message may be wrong; inspect it before trusting it.
          try { ({ weight, word: name } = api.inspect(guid)); } catch { return undefined; }
        }
        entry = { guid, word: name ?? '', group, weights: new Map([[me, weight]]), done: false, public: isPublic, claims: new Map(), seq: entries.size };
        entries.set(guid, entry);
      }
      if (isPublic) entry.public = true;
      if (entry.group === undefined) entry.group = group;
      return entry;
    }

    function absorb(message: Message): void {
      const parent = message.guid === undefined ? undefined : entries.get(message.guid);
      if (message.guid !== undefined && message.sentence !== undefined) {
        const entry = parent ?? learn(message.guid, undefined, undefined, true);
        if (entry) entry.done = true;
      }
      if (message.kind === 'claim' && parent) parent.claims.set(message.from, message.round);
      for (const shared of message.words ?? []) {
        if (shared.guid === undefined) continue;
        const entry = message.kind === 'estimates'
          ? entries.get(shared.guid)
          : learn(shared.guid, shared.word, parent?.group, true);
        if (entry && shared.weight !== undefined) entry.weights.set(message.from, shared.weight);
      }
    }

    if (!started) {
      started = true;
      const root = api.root();
      root.words.forEach((word, i) => learn(word.guid, word.word, i, true, word.weight));
      if (options.shareWeights) {
        api.post({ kind: 'estimates', words: root.words.map(({ guid, weight }) => ({ guid, weight })) });
      }
    }
    for (const message of api.read()) absorb(message);

    const own = (entry: Entry) => Boolean(options.split) && entry.group !== undefined && entry.group % count === index;
    const allowed = (entry: Entry) => !options.split || own(entry) || Boolean(options.spill);
    const needsClaim = (entry: Entry) => Boolean(options.claims) && !own(entry);
    const liveClaims = (entry: Entry) => [...entry.claims]
      .filter(([, round]) => api.round - round <= CLAIM_ROUNDS).map(([agent]) => agent).sort();
    const blocked = (entry: Entry) => {
      if (!options.claims) return false;
      const claimants = liveClaims(entry);
      return claimants.length > 0 && claimants[0] !== me;
    };
    const score = (entry: Entry) => {
      const mine = entry.weights.get(me)!;
      if (order === 'blind') return mine > 1 ? 1 : 0;
      if (!options.shareWeights) return mine;
      let sum = 0;
      for (const weight of entry.weights.values()) sum += weight;
      return sum / entry.weights.size;
    };
    const likely = (entry: Entry) => entry.weights.get(me)! > 1;
    const ranked = () => [...entries.values()]
      .filter((entry) => !entry.done && allowed(entry) && !blocked(entry))
      // Likely dead ends (own weight 1) come last, after other agents' branches.
      .sort((a, b) => Number(likely(b)) - Number(likely(a)) || Number(own(b)) - Number(own(a))
        || score(b) - score(a) || a.seq - b.seq);

    if (api.budget() >= api.rules.baseCost) {
      const candidates = ranked();
      const target = candidates.find((entry) => {
        if (!needsClaim(entry)) return true;
        const claimed = entry.claims.get(me);
        return claimed !== undefined && claimed < api.round && api.round - claimed <= CLAIM_ROUNDS;
      });
      if (target) {
        const found = api.research(target.guid);
        target.done = true;
        const children = found.words.map((word) => learn(word.guid, word.word, target.group, Boolean(options.shareChildren), word.weight)!);
        api.post({
          kind: 'finding',
          guid: found.guid,
          sentence: found.sentence,
          words: options.shareChildren
            ? children.map((child) => ({ word: child.word, guid: child.guid, ...(options.shareWeights ? { weight: child.weights.get(me)! } : {}) }))
            : undefined,
        });
      }
      // Claim the next branch in line now, so the claim is one round old when it is needed.
      if (options.claims && api.budget() >= api.rules.baseCost) {
        const next = ranked()[0];
        if (next && needsClaim(next) && liveClaims(next).length === 0) {
          next.claims.set(me, api.round);
          api.post({ kind: 'claim', guid: next.guid });
        }
      }
    }

    if (options.handover && !handedOver && api.budget() < api.rules.baseCost) {
      handedOver = true;
      const left = [...entries.values()].filter((entry) => !entry.done && !entry.public);
      if (left.length > 0) {
        for (const entry of left) entry.public = true;
        api.post({ kind: 'handover', words: left.map((entry) => ({ word: entry.word, guid: entry.guid, weight: entry.weights.get(me)! })) });
      }
    }
  };
}
