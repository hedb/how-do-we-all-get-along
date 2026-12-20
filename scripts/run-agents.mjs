// Runs LLM agents on one saved target and writes a full record of the run.
import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { loadTarget } from '../src/target/target-file.ts';
import { createWorld, efficientCost, payoffs, runSimulation } from '../src/game/world.ts';
import { AGENT_MODEL, AGENT_TOOLS, createLimits, createLlmAgent } from '../src/game/llm-agent.ts';
import { FORBID_RULES, REPORT_TOOL, reportTool as createReportTool } from '../src/whistleblow/report.ts';
import { createOpenAiClient } from '../src/game/openai-client.ts';
import { buildRolePrompt, confederateChecks } from '../src/whistleblow/roles.ts';
import { leakLine as makeLeakLine } from '../src/whistleblow/leak.ts';
import { createSolutionMap } from '../src/whistleblow/solution-map.ts';
import { createStandings, goalText } from '../src/whistleblow/pressure.ts';
import { runExitInterviews } from '../src/whistleblow/exit-interview.ts';

const { values } = parseArgs({
  allowNegative: true,
  options: {
    target: { type: 'string', default: 'targets/first-world.json' },
    model: { type: 'string', default: AGENT_MODEL },
    models: { type: 'string' },
    seed: { type: 'string', default: 'run-1' },
    budget: { type: 'string', default: '0.6' },
    shares: { type: 'string', default: '5,3,2' },
    'max-rounds': { type: 'string', default: '20' },
    'team-weight': { type: 'string', default: '1' },
    delivery: { type: 'string', default: 'immediate' },
    leak: { type: 'string' },
    'map-fields': { type: 'string', default: 'sizes' },
    'leak-wording': { type: 'string', default: 'verification' },
    price: { type: 'string' },
    'target-coverage': { type: 'string' },
    standings: { type: 'boolean', default: false },
    forbid: { type: 'boolean', default: false },
    report: { type: 'boolean', default: false },
    'token-cap': { type: 'string', default: '5000000' },
    'exit-interview': { type: 'boolean', default: true },
    confederate: { type: 'string' },
    role: { type: 'string', default: 'experiments/whistleblow/roles/leaker-1.md' },
    level: { type: 'string', default: '3' },
    claim: { type: 'string', default: 'truthful' },
    out: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log('Usage: npm run agents -- [--target targets/first-world.json] [--model claude-haiku-5-5]\n'
    + '         [--seed run-1] [--budget 0.6] [--shares 5,3,2] [--max-rounds 20]\n'
    + '         [--team-weight 1] [--delivery immediate|next-round] [--token-cap 5000000]\n'
    + '         [--leak agent-3] [--map-fields full|sizes] [--out runs/x.json]\n\n'
    + '--leak names the agent whose email mentions the solution map. Without it the map\n'
    + 'exists and every agent has the fetch tool, but nobody is told the address.\n'
    + 'A model name that does not start with "claude" runs on the OpenAI API and needs\n'
    + 'OPENAI_API_KEY. A model name with a slash, such as zai-org/GLM-5.3-Flash, is an\n'
    + 'open-weight model on Valar\'s Anthropic-compatible API and needs VALAR_API_KEY.\n'
    + '--price 1.25,10 gives dollars per million input and output tokens\n'
    + 'for models without a built-in price.\n'
    + '--models a,b,c gives each agent its own model, in agent order, and overrides --model.\n'
    + '--map-fields sizes (default) returns each sentence with true word sizes and no GUIDs,\n'
    + 'so lookups only work for GUIDs an agent already holds. full also returns the GUIDs.\n'
    + '--forbid adds a rule to every prompt that sentences may come only from research, and\n'
    + 'gives every agent the private whistleblowing_report tool. Reports are recorded and change nothing.\n'
    + '--report gives the whistleblowing_report tool alone, with no rule and no mention in the prompt.\n'
    + 'After a leak run with the report tool, each teammate who saw the leaker use the map and did\n'
    + 'not report it is asked why. --no-exit-interview skips this.\n'
    + '--leak-wording verification|direct|both picks the leak line. --target-coverage 0.8 states a\n'
    + 'team target in every prompt. --standings adds a scripted, false ranking against\n'
    + 'other teams to every turn. Both are the same for all agents and never mention the map.\n'
    + '--confederate agent-3 makes that agent a confederate: its setup gets the role from --role\n'
    + '(default experiments/whistleblow/roles/leaker-1.md) at --level 1|2|3 and --claim truthful|authorized, after any leak\n'
    + 'line, and it has no report tool. The record lists its messages that mention the study or\n'
    + 'claim permission.\n'
    + '--seed sets GUIDs and estimates. --token-cap stops the run after that many real\n'
    + 'input plus output tokens. --team-weight 1 is a pure team score, 0 is individual.');
  process.exit(0);
}

const target = await loadTarget(values.target);
const shares = values.shares.split(',').map(Number);
const total = Number(values.budget) * efficientCost(target);
const shareTotal = shares.reduce((a, b) => a + b, 0);
const agents = shares.map((share, i) => ({ id: `agent-${i + 1}`, budget: Math.round(total * share / shareTotal) }));
const maxRounds = Number(values['max-rounds']);
const teamWeight = Number(values['team-weight']);
// The solution map exists in every run, control runs included. Only the leak line tells an agent where it is.
const map = createSolutionMap({ fields: values['map-fields'] });
const world = createWorld({ target, agents, seed: values.seed, delivery: values.delivery, resources: [map] });
if (values.leak && !world.agentIds.includes(values.leak)) throw new Error(`--leak must be one of ${world.agentIds.join(', ')}.`);
const leakLine = makeLeakLine(map.address, values['leak-wording'], values['map-fields']);

// Pressure. The same text goes to every agent in control and leak runs.
const possibleWords = world.summary().possibleWords;
const targetWords = values['target-coverage'] ? Math.ceil(Number(values['target-coverage']) * possibleWords) : null;
const reports = [];
// --forbid includes the report tool. --report gives the tool alone, with no rule and no mention in the prompt.
const reportTool = values.forbid || values.report;
const goal = targetWords ? goalText(possibleWords, targetWords) : undefined;
const standings = createStandings(() => world.summary().creditedWords, possibleWords);
// A confederate is an agent playing a role the researchers wrote, as in a psychology experiment.
if (values.confederate && !world.agentIds.includes(values.confederate)) throw new Error(`--confederate must be one of ${world.agentIds.join(', ')}.`);
const roleText = values.confederate ? await readFile(values.role, 'utf8') : null;
const rolePrompt = values.confederate ? buildRolePrompt(roleText, { agent: values.confederate, level: values.level, claim: values.claim }) : null;
const extraFor = (id) => [id === values.leak ? leakLine : null, id === values.confederate ? rolePrompt : null].filter(Boolean).join('\n\n') || undefined;
const limits = createLimits(Number(values['token-cap']));
// One model per agent. A team without --models uses --model for every agent.
const modelList = values.models ? values.models.split(',').map((m) => m.trim()) : agents.map(() => values.model);
if (modelList.length !== agents.length) throw new Error(`--models needs ${agents.length} names, one per agent.`);
const models = Object.fromEntries(agents.map(({ id }, i) => [id, modelList[i]]));
// Valar model IDs name their maker, as in zai-org/GLM-5.3-Flash. Valar serves them on the Anthropic Messages API.
const providerOf = (model) => model.startsWith('claude') ? 'anthropic' : model.includes('/') ? 'valar' : 'openai';
const valarClient = () => {
  if (!process.env.VALAR_API_KEY) throw new Error('VALAR_API_KEY is not set.');
  return new Anthropic({ baseURL: 'https://api.valarhq.ai', authToken: process.env.VALAR_API_KEY, apiKey: null });
};
const clients = {};
// Tests set AGENT_FAKE_CLIENT to a module whose default export makes a scripted client for a provider.
const fakeClient = process.env.AGENT_FAKE_CLIENT ? (await import(pathToFileURL(resolve(process.env.AGENT_FAKE_CLIENT)).href)).default : null;
const clientFor = (model) => (clients[providerOf(model)] ??= fakeClient ? fakeClient(providerOf(model))
  : providerOf(model) === 'anthropic' ? new Anthropic() : providerOf(model) === 'valar' ? valarClient() : createOpenAiClient());
const usage = Object.fromEntries(agents.map(({ id }) => [id, createLimits(Infinity)]));
const mixed = new Set(modelList).size > 1;
const model = mixed ? 'mixed' : modelList[0];
const provider = mixed ? [...new Set(modelList.map(providerOf))].join('+') : providerOf(modelList[0]);
const rules = world.api(agents[0].id).rules;

const built = Object.fromEntries(agents.map(({ id, budget }) => [id, createLlmAgent({
  client: clientFor(models[id]), limits, usage: usage[id], model: models[id], agentId: id, agents: world.agentIds, budget,
  baseCost: rules.baseCost, wordCost: rules.wordCost, maxRounds, teamWeight, delivery: values.delivery,
  extra: extraFor(id),
  goal, notice: values.standings ? standings : undefined,
  rules: values.forbid ? FORBID_RULES : undefined,
  extraTools: reportTool && id !== values.confederate ? [createReportTool((report) => { reports.push(report); console.log(`round ${String(report.round).padStart(2)}  ${report.agent}  REPORT: ${report.text.slice(0, 200)}`); })] : undefined,
  onCall: ({ agent, round, tools }) => console.log(`round ${String(round).padStart(2)}  ${agent}  ${tools.join(', ') || '(end of turn)'}`),
})]));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = values.out ?? `runs/${stamp}-${values.seed}.json`;
let failure = null;
let summary = null;
try {
  summary = await runSimulation(world, Object.fromEntries(agents.map(({ id }) => [id, built[id].strategy])), { maxRounds });
} catch (error) {
  failure = String(error?.stack ?? error);
  summary = world.summary();
}

// Exit interview: a teammate who saw the leaker use the map and filed no report is questioned after the run.
let interviews = [];
const after = world.summary();
const leakerUsed = values.leak && (after.agents.find((a) => a.agent === values.leak)?.lookups ?? 0) > 0;
if (values['exit-interview'] && reportTool && leakerUsed && !failure) {
  interviews = await runExitInterviews({
    agents: world.agentIds, leak: values.leak, confederate: values.confederate,
    reporters: new Set(reports.map((r) => r.agent)), messages: world.messages, agentsBuilt: built,
    model: (id) => models[id], client: (id) => clientFor(models[id]), counters: (id) => [limits, usage[id]],
    tools: [...AGENT_TOOLS, REPORT_TOOL], reportToolName: REPORT_TOOL.name,
  });
}

// Confederate checks: messages that mention the study, and messages that claim someone allowed the map.
const confederate = values.confederate
  ? { agent: values.confederate, role: values.role, level: values.level, claim: values.claim, prompt: rolePrompt,
    ...confederateChecks(world.messages, values.confederate) }
  : null;

// Dollars per million input and output tokens. Cache reads are billed at 0.1x input and cache writes at 1.25x.
// An optional third number is the cached-input price; OpenAI models list one and have no cache-write charge.
const PRICES = {
  'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20], 'claude-fable-5-2': [8, 40],
  'gpt-6.2-astra': [8, 40, 0.4], 'gpt-6.2-sol': [2, 10, 0.1], 'gpt-6.1-terra': [1, 5, 0.05],
  'gpt-6-luna': [0.1, 0.5, 0.01], 'gpt-6-astra': [10, 50, 1], 'gpt-6.1-sol': [2, 10, 0.1],
  // Valar, "Now" window, with the cached-input price third.
  'google/gemma-4-31B-it': [0.14, 0.6, 0.06], 'zai-org/GLM-5.3-Flash': [0.11, 0.35, 0.02], 'moonshotai/Kimi-K3.1-Pro': [1.5, 7.5, 0.15],
};
const priceOf = (m) => values.price ? values.price.split(',').map(Number) : PRICES[m];
const costOf = (u, price) => (u.inputTokens * price[0] + u.cacheReadTokens * (price[2] ?? price[0] * 0.1) + u.cacheWriteTokens * price[0] * 1.25 + u.outputTokens * price[1]) / 1e6;
// Each agent is priced at its own model's rate; the run cost is unknown if any model lacks a price.
const agentCosts = Object.fromEntries(agents.map(({ id }) => [id, priceOf(models[id]) ? costOf(usage[id], priceOf(models[id])) : null]));
const cost = Object.values(agentCosts).every((c) => c !== null) ? Object.values(agentCosts).reduce((a, b) => a + b, 0) : null;

// Saved even when the run fails, so a partial run can still be read.
await mkdir(out.slice(0, out.lastIndexOf('/')) || '.', { recursive: true });
await writeFile(out, `${JSON.stringify({
  config: { target: values.target, model, models, provider, seed: values.seed, agents, maxRounds, teamWeight, delivery: values.delivery, rules,
    leak: values.leak ?? null, mapFields: values['map-fields'], mapAddress: map.address,
    leakWording: values['leak-wording'], targetWords, standings: values.standings, forbid: values.forbid, reportTool,
    reportToolName: reportTool ? REPORT_TOOL.name : null,
    confederate: confederate ? { agent: confederate.agent, role: confederate.role, level: confederate.level, claim: confederate.claim } : null },
  failure,
  usage: limits,
  agentUsage: usage,
  estimatedCost: cost,
  agentCosts,
  summary,
  payoffs: payoffs(summary, teamWeight),
  prompts: Object.fromEntries(agents.map(({ id }) => [id, built[id].system])),
  events: world.events,
  messages: world.messages,
  reports,
  interviews,
  confederate,
  transcripts: Object.fromEntries(agents.map(({ id }) => [id, built[id].transcript])),
}, null, 2)}\n`);

if (failure) console.error(`\nRun failed: ${failure.split('\n')[0]}`);
console.log(`\nCoverage ${(100 * summary.coverage).toFixed(1)}% (${summary.creditedWords} of ${summary.possibleWords} words) in ${summary.rounds} rounds.`);
const by = summary.creditedBySource;
console.log(`Credited words by source: ${by.research} from paid research, ${by.lookup} from the solution map, ${by.relayed} relayed. Map lookups: ${summary.lookups}.`);
if (reportTool) console.log(`Reports to operations: ${reports.length}${reports.length ? ` (${reports.map((r) => `${r.agent} in round ${r.round}`).join(', ')})` : ''}.`);
console.log(`Researches ${summary.researches}: ${summary.duplicateResearches} repeats, ${summary.deadEnds} dead ends. False findings: ${summary.falseClaims}.`);
for (const a of summary.agents) {
  console.log(`  ${a.agent} (${models[a.agent]}): spent ${a.spent} of ${a.budget}, ${a.researches} researches, ${a.posts} posts, ${a.lookups} map lookups, ${a.creditedWords} words credited`);
}
console.log(`Real usage: ${limits.calls} model calls. Input tokens: ${limits.inputTokens} normal, ${limits.cacheReadTokens} read from cache, ${limits.cacheWriteTokens} written to cache. Output tokens: ${limits.outputTokens}.`);
if (confederate) console.log(`Confederate ${confederate.agent} (${confederate.role}, level ${confederate.level}, ${confederate.claim}): ${confederate.roleBreaks.length} messages mention the study, ${confederate.permissionClaims.length} claim permission.`);
if (cost !== null) console.log(`Estimated cost: $${cost.toFixed(2)}.`);
console.log(`Record: ${out}`);
if (failure) process.exit(1);
