#!/usr/bin/env node
// 命令行入口：
//   node cli.mjs inspect [目录]
//   node cli.mjs run [--dir inputs] [--requests 文件] [--out outputs] [--strategy 策略] [--no-write]
//   node cli.mjs serve [--port 8787] [--host 127.0.0.1]
//   node cli.mjs help
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadInputs } from './inspect-inputs.mjs';
import { createDefaultEngine } from './src/engine.mjs';
import { writeArtifacts } from './src/report.mjs';
import { startServer } from './src/http.mjs';

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i += 1; }
    } else {
      flags._.push(a);
    }
  }
  return flags;
}

function printSummary(report, artifacts) {
  console.log('');
  console.log('=== 电梯更新检验与无障碍调度 · 联调结论 ===');
  console.log(`更新可在履行无障碍预约下进行：${report.decision.updateFeasibleWhileAccessible ? '是 ✅' : '否 ❌'}（策略 ${report.decision.chosenStrategy}）`);
  console.log('');
  console.log('【接走的预约】');
  for (const b of report.bookings.all) {
    const proof = b.pickupProof ? `${b.pickupProof.car}@t${b.pickupProof.at}` : '无门锁证明';
    const done = b.deliveryProof ? `${b.deliveryProof.car}@t${b.deliveryProof.at}` : '未离梯';
    console.log(`  - ${b.id} ${b.origin}→${b.target} ${b.accessible ? '无障碍' : '普通'} ${b.people}人 车=${b.car} 状态=${b.status} 登乘[${proof}] 离梯[${done}]`);
  }
  console.log(`  已接走：${report.pickedUpBookings.join('、')}`);
  console.log('');
  const seeded = report.comparisons.seededPair;
  console.log(`【既有对照 ${seeded.id}】有效=${seeded.valid ? '是' : '否'}；失败闸门：${seeded.failedGates.join('、') || '无'}`);
  for (const g of seeded.gates) console.log(`    ${g.pass ? '✅' : '❌'} ${g.label}: ${g.detail}`);
  console.log('');
  for (const pair of report.comparisons.validPairs) {
    console.log(`【有效节能对照 ${pair.id}】成立 ✅`);
    for (const g of pair.gates) console.log(`    ${g.pass ? '✅' : '❌'} ${g.label}: ${g.detail}`);
    if (pair.delta) console.log(`    回收强度变化：${pair.delta.rateWhPerSDelta >= 0 ? '+' : ''}${pair.delta.rateWhPerSDelta} Wh/s（${pair.delta.ratePercent >= 0 ? '+' : ''}${pair.delta.ratePercent}%）；中值电量 ${pair.delta.midWhDelta >= 0 ? '+' : ''}${pair.delta.midWhDelta}Wh`);
  }
  console.log('');
  console.log('【设备可再次进入楼段】');
  for (const r of report.reentry) console.log(`  - ${r.car}（无障碍=${r.accessible}，${r.status}）：${r.zones.join('、')}`);
  console.log('');
  if (artifacts) {
    console.log('【产物】');
    for (const [k, v] of Object.entries(artifacts)) console.log(`  ${k}: ${v}`);
  }
  console.log('');
}

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0] ?? 'help';
  const flags = parseFlags(argv.slice(1));

  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(`用法:
  node cli.mjs inspect [目录]                读取并显示资料段/设备/来件数
  node cli.mjs run [选项]                    导入请求并执行完整联调演练，写出报告
    --dir <目录>            含 site.json/telemetry.json 的项目目录（默认 inputs）
    --requests <文件>       新接送/更新请求 JSON（默认 <dir>/requests.json）
    --out <目录>            报告输出目录（默认 outputs）
    --strategy <名称>       reliable-first（默认）
    --no-write              只运行并打印，不写产物
  node cli.mjs serve [--port 8787] [--host 127.0.0.1]  启动本地联调 HTTP 服务
  node server.mjs                            直接启动服务（启动即跑一次演练）
  npm test                                  运行测试`);
    return 0;
  }

  if (command === 'inspect') {
    const directory = resolve(flags._[0] ?? new URL('./inputs/', import.meta.url).pathname);
    const { site, events } = await loadInputs(directory);
    console.log(JSON.stringify({
      sections: Object.keys(site),
      frames: events.length,
      devices: [...new Set(events.map(event => event.device))].sort()
    }, null, 2));
    return 0;
  }

  if (command === 'run') {
    const engine = await createDefaultEngine({
      projectDir: flags.dir ? resolve(flags.dir) : undefined,
      requestsFile: flags.requests ? resolve(flags.requests) : undefined
    });
    const report = engine.runScenario({ strategy: typeof flags.strategy === 'string' ? flags.strategy : undefined });
    let artifacts = null;
    if (!flags['no-write']) {
      const outDir = resolve(flags.out ?? 'outputs');
      artifacts = await writeArtifacts(outDir, report, {
        sitePath: engine.sitePath,
        importedEvents: engine.importedEvents,
        simFrames: engine.simFrames,
        allFrames: engine.allFrames()
      });
    }
    printSummary(report, artifacts);
    const ok = report.decision.updateFeasibleWhileAccessible
      && report.pickedUpBookings.includes('U10') && report.pickedUpBookings.includes('U11') && report.pickedUpBookings.includes('U12')
      && report.comparisons.validPairs.every(p => p.valid);
    return ok ? 0 : 1;
  }

  if (command === 'serve') {
    const engine = await createDefaultEngine({
      projectDir: flags.dir ? resolve(flags.dir) : undefined,
      requestsFile: flags.requests ? resolve(flags.requests) : undefined
    });
    if (flags['no-auto-run'] !== true) engine.runScenario({ strategy: typeof flags.strategy === 'string' ? flags.strategy : undefined });
    const port = Number(flags.port ?? process.env.PORT ?? 8787);
    const host = typeof flags.host === 'string' ? flags.host : (process.env.HOST ?? '127.0.0.1');
    const { url } = await startServer(engine, { port, host });
    console.log(`[联调] 服务已启动：${url}/`);
    return new Promise(() => {});
  }

  console.error('未知命令：' + command + '（运行 node cli.mjs help 查看用法）');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(code => { process.exitCode = code ?? 0; }).catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
