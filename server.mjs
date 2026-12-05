#!/usr/bin/env node
// 本地联调服务入口：node server.mjs [--port 8787] [--host 127.0.0.1]
// 启动即载入 inputs/ 项目资料与 inputs/requests.json，并自动执行一次完整演练
// （AUTO_RUN=0 可只载入证据，再通过 API/终端触发）。
import { createDefaultEngine } from './src/engine.mjs';
import { startServer } from './src/http.mjs';

function parseArgs(argv) {
  const args = { port: Number(process.env.PORT ?? 8787), host: process.env.HOST ?? '127.0.0.1', autoRun: process.env.AUTO_RUN !== '0' };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--host') args.host = argv[++i];
    else if (a === '--no-auto-run') args.autoRun = false;
  }
  return args;
}

const args = parseArgs(process.argv);
const engine = await createDefaultEngine();

if (args.autoRun) {
  const report = engine.runScenario({ strategy: process.env.STRATEGY });
  console.log('[联调] 演练完成：', {
    feasible: report.decision.updateFeasibleWhileAccessible,
    pickedUp: report.pickedUpBookings,
    seededPairValid: report.comparisons.seededPair.valid,
    validPairs: report.comparisons.validPairs.map(p => p.id),
    reentry: report.reentry.map(r => `${r.car}:${r.zones.join('/')}`)
  });
}

const { server, url } = await startServer(engine, args);
console.log(`[联调] 电梯更新检验服务已启动：${url}/`);
console.log('[联调] API：GET /api/state · GET /api/report · GET /api/events · POST /api/scenario/run · POST /api/events · POST /api/reset');

const shutdown = () => {
  console.log('\n[联调] 正在关闭服务…');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
