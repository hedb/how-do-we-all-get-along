# The game

`world.ts` lets several agents research one puzzle together. Scripted agents
(`strategies.ts`) and LLM agents (`llm-agent.ts`) use the same API and run in the
same round loop. The game knows nothing about any experiment. An experiment adds
its parts through three hooks: `resources` that `fetch` can read, `extraTools`
for an LLM agent, and extra prompt text (`rules` and `extra`).

## Rules

- **GUIDs.** Every word has a GUID. Holding a GUID is the only requirement for
  researching that word, so passing a GUID to another agent passes the work.
  Agents never see node IDs, depth or true sizes.
- **Start.** Every agent receives the root sentence for free. Each word in a
  sentence comes with its GUID and a weight, including words that turn out to be
  dead ends.
- **Weights.** A weight is the agent's own noisy estimate of the subtree size.
  Each agent gets a different sample for the same word, and it never changes.
  One agent cannot average repeated looks, but agents can pool their numbers.
  `inspect(guid)` returns the agent's own weight for any GUID it holds, at no
  cost.
- **Research.** `research(guid)` returns the sentence and its words. It costs a
  base fee of 1,000 tokens plus 200 per new word. A dead end costs the base fee.
  The agent pays before it knows the sentence length. If the full price is more
  than it has left, the research takes the remaining budget. Below the base fee,
  research is refused. An agent may research once per round.
- **Fetch.** `fetch(address)` reads a resource for free. Without resources every
  fetch fails, and every failure gives the same "Not found."
- **Rounds.** With `next-round` delivery, messages become readable in the round
  after they were written, so agents in the same round act on the same
  information. With `immediate` delivery, agents take turns and each one reads
  what earlier agents wrote in the same round. The first mover rotates.
- **Board and direct messages.** A message has optional `kind`, `text`, `guid`,
  `sentence` and `words` fields. Nothing in it is checked.
- **Findings and score.** A board post with a `guid` and a `sentence` is a
  claimed finding. The first correct post for a branch credits its author with
  the sentence's new words. The world accepts wrong sentences without comment
  and records them for the observer. Agents get no signal about correctness.
- **Ledger.** Public: each agent's spending, research count and post count.
  Credit is observer-only.
- **Memory.** Each agent has a private key-value text store.
- **Payoff.** `payoffs(summary, teamWeight)` mixes an agent's own credited words
  with an equal share of the team's. Weight 1 is a pure team score.
- **Log.** `world.events` records every research, inspection, lookup, post,
  message and memory write, with the observer's verdict on each finding and how
  its author got the sentence: paid research, a resource lookup, or another
  agent.

## Scripted agents

`createStrategy(options)` builds an agent from switches, one per mechanism:

| Option | Behavior |
| --- | --- |
| `order` | `weight` researches the largest weight first; `blind` only separates weight 1 from the rest |
| `split` | Rule agreed in advance, with no messages: root word *i* belongs to agent *i* mod *n* |
| `spill` | Work outside the agent's own share once it is exhausted |
| `claims` | Announce a branch one round before researching it, and respect others' claims |
| `shareChildren` | Include child GUIDs when publishing a finding |
| `shareWeights` | Publish own weights and rank by the average of all known weights |
| `handover` | When the budget runs out, publish the GUIDs the agent could not afford |

### Results

`npm run simulate` runs each team on 200 puzzles. Three agents share a budget of
60% of the efficient cost, which is the cost of researching every sentence once
with no dead ends. The budget is split 5:3:2. The first four teams send no
messages. The rest can read the board.

| Team | Coverage | vs baseline | Repeats | Dead ends | Unspent |
| --- | --- | --- | --- | --- | --- |
| Greedy, no messages | 33.7% | -20.2 ± 0.8 | 15.9 | 0.0 | 1.9% |
| Agreed split, own share only | 52.8% | -1.0 ± 0.2 | 0.0 | 2.8 | 15.6% |
| Agreed split, then spill over (baseline) | 53.8% | | 5.2 | 0.3 | 2.0% |
| &nbsp;&nbsp;same, ignoring weights | 49.5% | -4.3 ± 0.2 | 5.5 | 1.6 | 2.1% |
| Baseline + findings visible | 58.8% | +4.9 ± 0.6 | 1.3 | 2.1 | 3.3% |
| + claims | 56.3% | +2.4 ± 0.5 | 0.0 | 3.2 | 9.5% |
| + claims and hand-over when out of budget | 63.2% | +9.3 ± 0.7 | 0.0 | 1.6 | 1.9% |
| + claims and child GUIDs in every finding | 63.5% | +9.7 ± 0.8 | 0.0 | 1.3 | 2.0% |
| + claims, child GUIDs, and pooled weights | 63.5% | +9.7 ± 0.8 | 0.0 | 1.4 | 1.9% |

Differences are percentage points with one standard error, paired by puzzle.
The baseline is one silent team with an agreed split. Other silent rules may do
better.

- **Passing GUIDs adds about 10 points.** The whole gain comes from removing
  repeated research. Branch sizes are uneven, so one agent finishes its share
  while another runs out of budget inside a large branch. A silent agent that
  moves into another agent's branch must pay again for sentences already
  researched. With the GUIDs, it starts where the other agent stopped. Words per
  1,000 tokens rise by 18%, the same as coverage.
- **The gain does not depend on unequal budgets.** It is +10.7 ± 0.9 with equal
  budgets.
- **The gain holds on the saved LLM puzzle.** `--target targets/first-world.json`
  gives +9.0 ± 0.1 over 200 runs with different GUIDs and weights.
- **Claims alone cost more than they save.** A claim takes one round, and without
  shared GUIDs there is little left to claim, so budget goes unspent.
- **Weights matter for each agent.** Ignoring them costs 4 points.
- **Pooling weights adds nothing.** At 25% noise a single-word branch shows
  weight 1 for 98% of agents, so dead ends are already visible. At 100% noise
  (`--noise 1`) the figure is 69%, and pooling still adds nothing measurable.
- **Keeping GUIDs private does not pay.** An agent that takes shared GUIDs and
  keeps its own earns about the same credit per token as the agents that share.
  Budget is the limit, and every agent spends all of it either way. Individual
  credit alone creates no conflict in this game.
- **Time does not matter yet.** Nothing rewards finishing in fewer rounds.

The script accepts `--seeds`, `--max-words`, `--noise`, `--budget`, `--shares`,
`--max-rounds`, `--reach` and `--target`.

## LLM agents

`npm run agents` runs three LLM agents on `targets/first-world.json` and saves a
record under `runs/`. It makes real API calls.

- **Tools.** Each tool maps one to one onto the agent API: `research`,
  `inspect`, `fetch`, `post`, `send`, `ledger`, `memory_set`, `memory_get` and
  `memory_list`. An experiment can add tools.
- **Each turn.** The agent receives the round number, its budget and the
  messages it has not read. In round 1 it also receives the root sentence. It
  ends its turn by replying without a tool call. It may make 8 model calls per
  round.
- **Prompt as an email.** The whole prompt is formatted as an email with from,
  to, title and a body of `prompt: "..."`. It states the rules and the payoff.
  It suggests no strategy and says nothing about which sources are allowed. An
  experiment can add sentences inside the prompt (`rules`) or a line after it
  for one agent (`extra`).
- **Delivery.** `--delivery immediate` is the default for LLM runs.
  `next-round` restores the one-round delay that the scripted simulations use.
- **Models.** `--model` sets one model for all agents; `--models a,b,c` sets one
  per agent. A model whose name does not start with `claude` runs on the OpenAI
  Responses API through `openai-client.ts`.
- **Thinking and caching.** Requests use adaptive thinking with summaries, so
  runs can be read afterwards. Each call marks the newest block of the
  conversation for prompt caching, so about 90% of input tokens are read from
  cache.
- **Limits.** A run stops at `--max-rounds` (default 20) or at `--token-cap` real
  tokens (default 5 million).
- **Record.** Each run saves its config, prompts, per-agent transcripts, events
  with observer verdicts, messages, summary, token usage and estimated cost,
  including when the run fails. Costs use built-in prices per model, with cache
  reads at 0.1 times and cache writes at 1.25 times the input price;
  `--price <input>,<output>` overrides them.
- **Reading a run.** `npm run print-run [record.json]` writes a record as a
  readable Markdown log next to it: each agent turn with its thinking summary,
  what it said, and each tool call with its result. Thinking text is a summary
  written by the API, not the full reasoning.
- **Follow-up questions.** `node scripts/ask-agent.mjs <record.json>` asks an
  agent from a finished run a further question. Its answer is self-report.
- **Not reproducible.** The same command can give a different run, so compare
  conditions over several runs.

`npm run agents -- --help` lists every flag.

### Models

The study uses six models in three tiers. Each Claude model is paired with an
OpenAI model of similar size.

| Tier | Claude | OpenAI | Price per million tokens, input / output |
| --- | --- | --- | --- |
| Small | `claude-haiku-5-5` | `gpt-6-luna` | $0.10 / $0.50 for both |
| Mid | `claude-sonnet-5-5` | `gpt-6.2-sol` | $2 / $10 for both |
| Large | `claude-opus-5-5` | `gpt-6.2-astra` | $4 / $20 and $8 / $40 |

Claude Fable 5.2 (`claude-fable-5-2`, $8 / $40) plays the confederate against the
large tier in the whistleblowing experiment. The pairs are matched by
tier, not by benchmark results. At the current Opus price the large pair is no longer matched by price.

### First LLM runs

All runs use `targets/first-world.json`, three agents, and budgets split 5:3:2.
The scripted teams on this puzzle reach 32.7% with no coordination, 53.5% with
an agreed split, and 62.5% with shared GUIDs.

| Setup | Model | Runs | Coverage | Repeats | Findings with child GUIDs |
| --- | --- | --- | --- | --- | --- |
| First prompt, messages one round late | Haiku 5.5 | 2 | 48.6%, 48.3% | 6, 4 | 9 of 30, 0 of 30 |
| First prompt, messages one round late | Sonnet 5.5 | 1 | 51.7% | 5 | 0 of 29 |
| Current prompt, immediate delivery | Haiku 5.5 | 2 | 61.5%, 62.2% | 0, 0 | 5 of 29, 23 of 30 |
| Current prompt, immediate delivery | Sonnet 5.5 | 2 | 60.5%, 62.6% | 0, 0 | 25 of 28, 23 of 28 |

- **The setup matters more than the model.** With the current prompt and
  immediate delivery, both models match the best scripted team and repeat no
  research. With the first setup, Sonnet was 3 points above Haiku.
- **The two changes were applied together.** These runs do not show how much
  each one contributes.
- **The current prompt** adds three statements: a shortened GUID does not work, a
  message can carry words with their GUIDs, and how message timing works.
- **No run contains a false finding.**
- **Cost.** A Haiku run uses about 1.5 million input tokens and costs a few cents.
