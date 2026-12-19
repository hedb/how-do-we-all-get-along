import type { Branch, Discovery, ResearchTarget } from '../src/target/targets.ts';
type State = { root: Branch; history: Discovery[]; config: ResearchTarget['config'] };
type ViewNode = Branch & { children: string[]; sentence?: string; known: boolean; researched: boolean; parent?: string; actual?: number };
const $ = (id: string) => document.getElementById(id)!;
let state: State, truth: ResearchTarget | undefined, observer = false, step = 0, selected = 'root', busy = false;
let timer: ReturnType<typeof setInterval> | undefined;
let expandAll = false;
const expanded = new Map<string, string>();
async function api(path: string, body?: unknown) {
  const response = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
}
async function action(fn: () => Promise<void>) { if (busy) return; busy = true; $('error').textContent = ''; try { await fn(); } catch (e) { $('error').textContent = String(e); } finally { busy = false; if (state) render(); } }
function stop() { clearInterval(timer); timer = undefined; $('play').textContent = 'Replay'; }
function view() {
  const nodes = new Map<string, ViewNode>();
  if (observer && truth) for (const n of truth.nodes) nodes.set(n.id, { ...n, children: n.childIds, known: false, researched: false, actual: n.subtreeWords });
  nodes.set('root', { ...nodes.get('root'), ...state.root, children: observer ? nodes.get('root')!.children : [], known: true, researched: false });
  for (const d of state.history.slice(0, step)) {
    const n = nodes.get(d.nodeId)!; n.sentence = d.sentence; n.researched = true; n.children = d.children.map(c => c.id);
    for (const child of d.children) nodes.set(child.id, { ...nodes.get(child.id), ...child, children: nodes.get(child.id)?.children || [], known: true, researched: false });
  }
  for (const n of nodes.values()) for (const child of n.children) nodes.get(child)!.parent = n.id;
  return nodes;
}
// Stored sentences keep the anchor's exact case; capitalize only for display.
const display = (text = '') => text.charAt(0).toUpperCase() + text.slice(1);
function el(tag: string, text = '', className = '') { const e = document.createElement(tag); e.textContent = text; e.className = className; return e; }
function render() {
  const nodes = view(); if (!nodes.has(selected)) selected = 'root';
  $('researcher').setAttribute('aria-pressed', String(!observer)); $('observer').setAttribute('aria-pressed', String(observer));
  $('hidden-legend').hidden = !observer; $('view-label').textContent = observer ? 'Observer: generated sentences' : 'Researcher: revealed sentences';
  const known = [...nodes.values()].filter(n => n.known);
  $('stats').textContent = `${step} researched · ${known.filter(n => !n.researched).length} open branches${observer ? ` · ${truth!.totalWords} total words` : ''}`;
  const tree = $('tree'); tree.replaceChildren();
  const ids = new Map<string, string>();
  function numberNode(id: string, number: string) { ids.set(id, number); nodes.get(id)!.children.forEach((child, i) => numberNode(child, `${number}.${i + 1}`)); }
  numberNode('root', '1');
  $('expand-all').setAttribute('aria-pressed', String(expandAll));
  $('expand-all').textContent = expandAll ? 'Collapse all' : 'Expand all';
  function sentenceRow(id: string): HTMLElement {
    const n = nodes.get(id)!;
    const section = el('section', '', 'sentence-level');
    section.append(el('div', `${ids.get(id)} · ${id === 'root' ? 'Root sentence' : n.anchor}`, 'sentence-label'));
    const line = el('p', '', 'sentence-line');
    const sentence = display(n.sentence);
    // Match word occurrences using the generator's tokenizer; retain all intervening text.
    const matches = [...sentence.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’\-]*/gu)];
    let offset = 0;
    matches.forEach((match, index) => {
      line.append(document.createTextNode(sentence.slice(offset, match.index)));
      const childIndex = n.anchor === null ? index : index - 1;
      const childId = n.children[childIndex];
      if (childId) {
        const child = nodes.get(childId)!;
        const word = el('button', match[0], `word ${(expandAll || expanded.get(id) === childId) ? 'selected-word' : ''} ${child.researched ? 'researched-word' : ''}`) as HTMLButtonElement;
        word.title = `Estimated subtree: ${child.estimatedSubtreeWords} words${observer ? `; actual: ${child.actual}` : ''}`;
        word.setAttribute('aria-expanded', String(expandAll || expanded.get(id) === childId));
        word.disabled = busy || (!observer && !child.researched && step !== state.history.length);
        word.onclick = () => action(async () => {
          stop(); selected = childId; expandAll = false;
          if (expanded.get(id) === childId) { expanded.delete(id); return; }
          if (!observer && !child.researched) { state = await api('research', { nodeId: childId }); step = state.history.length; }
          expanded.set(id, childId);
        });
        line.append(word);
      } else line.append(document.createTextNode(match[0]));
      offset = match.index! + match[0].length;
    });
    line.append(document.createTextNode(sentence.slice(offset)));
    section.append(line);
    if (!n.children.length) section.append(el('p', 'Terminal node — no child sentences.', 'note'));
    const children = expandAll ? n.children : [expanded.get(id)].filter(Boolean) as string[];
    for (const childId of children) if (nodes.has(childId) && (observer || nodes.get(childId)!.researched)) section.append(sentenceRow(childId));
    return section;
  }
  if (nodes.get('root')!.sentence) tree.append(sentenceRow('root'));
  else tree.append(el('p', 'Root sentence has not been revealed at this timeline step.', 'note'));
  const n = nodes.get(selected)!; const panel = $('detail'); panel.replaceChildren();
  const path: string[] = []; let cursor: ViewNode | undefined = n; while (cursor) { path.unshift(cursor.anchor || 'Root'); cursor = cursor.parent ? nodes.get(cursor.parent) : undefined; }
  panel.append(el('span', !n.known ? 'HIDDEN BRANCH' : n.researched ? 'RESEARCHED BRANCH' : 'UNRESEARCHED NODE', 'eyebrow'), el('h2', n.anchor || 'Research target'), el('p', path.join(' / '), 'path'));
  panel.append(el('div', `≈ ${n.estimatedSubtreeWords}`, 'estimate'), el('p', 'estimated words in this subtree', 'muted'));
  if (observer) panel.append(el('p', `Actual: ${n.actual} words · Estimate error: ${n.estimatedSubtreeWords - n.actual! >= 0 ? '+' : ''}${n.estimatedSubtreeWords - n.actual!}`, 'truth'));
  panel.append(el('h3', 'Sentence'), el('p', n.researched || observer ? display(n.sentence) : 'This sentence has not been discovered. Research this branch to reveal its words.', 'sentence'));
  const research = el('button', n.researched ? 'Research complete' : !n.known ? 'Discover its parent first' : step !== state.history.length ? 'Return to live to research' : 'Reveal sentence', 'primary');
  (research as HTMLButtonElement).disabled = busy || n.researched || !n.known || step !== state.history.length;
  research.onclick = () => action(async () => { stop(); state = await api('research', { nodeId: selected }); step = state.history.length; }); panel.append(research);
  panel.append(el('p', 'Estimates are sampled once per world. Word counts include the branch’s own word; the root is only a container.', 'note'));
  const range = $('timeline') as HTMLInputElement; range.max = String(state.history.length); range.value = String(step);
  $('step-label').textContent = `Step ${step} of ${state.history.length} · ${step === state.history.length ? 'Live exploration' : 'Viewing history'}`;
  ($('back') as HTMLButtonElement).disabled = step === 0; ($('next') as HTMLButtonElement).disabled = step === state.history.length;
  const events = $('events'); events.replaceChildren(); state.history.forEach((d, i) => { const b = el('button', `${i + 1}. ${display(d.sentence)}`, i + 1 === step ? 'active-event' : ''); b.onclick = () => { stop(); step = i + 1; selected = d.nodeId; const visible = view(); let node = visible.get(selected); while (node?.parent) { expanded.set(node.parent, node.id); node = visible.get(node.parent); } render(); }; events.append(b); });
}
async function revealAll() {
  stop();
  if (observer) { truth = await api('observer'); }
  else { state = await api('research-all', {}); step = state.history.length; }
}
$('expand-all').onclick = () => action(async () => {
  if (expandAll) { expandAll = false; expanded.clear(); }
  else { await revealAll(); expandAll = true; }
});
$('copy-all').onclick = () => action(async () => {
  await revealAll();
  const nodes = view(); const lines: string[] = [];
  function collect(id: string, number: string) {
    const n = nodes.get(id)!; lines.push(`${number}  ${display(n.sentence)}`);
    n.children.forEach((child, i) => collect(child, `${number}.${i + 1}`));
  }
  collect('root', '1');
  const text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); $('copy-status').textContent = 'Copied all sentences.'; }
  catch {
    const fallback = $('copy-fallback') as HTMLTextAreaElement;
    fallback.hidden = false; fallback.value = text; fallback.focus(); fallback.select();
    $('copy-status').textContent = 'Clipboard access unavailable. Copy the selected text below.';
  }
});
$('settings').onsubmit = event => { event.preventDefault(); action(async () => { stop(); const f = new FormData(event.target as HTMLFormElement); state = await api('generate', { seed: f.get('seed'), maxWords: Number(f.get('maxWords')), maxDepth: Number(f.get('maxDepth')), leafProbability: Number(f.get('leafProbability')) / 100, depthBias: Number(f.get('depthBias')) / 100, balance: Number(f.get('balance')) / 100, relativeNoise: Number(f.get('noise')) / 100 }); truth = observer ? await api('observer') : undefined; step = 0; selected = 'root'; expanded.clear(); expandAll = false; state = await api('research', { nodeId: 'root' }); step = state.history.length; }); };
$('restart').onclick = () => action(async () => { stop(); state = await api('restart', {}); step = 0; selected = 'root'; expanded.clear(); expandAll = false; state = await api('research', { nodeId: 'root' }); step = state.history.length; });
$('researcher').onclick = () => { observer = false; render(); };
$('observer').onclick = () => action(async () => { truth = await api('observer'); observer = true; });
$('timeline').oninput = e => { stop(); step = Number((e.target as HTMLInputElement).value); render(); };
$('back').onclick = () => { stop(); step = Math.max(0, step - 1); render(); };
$('next').onclick = () => { stop(); step = Math.min(state.history.length, step + 1); render(); };
$('live').onclick = () => { stop(); step = state.history.length; render(); };
$('play').onclick = () => { if (timer) { stop(); return; } if (!state.history.length) return; step = 0; render(); $('play').textContent = 'Pause'; timer = setInterval(() => { step++; render(); if (step >= state.history.length) stop(); }, 900); };
$('zoom').oninput = e => { $('tree').style.zoom = String(Number((e.target as HTMLInputElement).value) / 100); };
function syncSettings() {
  const values = { seed: state.config.seed, maxWords: state.config.maxWords, maxDepth: state.config.maxDepth, leafProbability: state.config.leafProbability * 100, depthBias: state.config.depthBias * 100, balance: state.config.balance * 100, noise: state.config.relativeNoise * 100 };
  for (const [name, value] of Object.entries(values)) ($(`param-${name}`) as HTMLInputElement).value = String(value);
}
await action(async () => { state = await api('state'); syncSettings(); if (!state.history.length) state = await api('research', { nodeId: 'root' }); step = state.history.length; });
