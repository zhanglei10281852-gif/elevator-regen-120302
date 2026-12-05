// 报告落盘与中文 Markdown 视图：三个必看结论（接走的预约 / 有效节能对照 / 可再进入楼段）。
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const gateIcon = pass => (pass ? '✅' : '❌');

function bookingLine(b) {
  const proof = b.pickupProof
    ? `登乘门锁 ${b.pickupProof.car}@${b.pickupProof.floor} t=${b.pickupProof.at}${b.pickupProof.source === 'simulated' ? '（仿真补报）' : '（来件）'}`
    : '无登乘门锁证明';
  const delivery = b.deliveryProof
    ? `离梯门锁 ${b.deliveryProof.car}@${b.deliveryProof.floor} t=${b.deliveryProof.at}${b.deliveryProof.source === 'simulated' ? '（仿真续跑）' : '（来件）'}`
    : '尚无离梯回报';
  return `| ${b.id} | ${b.origin}→${b.target} | ${b.accessible ? '无障碍' : '普通'} | ${b.people} | ${b.car ?? '—'} | ${b.status} | ${proof} | ${delivery} |`;
}

export function renderMarkdown(report) {
  const L = [];
  L.push('# 电梯更新检验与无障碍调度 — 本地联调报告');
  L.push('');
  L.push(`- 报告模式：${report.mode}；场景时钟终点：t=${report.clockEndS}s`);
  L.push(`- 项目资料：${report.project.directory}（site 段：${report.project.siteSections.join('、')}；导入来件 ${report.project.importedFrames} 条；新请求 ${report.project.requests.bookings} 单接送 / ${report.project.requests.updates} 个更新）`);
  L.push(`- 总结论：**${report.decision.updateFeasibleWhileAccessible ? '一次更新可以在仍履行无障碍转运预约的情况下进行' : '当前排班不能同时满足'}**（策略：${report.decision.chosenStrategy}）`);
  L.push('');

  L.push('## 1. 值班室结论：已经接走的预约');
  L.push('');
  L.push('门锁反馈（boarding/departed）才证明乘客登乘与离梯；群控 arrival 只证明到层。');
  L.push('');
  L.push('| 预约 | 路线 | 类型 | 人数 | 承运轿厢 | 状态 | 登乘证明 | 离梯证明 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const b of report.bookings.all) L.push(bookingLine(b));
  L.push('');
  L.push(`**已凭门锁证明接走的预约：${report.pickedUpBookings.join('、')}。**`);
  const open = report.bookings.all.filter(b => !b.deliveryProof);
  if (open.length) L.push(`- 仍在途、占用轿厢的承诺转运：${open.map(b => `${b.id}（${b.car}）`).join('、')}`);
  else L.push('- 所有已接走预约均有离梯回报或仿真续跑离梯回报，值班室可释放对应轿厢占用。');
  L.push('');

  L.push('### 排班时刻（虚拟场景秒）');
  L.push('');
  L.push('| 时刻 | 对象 | 动作 | 依据 |');
  L.push('| --- | --- | --- | --- |');
  for (const s of report.decision.schedule) {
    const detail = typeof s.detail === 'string' ? s.detail : JSON.stringify(s.detail ?? {});
    L.push(`| ${s.at} | ${s.target ?? '—'} | ${s.action} | ${detail} |`);
  }
  L.push('');

  L.push('## 2. 回收效果：有效的节能对照');
  L.push('');
  const seeded = report.comparisons.seededPair;
  L.push(`### 2.1 既有片段对照 ${seeded.id}（${seeded.oldVersion} → ${seeded.newVersion}）`);
  L.push('');
  L.push(`结论：**${seeded.valid ? '有效' : '不能作为有效对照'}**。${seeded.conclusion}`);
  L.push('');
  L.push('| 闸门 | 结果 | 说明 |');
  L.push('| --- | --- | --- |');
  for (const g of seeded.gates) L.push(`| ${g.label} | ${gateIcon(g.pass)} | ${g.detail} |`);
  L.push('');
  L.push(`- 电表范围：旧段 routedWh ${formatRange(seeded.metrics.old.routedLoWh, seeded.metrics.old.routedHiWh)}Wh（中值 ${seeded.metrics.old.routedMidWh}，${seeded.metrics.old.routedRateWhPerS} Wh/s）；新段 ${formatRange(seeded.metrics.new.routedLoWh, seeded.metrics.new.routedHiWh)}Wh（中值 ${seeded.metrics.new.routedMidWh}，${seeded.metrics.new.routedRateWhPerS} Wh/s）。`);
  L.push('- 轨迹只证明方向/载荷/时间窗内的行驶；routedWh 只证明直流支路反向电量；本批来件没有整楼正向购电表，不能据此宣称整楼购电下降。');
  L.push('');

  for (const pair of report.comparisons.validPairs) {
    L.push(`### 2.2 修复吸收余量后的有效对照 ${pair.id}（${pair.oldVersion} → ${pair.newVersion}）`);
    L.push('');
    L.push(`结论：**有效对照成立**。${pair.conclusion}`);
    L.push('');
    L.push('| 闸门 | 结果 | 说明 |');
    L.push('| --- | --- | --- |');
    for (const g of pair.gates) L.push(`| ${g.label} | ${gateIcon(g.pass)} | ${g.detail} |`);
    L.push('');
    const d = pair.delta;
    L.push(`- 旧段 ${pair.oldRun}：电表区间 ${pair.metrics.old.meterWindowS}s，routedWh ${formatRange(pair.metrics.old.routedLoWh, pair.metrics.old.routedHiWh)}，中值 ${pair.metrics.old.routedMidWh}Wh，归一 ${pair.metrics.old.routedRateWhPerS} Wh/s，可接收上界 ${pair.metrics.old.storeHeadroomWh}Wh。`);
    L.push(`- 新段 ${pair.newRun}：电表区间 ${pair.metrics.new.meterWindowS}s，routedWh ${formatRange(pair.metrics.new.routedLoWh, pair.metrics.new.routedHiWh)}，中值 ${pair.metrics.new.routedMidWh}Wh，归一 ${pair.metrics.new.routedRateWhPerS} Wh/s，可接收上界 ${pair.metrics.new.storeHeadroomWh}Wh。`);
    if (d) L.push(`- 中值电量差 ${d.midWhDelta >= 0 ? '+' : ''}${d.midWhDelta}Wh（${d.midPercent >= 0 ? '+' : ''}${d.midPercent}%）；按区间时长归一的回收强度差 ${d.rateWhPerSDelta >= 0 ? '+' : ''}${d.rateWhPerSDelta} Wh/s（${d.ratePercent >= 0 ? '+' : ''}${d.ratePercent}%）。`);
    L.push('');
  }

  L.push('### 2.3 解释护栏');
  L.push('');
  for (const g of report.energyGuardrails) L.push(`- ${g}`);
  L.push('');

  L.push('## 3. 维修确认与设备可再次进入的楼段');
  L.push('');
  const m = report.maintenance;
  L.push(`工单 ${m.job}：${m.car}  ${m.fromVersion} → ${m.targetVersion}，当前状态 **${m.state}**。`);
  L.push('');
  L.push('| 确认环节 | 结果 | 证据 |');
  L.push('| --- | --- | --- |');
  for (const g of m.gates) L.push(`| ${g.label} | ${gateIcon(g.pass)} | ${g.detail} |`);
  L.push('');
  if (m.resetEvents.length) {
    L.push('- 观察到的设备复位（不得据此推断受控测试完成）：');
    for (const r of m.resetEvents) L.push(`  - t=${r.at}：${r.note}`);
    L.push('');
  }
  L.push('### 再进入楼段');
  L.push('');
  L.push('| 轿厢 | 无障碍 | 可再次进入楼段 | 状态 | 依据 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of report.reentry) {
    L.push(`| ${r.car} | ${r.accessible ? '是' : '否'} | ${r.zones.join('、')} | ${r.status} | ${r.basis.join('；')} |`);
  }
  L.push('');

  L.push('## 4. 备选策略评估');
  L.push('');
  for (const o of report.decision.optionsEvaluated) {
    L.push(`- **${o.title}**（${o.feasible ? '可行' : '不可行'}）：${o.basis}`);
  }
  L.push('');

  L.push('## 5. 检验终端审计流水');
  L.push('');
  L.push('| t | 环节 | 动作 | 详情 |');
  L.push('| --- | --- | --- | --- |');
  for (const a of report.audit) {
    L.push(`| ${a.at} | ${a.kind} | ${a.action} | ${JSON.stringify(a.detail ?? {})} |`);
  }
  L.push('');
  L.push('---');
  L.push('本报告由本地 Node.js 联调服务基于 inputs/ 资料与 inputs/requests.json 仿真生成；原始来件原样保留于 inputs/telemetry.json，合成帧带 _source=simulated 标记。');
  return L.join('\n');
}

function formatRange(lo, hi) {
  return lo === null || hi === null ? '未知' : `[${lo}, ${hi}]`;
}

export async function writeArtifacts(outDir, report, bundle) {
  await mkdir(outDir, { recursive: true });
  await mkdir(join(outDir, 'replay'), { recursive: true });
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  await writeFile(join(outDir, 'report.md'), renderMarkdown(report) + '\n', 'utf8');
  const jsonl = bundle.allFrames.map(f => JSON.stringify(f)).join('\n') + '\n';
  await writeFile(join(outDir, 'events.jsonl'), jsonl, 'utf8');
  await writeFile(join(outDir, 'audit.jsonl'), report.audit.map(a => JSON.stringify(a)).join('\n') + '\n', 'utf8');
  await copyFile(bundle.sitePath, join(outDir, 'replay', 'site.json'));
  const replayEvents = [
    ...bundle.importedEvents.map(e => ({ receivedAt: e.receivedAt, device: e.device, type: e.type, payload: e.payload })),
    ...bundle.simFrames.map(f => ({ receivedAt: f.receivedAt, device: f.device, type: f.type, payload: f.payload }))
  ];
  await writeFile(join(outDir, 'replay', 'telemetry.json'), JSON.stringify({ events: replayEvents }, null, 2) + '\n', 'utf8');
  return {
    reportJson: join(outDir, 'report.json'),
    reportMarkdown: join(outDir, 'report.md'),
    eventsJsonl: join(outDir, 'events.jsonl'),
    auditJsonl: join(outDir, 'audit.jsonl'),
    replayTelemetry: join(outDir, 'replay', 'telemetry.json')
  };
}
