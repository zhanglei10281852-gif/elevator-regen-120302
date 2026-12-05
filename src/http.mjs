// 本地联调 HTTP 服务（仅 Node 内置模块）：
//   设备来件接入、项目/报告查询、场景执行与重置、检验终端页面。
import { createServer as nodeCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectBundle } from './engine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(HERE, '..', 'public');

function sendJson(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  });
  res.end(text);
}

function readBody(req, limitBytes = 1_000_000) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(new Error('请求体不是合法 JSON：' + error.message));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = normalize(resolve(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  try {
    const data = await readFile(file);
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8'
      : file.endsWith('.js') ? 'text/javascript; charset=utf-8'
      : file.endsWith('.css') ? 'text/css; charset=utf-8'
      : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

export function createHttpServer(engine) {
  return nodeCreateServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(224, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': 'content-type'
        });
        res.end();
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'elevator-regen-integration', node: process.version, clockEndS: engine.clockEndS });
        return;
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        sendJson(res, 200, engine.stateSnapshot());
        return;
      }

      if (pathname === '/api/report' && req.method === 'GET') {
        if (!engine.report) engine.runScenario();
        sendJson(res, 200, engine.report);
        return;
      }

      if (pathname === '/api/events' && req.method === 'GET') {
        const all = engine.allFrames().map((f, i) => ({
          index: i, receivedAt: f.receivedAt, device: f.device, type: f.type,
          source: f._source ?? 'imported', payload: f.payload
        }));
        let rows = all;
        const device = url.searchParams.get('device');
        const type = url.searchParams.get('type');
        const source = url.searchParams.get('source');
        if (device) rows = rows.filter(f => f.device === device);
        if (type) rows = rows.filter(f => f.type === type);
        if (source) rows = rows.filter(f => f.source === source);
        sendJson(res, 200, { count: rows.length, frames: rows.slice(-500) });
        return;
      }

      if (pathname === '/api/project/import' && req.method === 'POST') {
        const body = await readBody(req);
        if (body.dir) {
          const bundle = await loadProjectBundle({
            projectDir: resolve(String(body.dir)),
            requestsFile: body.requestsFile ? resolve(String(body.requestsFile)) : undefined
          });
          engine.importBundle(bundle);
        } else if (body.site && Array.isArray(body.events)) {
          engine.importBundle({
            site: body.site,
            events: body.events,
            requests: body.requests ?? engine.requests,
            requestsSource: body.requests ? 'inline' : engine.requestsSource,
            requestsPath: body.requests ? null : engine.requestsPath
          });
        } else {
          sendJson(res, 400, { error: '导入需要 {"dir": "目录"} 或 {"site": {...}, "events": [...]}' });
          return;
        }
        sendJson(res, 200, { ok: true, state: engine.stateSnapshot() });
        return;
      }

      if (pathname === '/api/events' && req.method === 'POST') {
        const body = await readBody(req);
        const event = body.event ?? body;
        const result = engine.injectEvent(event);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/scenario/run' && req.method === 'POST') {
        const body = await readBody(req).catch(() => ({}));
        const report = engine.runScenario({ strategy: body.strategy });
        sendJson(res, 200, {
          ok: true,
          decision: report.decision,
          pickedUpBookings: report.pickedUpBookings,
          comparisons: {
            seededPair: { id: report.comparisons.seededPair.id, valid: report.comparisons.seededPair.valid, failedGates: report.comparisons.seededPair.failedGates },
            validPairs: report.comparisons.validPairs.map(p => ({ id: p.id, valid: p.valid, delta: p.delta }))
          },
          reentry: report.reentry
        });
        return;
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        engine.resetSession();
        sendJson(res, 200, { ok: true, state: engine.stateSnapshot() });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: '未知接口', path: pathname });
        return;
      }

      if (req.method === 'GET') {
        await serveStatic(res, pathname);
        return;
      }

      sendJson(res, 405, { error: 'method not allowed' });
    } catch (error) {
      sendJson(res, 400, { error: error.message, stack: process.env.NODE_ENV === 'debug' ? error.stack : undefined });
    }
  });
}

export function startServer(engine, { port = Number(process.env.PORT ?? 8787), host = process.env.HOST ?? '127.0.0.1' } = {}) {
  const server = createHttpServer(engine);
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolvePromise({ server, url: `http://${address.address}:${address.port}` });
    });
  });
}
