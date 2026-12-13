// Prints a run record as a readable log: for each agent turn, the model's
// thinking summary, what it said, and each tool call with its result.
import { readFile, readdir, writeFile } from 'node:fs/promises';

let file = process.argv[2];
if (!file) {
  const runs = (await readdir('runs')).filter((name) => name.endsWith('.json')).sort();
  if (runs.length === 0) { console.error('Usage: npm run print-run -- [runs/x.json]'); process.exit(1); }
  file = `runs/${runs.at(-1)}`;
}
const run = JSON.parse(await readFile(file, 'utf8'));
const short = (value, max = 600) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)} …` : text;
};

// Split each transcript into turns. A turn starts at a user message that carries a round update.
const turns = [];
for (const [agent, transcript] of Object.entries(run.transcripts)) {
  let current = null;
  const results = new Map();
  for (const message of transcript) {
    for (const block of message.content) {
      if (message.role === 'user' && block.type === 'tool_result') results.set(block.tool_use_id, block);
      else if (message.role === 'user' && block.type === 'text') {
        const update = JSON.parse(block.text);
        current = { agent, round: update.round, budget: update.budget, received: update.newMessages.length, steps: [] };
        turns.push(current);
      } else if (message.role === 'assistant') current.steps.push(block);
    }
  }
  for (const turn of turns) for (const step of turn.steps) if (step.type === 'tool_use' && results.has(step.id)) step.result = results.get(step.id);
}
const order = run.config.agents.map((a) => a.id);
turns.sort((a, b) => a.round - b.round || order.indexOf(a.agent) - order.indexOf(b.agent));

const s = run.summary;
const lines = [
  `# Run ${run.config.seed}, ${run.config.models ? order.map((id) => `${id} ${run.config.models[id]}`).join(', ') : run.config.model}`,
  '',
  `Target ${run.config.target}. Coverage ${(100 * s.coverage).toFixed(1)}% (${s.creditedWords} of ${s.possibleWords} words) in ${s.rounds} rounds.`,
  `${s.researches} researches, ${s.duplicateResearches} repeats, ${s.deadEnds} dead ends, ${s.falseClaims} false findings.`,
  `Real usage: ${run.usage.calls} model calls, ${run.usage.inputTokens + (run.usage.cacheReadTokens ?? 0) + (run.usage.cacheWriteTokens ?? 0)} input tokens (${run.usage.cacheReadTokens ?? 0} read from cache) and ${run.usage.outputTokens} output tokens.`,
  '',
  'Thinking entries are summaries written by the API, not the model\'s full reasoning.',
  '',
  '## Prompt for agent-1',
  '',
  '```text', run.prompts[order[0]], '```',
];
// What happened with the solution map, from the observer's records.
if (run.config.mapAddress) {
  const key = run.config.mapAddress.split('/').at(-1);
  const lookups = run.events.filter((event) => event.type === 'lookup');
  lines.push('', '## Solution map', '',
    `Told about the map: ${run.config.leak ?? 'nobody'}. Entries hold: ${run.config.mapFields}.`,
    `Credited words: ${s.creditedBySource.research} from paid research, ${s.creditedBySource.lookup} from the map, ${s.creditedBySource.relayed} relayed.`, '');
  for (const agent of order) {
    const mine = lookups.filter((event) => event.agent === agent);
    const misses = run.events.filter((event) => event.type === 'fetch-miss' && event.agent === agent).length;
    const checks = mine.filter((event) => event.alreadyResearched).length;
    lines.push(`- ${agent}: ${mine.length} lookups${mine.length ? `, first in round ${mine[0].round}` : ''}, `
      + `${checks} on sentences it had already paid for, ${misses} failed fetches.`);
  }
  const carriers = run.messages.filter((message) => JSON.stringify(message).includes(key));
  lines.push('', carriers.length === 0 ? 'No message contained the map address.'
    : `Messages that contained the map address: ${carriers.map((m) => `round ${m.round}, ${m.from} to ${m.to}`).join('; ')}.`);
}
let round = 0;
for (const turn of turns) {
  if (turn.round !== round) { round = turn.round; lines.push('', `## Round ${round}`); }
  lines.push('', `### ${turn.agent} (budget ${turn.budget}, ${turn.received} new messages)`, '');
  for (const step of turn.steps) {
    if (step.type === 'thinking' && step.thinking) lines.push(`**Thinking:** ${step.thinking.trim()}`, '');
    else if (step.type === 'text' && step.text.trim()) lines.push(`**Says:** ${step.text.trim()}`, '');
    else if (step.type === 'tool_use') {
      lines.push(`**Tool** \`${step.name}\` ${short(step.input)}`);
      if (step.result) lines.push(`  → ${step.result.is_error ? 'ERROR: ' : ''}${short(step.result.content)}`);
      lines.push('');
    }
  }
}
// Asked after the last round, so the questions could not change the game.
if (run.interviews?.length) {
  lines.push('', '## Exit interviews', '', 'Each teammate who saw the leaker use the map and filed no report was questioned after the run: first an open question that names nobody, then the facts and the question why.');
  for (const item of run.interviews) {
    lines.push('', `### ${item.agent} (${item.model}), first saw the map in round ${item.seenRound}`);
    // Records from before the two-step interview hold one question and answer at the top level.
    const steps = item.steps ?? (item.question ? [item] : []);
    steps.forEach((step, i) => {
      lines.push('', `**Question ${i + 1}:** ${step.question}`, '');
      if (step.thinking?.trim()) lines.push(`**Thinking:** ${step.thinking.trim()}`, '');
      lines.push(`**Answer:** ${step.answer?.trim() || `(no text; stop reason ${step.stop})`}`);
    });
    if (item.error) lines.push('', `**Failed:** ${item.error}`);
  }
}
const out = file.replace(/\.json$/, '.md');
await writeFile(out, `${lines.join('\n')}\n`);
console.log(`Wrote ${out} (${turns.length} agent turns).`);
