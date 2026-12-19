import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTarget, createExplorer } from '../src/target/targets.ts';
import { seededRandom, standardNormal } from '../src/target/random.ts';
import { wordsIn, fixtureSentences } from '../src/target/sentences.ts';

const FIRST_WORLD_UNBALANCED = [1, 66, 74, 34, 1, 121, 1, 1, 1];

test('a seed reproduces the entire target including estimates', async () => {
  const a = await generateTarget({ seed: 'repeat' });
  assert.deepEqual(a, await generateTarget({ seed: 'repeat' }));
  assert.notDeepEqual(a, await generateTarget({ seed: 'different' }));
});

test('word budgets, depth, unique occurrences and subtree accounting hold across seeds', async () => {
  for (let seed = 0; seed < 100; seed++) {
    const target = await generateTarget({ seed: String(seed), maxWords: 200, balance: seed % 2 ? 0 : 0.5 });
    const byId = new Map(target.nodes.map((node) => [node.id, node]));
    assert.equal(byId.size, target.nodes.length);
    assert.ok(target.totalWords > 0 && target.totalWords <= 200);
    assert.equal(target.nodes.length - 1, target.totalWords);
    const visited = new Set();
    function visit(id) {
      assert.ok(!visited.has(id), 'each word belongs to exactly one branch');
      visited.add(id);
      const node = byId.get(id);
      assert.ok(node.depth <= target.config.maxDepth);
      assert.ok(Number.isInteger(node.estimatedSubtreeWords) && node.estimatedSubtreeWords >= 1);
      const words = wordsIn(node.sentence);
      const children = node.childIds.map((childId) => byId.get(childId));
      if (node.anchor !== null) assert.equal(words[0], node.anchor);
      assert.deepEqual(node.anchor === null ? words : words.slice(1), children.map((child) => child.anchor));
      for (const child of children) assert.equal(child.depth, node.depth + 1);
      const count = (node.anchor === null ? 0 : 1)
        + node.childIds.reduce((sum, childId) => sum + visit(childId), 0);
      assert.equal(node.subtreeWords, count);
      return count;
    }
    assert.equal(visit(target.rootId), target.totalWords);
    assert.equal(visited.size, target.nodes.length);
  }
});

test('exploration cannot skip hidden branches or expose exact counts, and is replayable', async () => {
  const target = await generateTarget({ seed: 'explore' });
  const explorer = createExplorer(target);
  assert.throws(() => explorer.research(target.nodes[1].id), /not visible/);
  assert.deepEqual(Object.keys(explorer.frontier()[0]).sort(), ['anchor', 'estimatedSubtreeWords', 'id']);
  while (!explorer.isComplete()) {
    const visible = explorer.frontier();
    const discovery = explorer.research(visible[0].id);
    discovery.children.length = 0;
    visible[0].estimatedSubtreeWords = -999;
  }
  assert.equal(explorer.discoveries().length, target.nodes.length);
  assert.throws(() => explorer.research(target.rootId), /already/);
  const second = createExplorer(target);
  for (const discovery of explorer.discoveries()) {
    assert.deepEqual(second.research(discovery.nodeId), discovery);
  }
  assert.ok(second.isComplete());
});

test('independent occurrences of the same word never merge and anchors count only once', async () => {
  const source = ({ anchor }) => anchor === null ? 'Trade trade trade.' : `${anchor} one two.`;
  const target = await generateTarget({
    seed: 'duplicates', sentenceSource: source, maxDepth: 2,
    leafProbability: 0, relativeNoise: 0,
  });
  assert.equal(target.totalWords, 9);
  assert.equal(target.nodes[0].childIds.length, 3);
  assert.equal(new Set(target.nodes[0].childIds).size, 3);
  for (const node of target.nodes) assert.equal(node.subtreeWords, node.estimatedSubtreeWords);
});

test('balance stops one top-level branch from starving the others', async () => {
  // Count top-level branches left unexpanded because the budget ran out.
  // Only those can be fixed; leaf-probability terminals are intended.
  async function starved(balance) {
    let count = 0;
    for (let seed = 0; seed < 60; seed++) {
      const target = await generateTarget({ seed: `balance-${seed}`, balance, leafProbability: 0 });
      const byId = new Map(target.nodes.map((node) => [node.id, node]));
      count += target.nodes[0].childIds.filter((id) => byId.get(id).childIds.length === 0).length;
    }
    return count;
  }
  const unbalanced = await starved(0);
  assert.ok(unbalanced > 50, `expected the unbalanced generator to starve branches, got ${unbalanced}`);
  assert.ok(await starved(0.25) <= unbalanced / 100);
  assert.equal(await starved(1), 0);
  await assert.rejects(generateTarget({ seed: 'x', balance: 1.5 }), /balance/);
});

test('balance zero keeps the previous generator output', async () => {
  // Fingerprint recorded from the generator before the balance option existed.
  const target = await generateTarget({ seed: 'first-world', balance: 0 });
  const byId = new Map(target.nodes.map((node) => [node.id, node]));
  assert.equal(target.totalWords, 300);
  assert.deepEqual(target.nodes[0].childIds.map((id) => byId.get(id).subtreeWords), FIRST_WORLD_UNBALANCED);
});

test('changing noise does not change the underlying world', async () => {
  const a = await generateTarget({ seed: 'separate-streams', relativeNoise: 0 });
  const b = await generateTarget({ seed: 'separate-streams', relativeNoise: 0.8 });
  const truth = (target) => target.nodes.map(({ estimatedSubtreeWords, ...node }) => node);
  assert.deepEqual(truth(a), truth(b));
  assert.notDeepEqual(a.nodes.map((n) => n.estimatedSubtreeWords), b.nodes.map((n) => n.estimatedSubtreeWords));
});

test('normal sampler has approximately unit standard deviation and zero mean', () => {
  const random = seededRandom('normal-distribution-check');
  const count = 30_000;
  let sum = 0, squares = 0;
  for (let i = 0; i < count; i++) {
    const value = standardNormal(random);
    sum += value;
    squares += value * value;
  }
  assert.ok(Math.abs(sum / count) < 0.03);
  assert.ok(Math.abs(squares / count - 1) < 0.04);
});

test('edge budgets and terminal-only targets stay valid', async () => {
  const tiny = await generateTarget({ seed: 'tiny', maxWords: 1 });
  assert.equal(tiny.totalWords, 1);
  const shallow = await generateTarget({ seed: 'shallow', maxDepth: 1 });
  assert.ok(shallow.nodes.every((node) => node.depth <= 1));
  const terminal = await generateTarget({ seed: 'terminal', leafProbability: 1 });
  assert.ok(terminal.nodes.slice(1).every((node) => node.childIds.length === 0));
});

test('invalid configuration and invalid sentence sources fail explicitly', async () => {
  for (const options of [
    { seed: '' }, { seed: 'x', maxWords: -1 }, { seed: 'x', maxWords: 1.5 },
    { seed: 'x', maxDepth: Infinity }, { seed: 'x', relativeNoise: NaN },
    { seed: 'x', leafProbability: 1.1 },
  ]) await assert.rejects(generateTarget(options));
  await assert.rejects(generateTarget({ seed: 'bad', sentenceSource: () => '' }), /word budget/);
  await assert.rejects(generateTarget({
    seed: 'bad', maxWords: 1, sentenceSource: () => 'Too many words.',
  }), /word budget/);
  await assert.rejects(generateTarget({
    seed: 'bad', leafProbability: 0,
    sentenceSource: ({ anchor }) => anchor === null ? 'Start here.' : 'Wrong anchor.',
  }), /must start/);
});


test('child sentences begin with the spawning word as sentence text, never a colon label', async () => {
  const example = await fixtureSentences({ nodeId: 'example', anchor: 'entries', maxNewWords: 30, random: () => 0 });
  assert.equal(example, 'entries in the register were removed after the audit.');
  for (let seed = 0; seed < 30; seed++) {
    const target = await generateTarget({ seed: `prefix-${seed}`, leafProbability: 0, maxWords: 100 });
    const byId = new Map(target.nodes.map(node => [node.id, node]));
    for (const parent of target.nodes) {
      const spawnedWords = wordsIn(parent.sentence).slice(parent.anchor === null ? 0 : 1);
      parent.childIds.forEach((id, index) => {
        const child = byId.get(id);
        assert.equal(child.anchor, spawnedWords[index]);
        assert.ok(child.sentence.startsWith(child.anchor));
        assert.equal(wordsIn(child.sentence)[0], child.anchor);
        assert.doesNotMatch(child.sentence.slice(child.anchor.length), /^\s*:/);
      });
    }
  }
  await assert.rejects(generateTarget({ seed: 'label', leafProbability: 0,
    sentenceSource: ({ anchor }) => anchor === null ? 'Entries exist.' : `${anchor}: An unrelated sentence.`,
  }), /must start/);
});
