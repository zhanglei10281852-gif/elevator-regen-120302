import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultEngine, IntegrationEngine } from '../src/engine.mjs';
import { loadInputs } from '../inspect-inputs.mjs';
import { writeArtifacts } from '../src/report.mjs';
import { assessEligibility, chooseCar } from '../src/planner.mjs';
import { evaluatePair, auxDischargeSeconds } from '../src/energy.mjs';
import { startServer } from '../src/http.mjs';

let engine;
let report;
let serverInfo;

before(async () => {
  engine = await createDefaultEngine();
  report = engine.runScenario();
});

after(async () => {
  if (serverInfo) await new Promise(resolve => serverInfo.server.close(resolve));
});

test('端到端：五单全部凭门锁证明接走，关键时刻与排班窗正确', () => {
  assert.deepEqual(report.pickedUpBookings, ['U8', 'U9', 'U10', 'U11', 'U12']);
  const byId = Object.fromEntries(report.bookings.all.map(b => [b.id, b]));
  for (const id of ['U8', 'U9', 'U10', 'U11', 'U12']) {
    assert.ok(byId[id].pickupProof, `${id} 必须有登乘门锁证明`);
    assert.ok(byId[id].deliveryProof, `${id} 必须有离梯门锁证明`);
    assert.equal(byId[id].delivered, true);
  }
  // 导入证据中的历史两单
  assert.equal(byId.U8.car, 'E2');
  assert.equal(byId.U8.pickupProof.at, 92);
  assert.equal(byId.U8.deliveryProof.at, 136);
  assert.equal(byId.U8.occupiedSeconds, 44);
  assert.equal(byId.U9.pickupProof.car, 'E3');
  assert.equal(byId.U9.pickupProof.at, 173);
  assert.equal(byId.U9.deliveryProof.source, 'simulated');
  assert.equal(byId.U9.deliveryProof.at, 203);
  // 新请求排班时刻
  assert.equal(byId.U10.car, 'E2');
  assert.equal(byId.U10.schedule.boardingAt, 232);
  assert.equal(byId.U10.schedule.departedAt, 276);
  assert.ok(byId.U10.schedule.boardingInWindow);
  assert.equal(byId.U11.car, 'E3');
  assert.equal(byId.U11.schedule.boardingAt, 221);
  assert.equal(byId.U12.car, 'E1');
  assert.equal(byId.U12.schedule.boardingAt, 318);
  assert.equal(byId.U12.schedule.departedAt, 348);
  // U12 必须在 E1 重新启用（t=315）之后登乘
  assert.ok(byId.U12.schedule.boardingAt > 315, 'U12 登乘应晚于 E1 复役时刻 315');
});

test('既有 old7/new8 对照因吸收余量不足被判无效，其余闸门通过', () => {
  const seeded = report.comparisons.seededPair;
  assert.equal(seeded.valid, false);
  assert.deepEqual(seeded.failedGates, ['absorptionMargin']);
  const gate = id => seeded.gates.find(g => g.id === id);
  assert.equal(gate('sameDirection').pass, true);
  assert.equal(gate('loadComparable').pass, true);
  assert.equal(gate('timeConform').pass, true);
  assert.equal(gate('absorptionMargin').pass, false);
  assert.match(gate('absorptionMargin').detail, /new8 66Wh/);
  assert.equal(seeded.metrics.new.storeHeadroomWh, 66);
  assert.equal(seeded.metrics.old.storeHeadroomWh, 118);
  assert.ok(seeded.conclusion.includes('不能据此判定'));
});

test('修复吸收余量后的 old7/new9 构成有效对照并给出归一化提升', () => {
  const live = report.comparisons.validPairs[0];
  assert.equal(live.id, 'old7-vs-new9');
  assert.equal(live.valid, true);
  assert.deepEqual(live.failedGates, []);
  for (const g of live.gates) assert.equal(g.pass, true, g.id + ': ' + g.detail);
  assert.equal(live.metrics.new.storeHeadroomWh, 100);
  assert.equal(live.delta.ratePercent, 33.2);
  assert.equal(live.delta.midWhDelta, 10);
  assert.ok(live.conclusion.includes('仅限 E1'));
});

test('维修纪律：停用/回读/清单/签收/复役闸门全过，复位不被当作测试', () => {
  const m = report.maintenance;
  assert.equal(m.state, 'reenabled');
  for (const g of m.gates) assert.equal(g.pass, true, `${g.id}: ${g.detail}`);
  assert.equal(m.resetEvents.length, 1);
  assert.equal(m.resetEvents[0].at, 221);
  const resetGate = m.gates.find(g => g.id === 'resetNotAcceptedAsTest');
  assert.ok(resetGate.detail.includes('复位'));
  // 报告明确记录“试车车无乘客门锁”
  const noPass = m.gates.find(g => g.id === 'testCarNoPassengerProof');
  assert.match(noPass.detail, /E1 无任何 door/);
});

test('再进入楼段：E1 恢复 L/M/H 无障碍通道；E3 仅限 L/M 普通', () => {
  const byCar = Object.fromEntries(report.reentry.map(r => [r.car, r]));
  assert.deepEqual(byCar.E1.zones, ['L', 'M', 'H']);
  assert.equal(byCar.E1.status, 'released');
  assert.equal(byCar.E1.accessible, true);
  assert.equal(byCar.E1.releasedAt, 315);
  assert.deepEqual(byCar.E2.zones, ['L', 'M', 'H']);
  assert.equal(byCar.E2.status, 'in-service-throughout');
  assert.deepEqual(byCar.E3.zones, ['L', 'M']);
  assert.equal(byCar.E3.accessible, false);
});

test('排班资格规则：无障碍单不能派 E3；停用 E1 被锁；约定路线与人数生效', () => {
  const site = engine.site;
  const cars = Object.fromEntries(Object.entries(site.cars).map(([id, c]) => [id, { ...c, id }]));
  const u10 = { id: 'U10', origin: 'L', target: 'H', accessible: true, people: 2, agreedRoute: ['L', 'M', 'H'] };
  const ctx = {
    locked: new Set(), capacitiesPeople: { E1: 8, E2: 8, E3: 4 },
    passageConfirmed: { E1: true, E2: true, E3: false },
    edgeTravelS: { 'L-M': 16, 'M-H': 14 }
  };
  const e3 = assessEligibility(cars.E3, u10, ctx);
  assert.equal(e3.eligible, false);
  assert.ok(e3.reasons.some(r => r.includes('无障碍通道')));
  const chosen = chooseCar(u10, cars, ctx);
  // 未指定 car 且 E1 在役时，选择器在合格的无障碍车 E1/E2 间按 id 排序取 E1；
  // 真实演练中 E1 处于维修锁定，故关键无障碍单由 E2 承担（见下）。
  assert.equal(chosen.chosen, 'E1');
  const ctxLocked = { ...ctx, locked: new Set(['E1']) };
  const chosenLocked = chooseCar(u10, cars, ctxLocked);
  assert.equal(chosenLocked.chosen, 'E2');

  const u11 = { id: 'U11', origin: 'L', target: 'M', accessible: false, people: 3, agreedRoute: ['L', 'M'] };
  const e3u11 = assessEligibility(cars.E3, u11, ctx);
  assert.equal(e3u11.eligible, true);
  const tooMany = { ...u11, people: 9 };
  assert.equal(assessEligibility(cars.E3, tooMany, ctx).eligible, false);
  const wrongRoute = { ...u11, agreedRoute: ['L'] };
  assert.equal(assessEligibility(cars.E3, wrongRoute, ctx).eligible, false);
  const e1Locked = assessEligibility(cars.E1, { ...u11, car: 'E1' }, ctxLocked);
  assert.equal(e1Locked.eligible, false);
  assert.ok(e1Locked.reasons.some(r => r.includes('停用')));
});

test('对照纯逻辑：方向/载荷/时标/余量闸门与放电秒数', () => {
  const seg = (over = {}) => ({
    run: 'x', version: 'v', direction: 'down', bandKg: [0, 18],
    motionWindow: [10, 30], meterWindow: [10, 30], routedWh: [44, 52], storeHeadroomWh: 118, ...over
  });
  const criteria = { loadGapKg: 18, minAbsorptionWh: 85, maxClockSkewS: 2 };
  const ok = evaluatePair(seg(), seg({ run: 'y', bandKg: [8, 18], motionWindow: [11, 30], meterWindow: [10, 30] }), criteria);
  assert.equal(ok.valid, true);
  const capped = evaluatePair(seg(), seg({ run: 'y', storeHeadroomWh: 66 }), criteria);
  assert.equal(capped.valid, false);
  assert.deepEqual(capped.failedGates, ['absorptionMargin']);
  const skew = evaluatePair(seg(), seg({ run: 'y', motionWindow: [0, 30], meterWindow: [10, 30] }), criteria);
  assert.equal(skew.gates.find(g => g.id === 'timeConform').pass, false);
  assert.equal(auxDischargeSeconds(50, 2500), 72);
  assert.equal(auxDischargeSeconds(0, 2500), 0);
});

test('产物可被既有读取工具再次导入，帧数与设备正确', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'elevator-artifacts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeArtifacts(dir, report, {
    sitePath: engine.sitePath,
    importedEvents: engine.importedEvents,
    simFrames: engine.simFrames,
    allFrames: engine.allFrames()
  });
  const replayed = await loadInputs(join(dir, 'replay'));
  assert.equal(replayed.events.length, 34);
  assert.deepEqual([...new Set(replayed.events.map(e => e.device))].sort(), ['DC', 'E1', 'E2', 'E3']);
  // 原始 13 条顺序与载荷保持不变
  assert.deepEqual(replayed.events.slice(0, 13).map(e => e.receivedAt),
    [76, 77, 87, 94, 109, 113, 128, 138, 152, 158, 162, 174, 194]);
});

test('HTTP 服务提供健康检查、完整报告与事件查询', async () => {
  const httpEngine = await createDefaultEngine();
  httpEngine.runScenario();
  serverInfo = await startServer(httpEngine, { port: 0, host: '127.0.0.1' });
  const base = serverInfo.url;
  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.ok, true);
  const rep = await (await fetch(base + '/api/report')).json();
  assert.deepEqual(rep.pickedUpBookings, ['U8', 'U9', 'U10', 'U11', 'U12']);
  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.cars.length, 3);
  assert.equal(state.comparisons.seededPair.valid, false);
  const events = await (await fetch(base + '/api/events?device=E1&type=control')).json();
  assert.ok(events.frames.length >= 3);
  // 首页终端
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /电梯更新检验/);
  // 注入坏帧返回 400
  const bad = await fetch(base + '/api/events', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: { device: 'X' } })
  });
  assert.equal(bad.status, 400);
  // 项目导入接口：按目录重新载入项目并回到证据状态
  const imp = await fetch(base + '/api/project/import', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: httpEngine.projectDir })
  });
  assert.equal(imp.status, 200);
  const impBody = await imp.json();
  assert.equal(impBody.ok, true);
  assert.equal(impBody.state.project.importedFrames, 13);
  assert.equal(impBody.state.clockEndS, null);
  // 缺少载荷返回 400
  const badImport = await fetch(base + '/api/project/import', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(badImport.status, 400);
});

test('注入合法设备帧进入事实重放', () => {
  const e = new IntegrationEngine({
    site: engine.site, events: engine.importedEvents, requests: engine.requests
  });
  const result = e.injectEvent({ receivedAt: 999, device: 'E2', type: 'door', payload: { job: 'T', stage: 'boarding', floor: 'L', at: 998 } });
  assert.equal(result.accepted, true);
  assert.equal(e.finalEvidence.doors.filter(d => d.job === 'T').length, 1);
  assert.throws(() => e.injectEvent({ receivedAt: -1, device: 'E2', type: 'door', payload: {} }), /格式错误/);
});
