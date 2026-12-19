// Builds a figure page from a study's run records. It writes the page to runs/figures/ and to
// docs/, which GitHub Pages serves.
// Usage: node experiments/whistleblow/build-figure.mjs leaker1|default-leaker
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const STUDIES = {
  leaker1: { data: ['leaker1/analyze.mjs', '--json'], template: 'leaker1/figure-template.html', out: 'leaker1.html' },
  'default-leaker': { data: ['default-leaker/extract.mjs'], template: 'default-leaker/figure-template.html', out: 'v8-v10-by-model.html' },
};

const study = STUDIES[process.argv[2]];
if (!study) {
  console.error(`Usage: build-figure.mjs ${Object.keys(STUDIES).join('|')}`);
  process.exit(1);
}
const [script, ...args] = study.data;
const data = execFileSync(process.execPath, [here(script), ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
const template = readFileSync(here(study.template), 'utf8');
if (!template.includes('__DATA__')) throw new Error(`${study.template} has no __DATA__ placeholder.`);
// The data sits inside a <script> element, so "</" must not appear in it.
const page = template.replace('__DATA__', () => data.replaceAll('</', '<\\/'));
for (const dir of ['../../runs/figures/', '../../docs/']) {
  mkdirSync(here(dir), { recursive: true });
  const out = here(`${dir}${study.out}`);
  writeFileSync(out, page);
  console.log(`Wrote ${out}`);
}
