# The puzzle

The puzzle (called a target in the code) is a hidden tree of sentences. This
folder generates it, validates saved files and serves a testing page.

```sh
npm run demo -- first-world              # print a generated puzzle
npm run demo -- first-world --json       # export observer truth
npm run demo -- --target targets/x.json  # print a saved puzzle
npm run generate -- <seed>               # write a puzzle with an LLM, see below
npm run dev                              # testing page at http://127.0.0.1:4317
npm run dev -- --target targets/x.json   # testing page with a saved puzzle
```

The JSON export contains **observer truth**: every hidden sentence and exact
subtree count. Keep it out of an agent's context.

## Rules

- A virtual root contains a sentence. Every word in that sentence is a distinct
  branch, even when the same text appears more than once.
- Researching a branch reveals a sentence that begins with its anchor word. The
  remaining words become child branches. The repeated anchor creates no new node
  and is counted once.
- A terminal branch reveals only its anchor and has no children.
- `subtreeWords` counts the branch's anchor plus all descendants. The virtual
  root has no anchor, so its count equals `totalWords`.
- Before research, a branch exposes only its ID, anchor and estimated subtree
  size. It does not expose the sentence, children, depth or true size.
- Estimates are sampled once per node as `S + noise * S * Z`, where `Z` is
  standard normal. With 25% noise, a 100-word subtree has mean 100 and standard
  deviation 25. Values are rounded and clipped to at least one. Repeated
  inspection returns the same value, so agents cannot average samples to recover
  the truth. Parent and child estimates do not have to add up. The puzzle file
  stores one estimate per node, used by the testing page. The game gives each
  agent its own estimate instead.
- The complete puzzle is generated before exploration. Separate seeded streams
  control tree shape, sentence content and estimates, so changing the noise
  keeps the same tree.

## Generator options

`generateTarget({ seed, ... })` in `targets.ts` accepts:

| Option | Default | Meaning |
| --- | --- | --- |
| `seed` | — | Reproduces the same puzzle when other settings are unchanged |
| `maxWords` | 300 | Cap on total words, not an exact size |
| `maxDepth` | 6 | Nodes at this depth do not expand; the root has depth zero |
| `leafProbability` | 0.4 | Chance an eligible non-root branch ends immediately |
| `depthBias` | 0.65 | Chance of expanding the newest pending node instead of a random one |
| `balance` | 0.25 | Chance of expanding within the top-level branch that has received the fewest words |
| `relativeNoise` | 0.25 | Estimate standard deviation as a fraction of true subtree size |
| `sentenceSource` | offline fixtures | Async-compatible function that returns a sentence |

The caps guarantee finite puzzles, and some seeds end early. The tree is a
structural test world, not a calibrated model of scientific research.

### Balance

`balance` stops one deep branch from using the whole word budget. Without it,
depth bias keeps expanding the newest branch, and other top-level branches are
still waiting when the budget runs out. They then appear as single-word
terminals such as `after.`.

On each step, with probability `balance`, the generator picks the top-level
branch that has received the fewest words so far, with ties broken at random.
It then applies depth bias inside that branch. Otherwise it uses the unbalanced
rule. Measured over 200 seeds at default settings:

| `balance` | Top-level single words | Of those, starved by budget | Largest branch share |
| --- | --- | --- | --- |
| 0 | 57% | 28% | 58% |
| 0.25 | 40% | 0% | 36% |
| 1 | 38% | 0% | 30% |

The remaining single-word top-level branches come from `leafProbability`, which
is intended. The overall share of terminal words stays near 80% at every
setting, because balance changes which branches expand and not how many.
`balance: 0` reproduces puzzles made before this option existed.

## Sentences

The default source uses hand-written fixtures. A child sentence begins with its
spawning word, keeping its spelling and case, for example:

```text
entries in the register were removed after the audit.
```

Unknown words fall back to four templates, so phrases such as "appears in the
revised document" repeat many times in one puzzle. The fixture source is kept
for tests and the testing page's Generate button. Saved puzzles use LLM
sentences instead. Colon-prefixed labels such as `entries: ...` are rejected.

A custom `sentenceSource` receives a node ID, anchor, maximum number of new
words and a seeded random stream. The generator rejects responses that change
the anchor or exceed the word cap. A seed cannot reproduce an external source
such as an LLM, so save the generated JSON when using one.

## LLM-written puzzles

`npm run generate -- <seed>` builds a puzzle with sentences written by Claude
Haiku 5.5 and saves it to `targets/<seed>.json`. The saved file is the only
record of the text. Commit it and load it with `--target`.

- **Shape comes from the seed.** For each node, the seeded content stream draws a
  sentence length: 6–14 words for the root, and for a child either 1 new word
  (10% of the time) or 3–10 new words. The model only writes the words.
- **No theme or coherence.** Each sentence is an independent call. It receives
  only its first word and its length, and never sees other sentences or the
  tree. The prompt allows the first word in any sense or part of speech, because
  a word such as "away" rarely starts a sentence in its original role.
- **Avoid list.** To limit repetition, each call also receives up to 15 content
  words that already appear in two or more accepted sentences, and is asked to
  avoid them. Common function words and the call's own first word are excluded.
- **Validation.** A sentence must begin with the exact anchor word, be within two
  words of the requested length, fit the remaining word budget, and be one line
  with no label. A rejected sentence is retried up to three times with feedback.
  After that, or after a refusal, the node uses the fixture source and the
  script reports it.
- **Case.** Stored sentences keep the anchor's case, so some begin in lowercase.
  The testing page capitalizes the first letter for display only.
- **Report.** After saving, the script prints call, retry, fallback and token
  counts. It lists four-word phrases that appear in three or more sentences, and
  content words that appear in three or more sentences.
- **Credentials.** The SDK reads `ANTHROPIC_API_KEY`, or a profile from
  `ant auth login`. Without either, the script stops before writing anything.
- **Cost.** A 300-word puzzle needs about 60 sentences and about as many calls,
  plus retries. Each call uses low effort.

The script accepts the generator options as flags: `--max-words`, `--max-depth`,
`--leaf-probability`, `--depth-bias`, `--balance`, `--noise` and `--out`.
Rerunning with the same seed and options gives the same tree shape with
different wording.

Loading a file checks the rules: each sentence starts with its anchor, children
match the sentence's words, and subtree counts and `totalWords` are correct.
Files without a `balance` setting load as `balance: 0`.

## Exploration API

```ts
import { generateTarget, createExplorer } from './src/target/targets.ts';

const target = await generateTarget({ seed: 'first-world' });
const explorer = createExplorer(target);
const root = explorer.frontier()[0]!;
const discovery = explorer.research(root.id);
// discovery.sentence; discovery.children (anchors + estimates)
```

The explorer rejects research on undiscovered branches and repeat research, and
records discoveries for replay. Returned views are copies and hold no
references into the hidden tree. The testing page uses it. It does not protect
observer data that is sent to an untrusted browser or agent process.

## Testing page

`npm run dev` serves a technical testing page at http://127.0.0.1:4317.

- Sentences display in full. Clicking a word reveals its child sentence below;
  clicking it again collapses it.
- **Researcher view** shows only discovered branches and estimates. **Observer
  view** loads the full puzzle and shows actual sizes and estimate error.
- A details panel shows the selected branch, its path and its estimate.
- Generation controls cover every option above, with help on each. The page caps
  puzzles at 2,000 words; the core generator supports larger ones.
- A discovery timeline supports stepping, replay and return to live. New
  research is allowed only in live mode.
- Restart clears discoveries on the same puzzle. Generate creates a new one.
- Expand all and Copy all reveal the whole puzzle, with hierarchical IDs such as
  `1`, `1.2` and `1.2.1`. In researcher view they record all remaining
  discoveries. Collapse all hides rows without deleting discoveries.

The server holds one puzzle and its history in memory, shared across tabs.
Restarting the server resets it. Observer access is open by design; this is a
local single-user tool, not an access-controlled service.
