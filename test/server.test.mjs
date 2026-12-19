import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/target/server.ts';
test('HTTP exploration hides truth, enforces frontier, restarts and validates settings', async () => {
 const server = await startServer(0);
 const base = `http://127.0.0.1:${server.address().port}`;
 const request = async (path, body) => { const r = await fetch(base + path, body === undefined ? {} : {method:'POST',body:JSON.stringify(body)}); return {status:r.status,data:await r.json()}; };
 try {
  const initial = (await request('/api/state')).data;
  assert.deepEqual(initial.history, []); assert.equal(JSON.stringify(initial).includes('subtreeWords'), false);
  assert.equal((await request('/api/research',{nodeId:'n1'})).status,400);
  const after = (await request('/api/research',{nodeId:'root'})).data;
  assert.equal(after.history.length,1); assert.ok(after.history[0].children.length);
  assert.equal((await request('/api/research',{nodeId:'root'})).status,400);
  const truth = (await request('/api/observer')).data;
  assert.ok(truth.nodes.length > 1);
  const all = (await request('/api/research-all', {})).data;
  assert.equal(all.history.length, truth.nodes.length);
  assert.equal(new Set(all.history.map(d => d.nodeId)).size, truth.nodes.length);
  for (const discovery of all.history) assert.equal(discovery.sentence, truth.nodes.find(n => n.id === discovery.nodeId).sentence);
  assert.deepEqual((await request('/api/research-all', {})).data, all);
  assert.equal(JSON.stringify(all).includes('subtreeWords'), false);
  assert.deepEqual((await request('/api/restart',{})).data, initial);
  assert.deepEqual((await request('/api/observer')).data,truth);
  assert.equal((await request('/api/generate',{seed:'x',maxWords:3000})).status,400);
  const asset = await fetch(base+'/app.js'); assert.equal(asset.status,200); assert.ok(!(await asset.text()).includes('import type'));
  assert.equal((await fetch(base+'/api/restart',{method:'POST',headers:{Origin:'https://example.com'},body:'{}'})).status,403);
 } finally { await new Promise(resolve => server.close(resolve)); }
});
