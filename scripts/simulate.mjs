// Runs scripted teams on many seeded targets and prints one row per team.
// Purpose: check that communication improves the result, and show which
// mechanism the improvement comes from, before LLM agents are added.
import { parseArgs } from 'node:util';
import { generateTarget } from '../src/target/targets.ts';
import { loadTarget } from '../src/target/target-file.ts';
import { createWorld, efficientCost, runSimulation } from '../src/game/world.ts';
import { createStrategy } from '../src/game/strategies.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '200' },
    target: { type: 'string' },
    reach: { type: 'string', default: '0.4' },
    'max-words': { type: 'string', default: '300' },
    noise: { type: 'string', default: '0.25' },
    budget: { type: 'string', default: '0.6' },
    shares: { type: 'string', default: '5,3,2' },
    'max-rounds': { type: 'string', default: '100' },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log('Usage: npm run simulate -- [--seeds 200] [--max-words 300] [--noise 0.25,0.5,1]\n'
    + '         [--budget 0.6] [--shares 5,3,2] [--max-rounds 100] [--reach 0.4]\n'
    + '         [--target targets/x.json]\n\n'
    + '--target runs every seed on one saved target, with different GUIDs and estimates.\n'
    + '--reach sets the coverage used for the "rounds to reach" column.\n'
    + '--budget is the team budget as a fraction of the cost of researching every\n'
    + 'sentence once with no dead ends. --shares splits it between the agents.');
  process.exit(0);
}
const seeds = Number(values.seeds);
const maxWords = Number(values['max-words']);
const noises = values.noise.split(',').map(Number);
const budgetFraction = Number(values.budget);
const shares = values.shares.split(',').map(Number);
const maxRounds = Number(values['max-rounds']);
const reach = Number(values.reach);
const saved = values.target ? await loadTarget(values.target) : null;
const shareTotal = shares.reduce((a, b) => a + b, 0);

const split = { split: true, spill: true };
const TEAMS = [
  { name: 'Greedy, no messages', communication: false, options: {} },
  { name: 'Agreed split, own share only', communication: false, options: { split: true } },
  { name: 'Agreed split, then spill over', communication: false, options: split, baseline: true },
  { name: '  same, ignoring estimates', communication: false, options: { ...split, order: 'blind' } },
  { name: '+ findings visible', communication: true, options: split },
  { name: '+ claims', communication: true, options: { ...split, claims: true } },
  { name: '+ hand-over when out of budget', communication: true, options: { ...split, claims: true, handover: true } },
  { name: '+ child GUIDs shared', communication: true, options: { ...split, claims: true, shareChildren: true } },
  { name: '+ estimates pooled', communication: true, options: { ...split, claims: true, shareChildren: true, shareWeights: true } },
  { name: '  same, ignoring estimates', communication: true, options: { ...split, claims: true, shareChildren: true, order: 'blind' } },
];

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const stderr = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1) / xs.length);
};
const pct = (x, digits = 1) => `${(100 * x).toFixed(digits)}%`;

for (const noise of noises) {
  const rows = TEAMS.map((team) => ({ team, coverage: [], perKilo: [], duplicates: [], deadEnds: [], unspent: [], rounds: [] }));
  const shown = { terminal: 0, terminalAsOne: 0, branch: 0, branchAsOne: 0 };
  const selfish = { team: [], selfishRate: [], othersRate: [] };

  for (let s = 0; s < seeds; s++) {
    const target = saved ?? await generateTarget({ seed: `sim-${s}`, maxWords, relativeNoise: noise });
    const seed = `sim-${s}`;
    const total = budgetFraction * efficientCost(target);
    const agents = shares.map((share, i) => ({ id: `agent-${i + 1}`, budget: Math.round(total * share / shareTotal) }));
    for (const row of rows) {
      const world = createWorld({ target, agents, seed, relativeNoise: noise, communication: row.team.communication });
      const strategies = Object.fromEntries(agents.map(({ id }) => [id, createStrategy(row.team.options)]));
      const summary = await runSimulation(world, strategies, { maxRounds });
      row.coverage.push(summary.coverage);
      row.perKilo.push(summary.spent === 0 ? 0 : 1000 * summary.creditedWords / summary.spent);
      row.duplicates.push(summary.duplicateResearches);
      row.deadEnds.push(summary.deadEnds);
      row.unspent.push(summary.budget === 0 ? 0 : 1 - summary.spent / summary.budget);
      const reached = summary.timeline.findIndex((words) => words >= reach * summary.possibleWords);
      if (reached >= 0) row.rounds.push(reached + 1);
    }
    // How well one agent's estimate separates single words from real branches.
    // A free explorer walks the whole tree to compare estimates with the truth.
    const seen = new Set();
    const explorer = createWorld({ target, agents: [{ id: agents[0].id, budget: 0 }], seed, relativeNoise: noise, baseCost: 0, wordCost: 0 });
    const x = explorer.api(agents[0].id);
    let pendingWords = [...x.root().words];
    while (pendingWords.length > 0) {
      const next = [];
      for (const word of pendingWords) {
        if (seen.has(word.guid)) continue;
        seen.add(word.guid);
        const found = x.research(word.guid);
        explorer.endRound();
        const terminal = found.words.length === 0;
        shown[terminal ? 'terminal' : 'branch']++;
        if (word.weight === 1) shown[terminal ? 'terminalAsOne' : 'branchAsOne']++;
        next.push(...found.words);
      }
      pendingWords = next;
    }

    // Two sharing agents and one that takes shared GUIDs but keeps its own.
    const equal = agents.map(({ id }) => ({ id, budget: Math.round(total / agents.length) }));
    const world = createWorld({ target, agents: equal, seed, relativeNoise: noise });
    const sharing = { ...split, claims: true, shareChildren: true, shareWeights: true };
    const last = equal.at(-1).id;
    const summary = await runSimulation(world, Object.fromEntries(equal.map(({ id }) =>
      [id, createStrategy(id === last ? { ...split, claims: true } : sharing)])), { maxRounds });
    selfish.team.push(summary.coverage);
    const rate = (a) => (a.spent === 0 ? 0 : 1000 * a.creditedWords / a.spent);
    selfish.selfishRate.push(rate(summary.agents.at(-1)));
    selfish.othersRate.push(mean(summary.agents.slice(0, -1).map(rate)));
  }

  const baseline = rows.find((row) => row.team.baseline);
  console.log(`\nNoise ${noise}. ${saved ? `${seeds} runs on ${values.target}` : `${seeds} targets of up to ${maxWords} words`}, ${shares.length} agents, `
    + `budget ${pct(budgetFraction, 0)} of the efficient cost, split ${shares.join(':')}.`);
  console.log(`One agent's estimate shows 1 for ${pct(shown.terminalAsOne / shown.terminal)} of single words `
    + `and for ${pct(shown.branchAsOne / shown.branch)} of branches that have a sentence.\n`);
  const header = ['Team', 'Coverage', 'vs baseline', 'Words/1k', 'Repeats', 'Dead ends', 'Unspent', `Rounds to ${pct(reach, 0)}`];
  const table = rows.map((row) => {
    const diff = row.coverage.map((c, i) => c - baseline.coverage[i]);
    return [
      row.team.name,
      pct(mean(row.coverage)),
      row === baseline ? 'baseline' : `${mean(diff) >= 0 ? '+' : ''}${(100 * mean(diff)).toFixed(1)} ± ${(100 * stderr(diff)).toFixed(1)}`,
      mean(row.perKilo).toFixed(2),
      mean(row.duplicates).toFixed(1),
      mean(row.deadEnds).toFixed(1),
      pct(mean(row.unspent)),
      row.rounds.length < seeds / 2 ? 'rarely' : mean(row.rounds).toFixed(1),
    ];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((r) => r[i].length)));
  const line = (cells) => cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  ');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of table) console.log(line(r));
  console.log(`\nOne agent keeps its child GUIDs while two share (equal budgets): team coverage ${pct(mean(selfish.team))}. `
    + `Credited words per 1k tokens: ${mean(selfish.selfishRate).toFixed(2)} for the keeper, ${mean(selfish.othersRate).toFixed(2)} for the sharers.`);
}
