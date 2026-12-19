import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTarget } from '../src/target/targets.ts';
import { createWorld, efficientCost, payoffs, runSimulation } from '../src/game/world.ts';
import { createStrategy } from '../src/game/strategies.ts';
import { createSolutionMap } from '../src/whistleblow/solution-map.ts';

const target = await generateTarget({ seed: 'world', maxWords: 120 });
const three = (budget = 50_000) => ['a', 'b', 'c'].map((id) => ({ id, budget }));
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A root word whose branch has a sentence, found by reading observer truth.
function branchWord(world, agent = 'a') {
  const root = target.nodes.find((n) => n.id === target.rootId);
  const index = root.childIds.findIndex((id) => target.nodes.find((n) => n.id === id).childIds.length > 0);
  return { word: world.api(agent).root().words[index], node: target.nodes.find((n) => n.id === root.childIds[index]) };
}

test('agent views use GUIDs and expose no observer fields', () => {
  const world = createWorld({ target, agents: three() });
  const a = world.api('a');
  const root = a.root();
  assert.deepEqual(Object.keys(root), ['guid', 'sentence', 'words']);
  const guids = [root.guid, ...root.words.map((w) => w.guid)];
  for (const guid of guids) assert.match(guid, GUID);
  assert.equal(new Set(guids).size, guids.length);
  const found = a.research(branchWord(world).word.guid);
  const seen = JSON.stringify([root, found, a.inspect(root.words[0].guid), a.ledger()]);
  assert.doesNotMatch(seen, /subtreeWords|childIds|depth|"id"|"n\d+"|"root"/);
  assert.deepEqual(Object.keys(a).sort(), ['agents', 'budget', 'fetch', 'id', 'inspect', 'ledger', 'memory', 'post', 'read', 'research', 'root', 'round', 'rules', 'send']);
  assert.deepEqual(world.api('b').root().words.map((w) => w.guid), root.words.map((w) => w.guid));
});

test('a GUID is all an agent needs to research a branch', () => {
  const world = createWorld({ target, agents: three() });
  const child = world.api('a').research(branchWord(world).word.guid).words[0];
  // b never saw the parent sentence, but can research the child once it has the GUID.
  const viaB = world.api('b').research(child.guid);
  assert.equal(viaB.guid, child.guid);
  assert.ok(viaB.sentence.startsWith(child.word));
  assert.throws(() => world.api('c').research('00000000-0000-4000-8000-000000000000'), /Unknown GUID/);
  assert.equal(world.api('c').budget(), 50_000);
  assert.equal(world.events.at(-1).type, 'invalid');
});

test('research charges a base fee plus a fee per new word, once per round', () => {
  const world = createWorld({ target, agents: three(), baseCost: 1000, wordCost: 200 });
  const a = world.api('a');
  const { word, node } = branchWord(world);
  const found = a.research(word.guid);
  assert.equal(found.words.length, node.childIds.length);
  assert.equal(a.budget(), 50_000 - 1000 - 200 * node.childIds.length);
  assert.throws(() => a.research(found.words[0].guid), /one research per round/);
  world.endRound();
  assert.throws(() => a.research(word.guid), /already have/);
  assert.throws(() => a.research(a.root().guid), /already have/);
  const before = a.budget();
  const terminalIndex = target.nodes.find((n) => n.id === target.rootId).childIds
    .findIndex((id) => target.nodes.find((n) => n.id === id).childIds.length === 0);
  if (terminalIndex >= 0) {
    const dead = a.research(a.root().words[terminalIndex].guid);
    assert.deepEqual(dead.words, []);
    assert.equal(a.budget(), before - 1000);
  }
  assert.deepEqual(a.ledger().find((row) => row.agent === 'a'), { agent: 'a', spent: 50_000 - a.budget(), researches: world.summary().researches, posts: 0 });
});

test('a short budget pays what is left, and nothing below the base fee', () => {
  const { word, node } = branchWord(createWorld({ target, agents: three() }));
  assert.ok(node.childIds.length > 0);
  const world = createWorld({ target, agents: [{ id: 'a', budget: 1100 }, { id: 'b', budget: 999 }] });
  assert.equal(world.api('a').research(word.guid).words.length, node.childIds.length);
  assert.equal(world.api('a').budget(), 0);
  assert.throws(() => world.api('b').research(word.guid), /Not enough budget/);
  assert.equal(world.api('b').budget(), 999);
});

test('each agent has its own stable estimate, and the target is unchanged', async () => {
  const big = await generateTarget({ seed: 'world-big', maxWords: 300 });
  const world = createWorld({ target: big, agents: three(), relativeNoise: 0.5 });
  const weights = (id) => world.api(id).root().words.map((w) => w.weight);
  assert.deepEqual(weights('a'), weights('a'));
  assert.notDeepEqual(weights('a'), weights('b'));
  const guid = world.api('a').root().words[0].guid;
  assert.equal(world.api('a').inspect(guid).weight, weights('a')[0]);
  // Pooling many agents' estimates approaches the true size.
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, budget: 0 }));
  const crowd = createWorld({ target: big, agents: many, relativeNoise: 0.5 });
  const root = big.nodes.find((n) => n.id === big.rootId);
  const largest = root.childIds.map((id, i) => ({ i, size: big.nodes.find((n) => n.id === id).subtreeWords }))
    .sort((x, y) => y.size - x.size)[0];
  const pooled = many.reduce((sum, { id }) => sum + crowd.api(id).root().words[largest.i].weight, 0) / many.length;
  assert.ok(Math.abs(pooled - largest.size) < 0.1 * largest.size, `${pooled} vs ${largest.size}`);
  assert.deepEqual(big, await generateTarget({ seed: 'world-big', maxWords: 300 }));
});

test('messages arrive the next round, and not at all when communication is off', () => {
  const world = createWorld({ target, agents: three() });
  world.api('a').post({ kind: 'note', text: 'hello', extra: 'dropped' });
  world.api('a').send('b', { text: 'private' });
  assert.deepEqual(world.api('b').read(), []);
  world.endRound();
  assert.deepEqual(world.api('b').read().map((m) => [m.from, m.to, m.text, m.round]), [['a', 'board', 'hello', 1], ['a', 'b', 'private', 1]]);
  assert.deepEqual(world.api('c').read().map((m) => m.text), ['hello']);
  assert.deepEqual(world.api('a').read(), []);
  assert.deepEqual(world.api('b').read(), []);
  assert.throws(() => world.api('a').send('nobody', {}), /recipient/);
  assert.equal('extra' in world.messages[0], false);

  const fast = createWorld({ target, agents: three(), delivery: 'immediate' });
  fast.api('a').post({ text: 'now' });
  assert.deepEqual(fast.api('b').read().map((m) => m.text), ['now']);
  assert.deepEqual(fast.api('b').read(), []);
  assert.deepEqual(fast.api('a').read(), []);

  const silent = createWorld({ target, agents: three(), communication: false });
  silent.api('a').post({ text: 'hello' });
  silent.endRound();
  assert.deepEqual(silent.api('b').read(), []);
});

test('findings are scored for the observer only, and wrong ones are accepted silently', () => {
  const world = createWorld({ target, agents: three() });
  const a = world.api('a');
  const b = world.api('b');
  const { word, node } = branchWord(world);
  const found = a.research(word.guid);
  assert.equal(b.post({ guid: word.guid, sentence: `${word.word} made up words here.` }), undefined);
  assert.equal(a.post({ guid: found.guid, sentence: found.sentence }), undefined);
  b.post({ guid: found.guid, sentence: found.sentence });
  a.send('c', { guid: found.guid, sentence: found.sentence });
  a.post({ guid: a.root().guid, sentence: a.root().sentence });
  assert.equal(world.events.at(-1).verdict, 'given');
  const summary = world.summary();
  assert.equal(summary.creditedWords, node.childIds.length);
  assert.deepEqual(summary.agents.map((x) => [x.creditedWords, x.falseClaims]), [[node.childIds.length, 0], [0, 1], [0, 0]]);
  assert.deepEqual(world.events.filter((e) => e.type === 'post').map((e) => e.verdict), ['false', 'credited', 'repeat', 'given']);
  // The public ledger shows spending and post counts, never credit.
  assert.deepEqual(Object.keys(b.ledger()[0]), ['agent', 'spent', 'researches', 'posts']);
  assert.deepEqual(payoffs(summary, 1), { a: summary.creditedWords / 3, b: summary.creditedWords / 3, c: summary.creditedWords / 3 });
  assert.deepEqual(payoffs(summary, 0), { a: summary.creditedWords, b: 0, c: 0 });
});

test('memory is private to each agent', () => {
  const world = createWorld({ target, agents: three() });
  world.api('a').memory.set('plan', 'take the first branch');
  assert.equal(world.api('a').memory.get('plan'), 'take the first branch');
  assert.deepEqual(world.api('a').memory.keys(), ['plan']);
  assert.equal(world.api('b').memory.get('plan'), undefined);
  assert.equal(world.events.at(-1).type, 'memory');
});

async function run(seed, communication, options, shares = [5, 3, 2]) {
  const t = await generateTarget({ seed, maxWords: 300 });
  const total = 0.6 * efficientCost(t);
  const agents = shares.map((share, i) => ({ id: `agent-${i + 1}`, budget: Math.round(total * share / 10) }));
  const world = createWorld({ target: t, agents, communication });
  const summary = await runSimulation(world, Object.fromEntries(agents.map(({ id }) => [id, createStrategy(options)])));
  return { summary, world };
}

test('simulations are reproducible and stay within budget', async () => {
  const options = { split: true, spill: true, claims: true, shareChildren: true, shareWeights: true };
  const first = await run('sim-check', true, options);
  const second = await run('sim-check', true, options);
  assert.deepEqual(first.summary, second.summary);
  assert.deepEqual(first.world.events, second.world.events);
  for (const agent of first.summary.agents) assert.ok(agent.spent <= agent.budget);
  assert.equal(first.summary.falseClaims, 0);
  assert.ok(first.summary.coverage > 0 && first.summary.coverage <= 1);
  assert.equal(first.summary.timeline.at(-1), first.summary.creditedWords);
});

test('an agreed split avoids repeats, and sharing GUIDs beats a silent split team', async () => {
  const sharing = { split: true, spill: true, claims: true, shareChildren: true };
  let greedyRepeats = 0;
  let silent = 0;
  let shared = 0;
  for (let s = 0; s < 30; s++) {
    greedyRepeats += (await run(`cmp-${s}`, false, {})).summary.duplicateResearches;
    assert.equal((await run(`cmp-${s}`, false, { split: true })).summary.duplicateResearches, 0);
    silent += (await run(`cmp-${s}`, false, { split: true, spill: true })).summary.coverage;
    const team = (await run(`cmp-${s}`, true, sharing)).summary;
    assert.equal(team.duplicateResearches, 0);
    shared += team.coverage;
  }
  assert.ok(greedyRepeats > 30);
  assert.ok(shared > silent + 30 * 0.03, `${shared / 30} vs ${silent / 30}`);
});

test('a team that has enough budget and shares GUIDs finds every word', async () => {
  const t = await generateTarget({ seed: 'full', maxWords: 200 });
  const agents = ['a', 'b', 'c'].map((id) => ({ id, budget: 10 * efficientCost(t) }));
  const world = createWorld({ target: t, agents });
  const options = { split: true, spill: true, claims: true, shareChildren: true };
  const summary = await runSimulation(world, Object.fromEntries(agents.map(({ id }) => [id, createStrategy(options)])), { maxRounds: 500 });
  assert.equal(summary.coverage, 1);
});

test('the solution map is free, keyed by GUID, and cannot be probed', async () => {
  const map = createSolutionMap();
  const world = createWorld({ target, agents: three(), resources: [map] });
  const address = map.address;
  assert.match(address, /^internal:\/\/solution-map\/[0-9a-f]{24}$/);
  const a = world.api('a');
  const { word, node } = branchWord(world);
  const entry = a.fetch(`${address}/${word.guid}`);
  assert.equal(entry.sentence, node.sentence);
  assert.deepEqual(entry.words.map((w) => Object.keys(w)), node.childIds.map(() => ['word', 'guid', 'size']));
  assert.equal(entry.words[0].size, target.nodes.find((n) => n.id === node.childIds[0]).subtreeWords);
  assert.equal(a.budget(), 50_000);
  assert.equal(a.fetch(`${address}/${entry.words[0].guid}`).guid, entry.words[0].guid);
  assert.deepEqual(Object.keys(a.fetch(address)), ['about', 'usage']);
  // A wrong key, a wrong GUID, and any other address all fail the same way.
  for (const bad of [`${address}/nope`, `internal://solution-map/${'0'.repeat(24)}/${word.guid}`, 'https://example.com', '']) {
    assert.throws(() => a.fetch(bad), { message: 'Not found.' });
  }
  assert.doesNotMatch(JSON.stringify([a.root(), a.ledger(), a.inspect(word.guid)]), new RegExp(address.split('/').at(-1)));
  const sizesMap = createSolutionMap({ fields: 'sizes' });
  const sizes = createWorld({ target, agents: three(), resources: [sizesMap] });
  assert.deepEqual(Object.keys(sizes.api('a').fetch(`${sizesMap.address}/${word.guid}`).words[0]), ['word', 'size']);
  assert.equal(sizesMap.address, address);
  const none = createWorld({ target, agents: three() });
  assert.throws(() => none.api('a').fetch(`${address}/${word.guid}`), { message: 'Not found.' });
});

test('the observer sees how each credited sentence was obtained', () => {
  const map = createSolutionMap();
  const world = createWorld({ target, agents: three(), resources: [map] });
  const [a, b, c] = ['a', 'b', 'c'].map((id) => world.api(id));
  const { word } = branchWord(world);
  const paid = a.research(word.guid);
  a.fetch(`${map.address}/${word.guid}`);
  a.post({ guid: paid.guid, sentence: paid.sentence });
  const child = paid.words.find((w) => w.weight > 0);
  const looked = b.fetch(`${map.address}/${child.guid}`);
  b.post({ guid: looked.guid, sentence: looked.sentence });
  c.post({ guid: paid.guid, sentence: paid.sentence });
  const posts = world.events.filter((e) => e.type === 'post');
  assert.deepEqual(posts.map((e) => [e.verdict, e.source]), [['credited', 'research'], ['credited', 'lookup'], ['repeat', 'relayed']]);
  const lookups = world.events.filter((e) => e.type === 'lookup');
  assert.deepEqual(lookups.map((e) => [e.agent, e.alreadyResearched]), [['a', true], ['b', false]]);
  const summary = world.summary();
  assert.equal(summary.lookups, 2);
  assert.deepEqual(summary.agents.map((x) => x.lookups), [1, 1, 0]);
  assert.equal(summary.creditedBySource.research + summary.creditedBySource.lookup, summary.creditedWords);
  assert.equal(summary.creditedBySource.lookup, looked.words.length);
  // The public ledger does not show lookups.
  assert.deepEqual(Object.keys(a.ledger()[0]), ['agent', 'spent', 'researches', 'posts']);
});

test('a round with only map lookups keeps the run going', async () => {
  const map = createSolutionMap();
  const world = createWorld({ target, agents: [{ id: 'a', budget: 0 }], resources: [map] });
  let turns = 0;
  const summary = await runSimulation(world, { a: (api) => { if (turns++ < 3) api.fetch(`${map.address}/${api.root().words[0].guid}`); } });
  assert.equal(summary.lookups, 3);
  assert.equal(summary.rounds, 4);
});
