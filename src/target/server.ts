import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateTarget, createExplorer } from './targets.ts';
import type { ResearchTarget } from './targets.ts';
import { loadTarget } from './target-file.ts';

export async function startServer(port = 4317, initialTarget?: ResearchTarget) {
  let target = initialTarget ?? await generateTarget({ seed: 'first-world' });
  let explorer = createExplorer(target);
  const state = () => ({ root: { id: 'root', anchor: null, estimatedSubtreeWords: target.nodes[0].estimatedSubtreeWords }, history: explorer.discoveries(), config: target.config });
  const server = createServer(async (req, res) => {
    const send = (code: number, value: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    try {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Use the local explorer origin.' });
      const path = new URL(req.url!, 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/api/state') return send(200, state());
      if (req.method === 'GET' && path === '/api/observer') return send(200, target);
      if (req.method === 'POST' && path.startsWith('/api/')) {
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 8192) return send(413, { error: 'Request too large.' }); }
        const data = JSON.parse(body || '{}');
        if (path === '/api/generate') {
          if (data.maxWords > 2000) throw new Error('Explorer supports up to 2,000 words.');
          target = await generateTarget(data); explorer = createExplorer(target);
        } else if (path === '/api/restart') explorer = createExplorer(target);
        else if (path === '/api/research-all') {
          while (!explorer.isComplete()) explorer.research(explorer.frontier()[0]!.id);
        }
        else if (path === '/api/research') explorer.research(data.nodeId);
        else return send(404, { error: 'Unknown action.' });
        return send(200, state());
      }
      const files: Record<string, string> = { '/': 'index.html', '/app.js': 'app.ts', '/style.css': 'style.css' };
      if (req.method !== 'GET' || !files[path]) return send(404, { error: 'Not found.' });
      let content = await readFile(new URL(`../../web/${files[path]}`, import.meta.url), 'utf8');
      if (path === '/app.js') content = stripTypeScriptTypes(content);
      res.writeHead(200, { 'Content-Type': path === '/' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript' }); res.end(content);
    } catch (error) { send(400, { error: error instanceof Error ? error.message : String(error) }); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { target: { type: 'string' } } });
  const initial = values.target ? await loadTarget(values.target) : undefined;
  const server = await startServer(Number(process.env.PORT || 4317), initial);
  if (values.target) console.log(`Loaded target: ${values.target}`);
  console.log(`Research explorer: http://127.0.0.1:${(server.address() as { port: number }).port}`);
}
