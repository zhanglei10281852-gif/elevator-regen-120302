// 本地联调服务核心：导入项目资料与新请求 → 重放证据 → 排班 → 维修/检验/储能并行执行
// → 对照裁决 → 重新启用与楼段再进入 → 生成报告。
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadInputs } from '../inspect-inputs.mjs';
import { replayEvidence, doorProofsForJob, configLifecycle, buildSegments } from './evidence.mjs';
import { evaluatePair, auxDischargeSeconds } from './energy.mjs';
import { buildSchedule } from './planner.mjs';
import { SimWorld } from './simulator.mjs';
import { validateDeviceEvent } from './domain.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_INPUT_DIR = resolve(ROOT, 'inputs');
export const DEFAULT_REQUESTS_FILE = resolve(DEFAULT_INPUT_DIR, 'requests.json');

export const FALLBACK_REQUESTS = {
  schema: 'elevator-regen-requests/v1',
  importedAt: 200,
  strategy: 'reliable-first',
  policy: {
    timeBaseS: 200,
    capacityPeople: { E1: 8, E2: 8, E3: 4 },
    doorOpenS: 2,
    settleS: 3,
    doorCycleS: 11,
    edgeTravelS: { 'L-M': 16, 'M-H': 14 },
    initialPositions: { E1: 'M', E2: 'H', E3: 'L' },
    liveStore: { at: 200, remainingWh: [548, 556], acceptanceHeadroomWh: 50 },
    energyTargetHeadroomWh: 100,
    auxDischargeW: 2500,
    maintenance: {
      disableCommandAt: 201, disableAckAt: 204, configReceivedAt: 209, configRunningAt: 215,
      resetAt: 221, configReportedAt: 228, checklistAt: 280, testStartAt: 286, testEndAt: 306,
      signoffAt: 312, reenableAt: 315, reenableAckAt: 316
    },
    test: {
      runId: 'new9', car: 'E1', version: 'v3', direction: 'down', path: ['M', 'L'],
      motionFrom: 286, motionTo: 306, intervalFrom: 287, intervalTo: 306,
      loadBandKg: [8, 18], routedWh: [54, 62], headroomWh: 100
    }
  },
  bookings: [],
  updates: [{ job: 'U2', slot: 'U1', car: 'E1', fromVersion: 'a1', targetVersion: 'v3', testS: 32, loadBandKg: [0, 45], reserveWh: 90 }]
};

export async function loadRequestsFile(file) {
  try {
    const text = await readFile(file, 'utf8');
    return { requests: JSON.parse(text), path: file, source: 'file' };
  } catch (error) {
    if (error.code === 'ENOENT') return { requests: FALLBACK_REQUESTS, path: null, source: 'fallback' };
    throw new Error('请求文件解析失败 ' + file + '：' + error.message, { cause: error });
  }
}

export async function loadProjectBundle(options = {}) {
  const projectDir = options.projectDir ?? process.env.INPUT_DIR ?? DEFAULT_INPUT_DIR;
  const { site, events } = await loadInputs(projectDir);
  const requestsFile = options.requestsFile ?? process.env.REQUESTS_FILE
    ?? resolve(projectDir, 'requests.json');
  let loaded = await loadRequestsFile(requestsFile);
  // 备用目录没有 requests.json 时，回退到仓库自带的新请求批次。
  if (loaded.source === 'fallback' && resolve(projectDir) !== DEFAULT_INPUT_DIR) {
    loaded = await loadRequestsFile(DEFAULT_REQUESTS_FILE);
  }
  return {
    site,
    events,
    requests: loaded.requests,
    requestsPath: loaded.path ?? DEFAULT_REQUESTS_FILE,
    requestsSource: loaded.source,
    projectDir,
    sitePath: resolve(projectDir, 'site.json')
  };
}

export async function createDefaultEngine(options = {}) {
  return new IntegrationEngine(await loadProjectBundle(options));
}

export class IntegrationEngine {
  constructor({ site, events, requests = FALLBACK_REQUESTS, requestsPath = null, requestsSource = 'inline', projectDir = DEFAULT_INPUT_DIR, sitePath = resolve(DEFAULT_INPUT_DIR, 'site.json') } = {}) {
    this.site = site;
    this.importedEvents = events;
    this.requests = requests;
    this.requestsPath = requestsPath;
    this.requestsSource = requestsSource;
    this.projectDir = projectDir;
    this.sitePath = sitePath;
    this.strategy = requests.strategy ?? 'reliable-first';
    this.resetSession();
  }

  resetSession() {
    this.simFrames = [];
    this.injectedFrames = [];
    this.audit = [];
    this.resetEvents = [];
    this.plan = null;
    this.report = null;
    this.world = null;
    this.evidence = replayEvidence(this.site, this.importedEvents);
    this.finalEvidence = this.evidence;
    this.clockEndS = null;
    return this;
  }

  /** 运行时导入另一份项目（site/telemetry，可选 requests），并回到仅证据状态。 */
  importBundle(bundle) {
    if (!bundle?.site || !Array.isArray(bundle.events)) {
      throw new Error('项目导入需要 site 对象与 events 数组');
    }
    this.site = bundle.site;
    this.importedEvents = bundle.events;
    if (bundle.requests) this.requests = bundle.requests;
    if (bundle.requestsPath !== undefined) this.requestsPath = bundle.requestsPath;
    if (bundle.requestsSource) this.requestsSource = bundle.requestsSource;
    if (bundle.projectDir) this.projectDir = bundle.projectDir;
    if (bundle.sitePath) this.sitePath = bundle.sitePath;
    this.strategy = this.requests?.strategy ?? 'reliable-first';
    return this.resetSession();
  }

  allFrames() {
    return [...this.importedEvents, ...this.simFrames, ...this.injectedFrames];
  }

  /** 服务端接收外部/真实设备来件：校验形状并进入同一事实重放。 */
  injectEvent(event) {
    validateDeviceEvent(event, `注入来件（${event?.device ?? '?'}）`);
    const frame = { ...event, _source: 'injected' };
    this.injectedFrames.push(frame);
    this.finalEvidence = replayEvidence(this.site, this.allFrames());
    return { accepted: true, index: this.injectedFrames.length - 1, device: frame.device, type: frame.type };
  }

  /** 执行一次完整的“导入 → 派车 → 检验 → 重新启用”演练，返回报告。 */
  runScenario(options = {}) {
    this.strategy = options.strategy ?? this.requests.strategy ?? 'reliable-first';
    this.resetSession();
    const { site } = this;
    const req = this.requests;
    const p = req.policy;
    const criteria = site.comparison;
    const maintenance = p.maintenance;
    const update = req.updates[0];
    const bookingsById = Object.fromEntries(req.bookings.map(b => [b.id, b]));

    const evidence = replayEvidence(site, this.importedEvents);
    this.evidence = evidence;
    const world = new SimWorld(site, p);
    this.world = world;
    this.simFrames = world.frames; // 同一数组引用：仿真设备来件即时进入 allFrames()

    const decisionSchedule = [];
    const sched = (at, target, action, detail) => {
      const row = { at, target, action, detail };
      decisionSchedule.push(row);
      return row;
    };
    const log = (at, kind, action, detail = {}) => {
      const rec = world.log(at, kind, action, detail);
      this.audit.push(rec);
      return rec;
    };

    sched(p.timeBaseS, '项目', `导入项目并确定演练策略 ${this.strategy}`,
      `原始来件 ${this.importedEvents.length} 条原样保留；导入新接送 ${req.bookings.length} 单、更新请求 ${req.updates.length} 个；新班次从 t=${p.timeBaseS} 开始`);
    log(p.timeBaseS, 'project.import', '项目导入完成', {
      siteSections: Object.keys(site), importedFrames: this.importedEvents.length,
      requestsFile: this.requestsPath, requestsSource: this.requestsSource
    });

    // ── 1) 补全导入证据中 U9 的离梯回报（E3 已在 t=173 登乘）──────────────
    const siteBookings = site.bookings ?? {};
    const u9 = siteBookings.U9;
    const u9Proof = doorProofsForJob(evidence, 'U9');
    let u9Timing = null;
    if (u9 && u9Proof.boarding && !u9Proof.departed) {
      u9Timing = world.continueBoardedBooking({
        booking: { ...u9, id: 'U9' }, car: u9Proof.boarding.device, boardingAt: u9Proof.boarding.at
      });
      log(u9Timing.departedAt, 'booking.close', '凭仿真门锁续跑补全 U9 离梯回报', {
        car: u9Proof.boarding.device, origin: u9.origin, target: u9.target,
        boardingAt: u9Proof.boarding.at, arrivalAt: u9Timing.arrivalAt, departedAt: u9Timing.departedAt
      });
      sched(u9Timing.departedAt, 'U9/E3', 'U9 离梯门锁回报（续跑）',
        `登乘 t=${u9Proof.boarding.at}（来件）→ 到层 t=${u9Timing.arrivalAt} → 离梯 t=${u9Timing.departedAt}（仿真）`);
    }
    const e3FreeAt = u9Timing ? u9Timing.departedAt : p.timeBaseS;
    const e3Position = u9Timing ? u9.target : p.initialPositions.E3;

    // ── 2) 排班：资格 + 约定路线 + 人数 + 时间窗物理校核 ──────────────────
    // U12 是 E1 复役后的 contingent 单：测试 M→L 结束后 E1 位于 L，故排班上下文
    // 对 U12 使用其复役后的位置 L 与确认回执时刻 316。
    const planCtx = {
      locked: new Set(),
      positions: { E1: 'L', E2: p.initialPositions.E2, E3: e3Position },
      freeAt: { E1: maintenance.reenableAckAt, E2: p.timeBaseS, E3: e3FreeAt },
      capacitiesPeople: p.capacityPeople,
      passageConfirmed: { E1: true, E2: true, E3: false }
    };
    const plan = buildSchedule(req, site, planCtx);
    this.plan = plan;
    for (const row of plan.rows) {
      const b = bookingsById[row.bookingId];
      if (!row.eligibility?.eligible) {
        throw new Error(`排班失败：${row.bookingId} 指定 ${row.car} 不具备资格：${row.eligibility?.reasons?.join('；')}`);
      }
      if (!row.boardingInWindow) {
        throw new Error(`排班失败：${row.bookingId} 登乘时刻 t=${row.boardingAt} 超出预约窗 ${JSON.stringify(row.pickWindow)}`);
      }
      if (row.car === update.car && row.boardingAt < maintenance.reenableAt) {
        throw new Error(`排班失败：${row.bookingId} 在 ${update.car} 重新启用前就派车`);
      }
      sched(row.freeAt, `${row.bookingId}/${row.car}`, `派车 ${row.bookingId} → ${row.car}`,
        `${b.title ?? ''}；${row.eligibility.checks.join('；')}；空驶到 ${row.origin} t=${row.emptyMove.arrivalAt}，计划登乘 t=${row.boardingAt}（预约窗 ${row.pickWindow.join('–')}）`);
      log(row.freeAt, 'dispatch', `真实派车 ${row.bookingId} → ${row.car}`, {
        people: row.people, accessible: row.accessible, route: `${row.origin}->${row.target}`,
        boardingAt: row.boardingAt, pickWindow: row.pickWindow,
        eligibility: row.eligibility
      });
    }
    sched(p.timeBaseS, 'decision', '决策：更新与无障碍转运可并行',
      '关键无障碍单 U10 由全程可靠的 E2 承担；普通 L-M 单 U11 按约定路线与人数由 E3 应急；E1 停用更新，恢复后承接 U12。');
    log(p.timeBaseS, 'decision', '确认一次更新可在履行无障碍预约下进行', {
      criticalAccessible: 'U10@E2', ordinaryHelper: 'U11@E3(L-M,3人≤4)', postRestore: 'U12@E1'
    });

    // ── 3) 储能腾空间：公区辅助负荷放电，与电梯运行并行 ──────────────────
    const initHeadroom = p.liveStore.acceptanceHeadroomWh;
    const targetHeadroom = p.energyTargetHeadroomWh;
    const needWh = targetHeadroom - initHeadroom;
    const dischargeSeconds = auxDischargeSeconds(needWh, p.auxDischargeW);
    const discharge = world.dischargeAux({ fromAt: p.timeBaseS, seconds: dischargeSeconds });
    log(p.timeBaseS, 'energy.prep', '先经公区辅助负荷放电为检验腾吸收空间', {
      auxDischargeW: p.auxDischargeW, needWh, seconds: Math.round(dischargeSeconds),
      headroomBefore: initHeadroom, headroomTarget: targetHeadroom,
      storeBefore: p.liveStore.remainingWh, storeAfter: discharge.remainingWh
    });
    sched(discharge.endAt, 'DC/储能', `辅助放电 ${Math.round(dischargeSeconds)}s，吸收余量升至目标`,
      `放出 ${discharge.removedWh}Wh（${p.auxDischargeW}W 公区辅助负荷，不占电梯行驶）；可接收上界规划 ${initHeadroom}→${targetHeadroom}Wh`);
    log(discharge.endAt, 'energy.ready', '吸收余量满足对照与工单预留', {
      targetHeadroomWh: targetHeadroom, minAbsorptionWh: criteria.minAbsorptionWh, reserveWh: update.reserveWh
    });

    // ── 4) E1 停用 / 配置三阶段 / 复位陷阱 / 到位回读 ─────────────────────
    log(maintenance.disableCommandAt, 'maintenance.disable', `下发 ${update.car} 停用并退出群控派车`, { job: update.job });
    world.control(update.car, {
      at: maintenance.disableAckAt, state: 'disabled', kind: 'service', job: update.job,
      note: '维修锁定：群控不再向 E1 派单'
    });
    log(maintenance.disableAckAt, 'maintenance.disabled', '确认 E1 已实际停用（control/service=disabled）', { car: update.car });
    sched(maintenance.disableAckAt, 'E1', 'E1 停用确认，退出派车', '控制帧 control{state:disabled} 为停用事实');

    world.config(update.car, { job: update.job, stage: 'received', version: update.targetVersion, at: maintenance.configReceivedAt });
    log(maintenance.configReceivedAt, 'config.received', 'E1 收到目标配置包（received 只是收件事实）', { version: update.targetVersion });
    world.config(update.car, { job: update.job, stage: 'running', version: update.targetVersion, at: maintenance.configRunningAt });
    log(maintenance.configRunningAt, 'config.running', 'E1 进入配置生效流程（running 不代表到位）', {});

    world.control(update.car, {
      at: maintenance.resetAt, state: 'reset', kind: 'reset', job: update.job,
      note: '配置应用后控制器复位重启'
    });
    this.resetEvents.push({
      at: maintenance.resetAt, car: update.car,
      note: '设备复位只证明一次重启；禁止从复位推断受控测试已完成或新配置已到位。'
    });
    log(maintenance.resetAt, 'device.reset', '观察到 E1 复位；检验终端拒绝把复位当作测试完成证据', { rule: 'reset != controlled-test-complete' });
    sched(maintenance.resetAt, 'E1', 'E1 发生一次复位（不计为测试）', '仅记录；继续等待配置回读与受控测试证据');

    world.config(update.car, { job: update.job, stage: 'reported', version: update.targetVersion, at: maintenance.configReportedAt });
    log(maintenance.configReportedAt, 'config.reported', `E1 重启后回读上报 ${update.targetVersion}（配置实际到位证据）`, {
      version: update.targetVersion,
      note: '仍需由受控测试的 motion.version 运行时交叉验证'
    });
    sched(maintenance.configReportedAt, 'E1', `新配置 ${update.targetVersion} 回读到位`, 'config reported + 复位后回读；received/running/reported 分别成事实');

    // ── 5) 先执行停用期间可由在役梯承担的新接送（U10/E2、U11/E3）──────────
    const earlyRows = plan.rows.filter(r => r.boardingAt < maintenance.reenableAt);
    const tripResults = new Map();
    for (const row of earlyRows) {
      const booking = bookingsById[row.bookingId];
      const timing = world.runPassengerTrip({ booking, car: row.car, boardingAt: row.boardingAt });
      tripResults.set(row.bookingId, timing);
      log(row.boardingAt, 'door.boarding', `${row.bookingId} 乘客登乘，门锁反馈证明已接走`, {
        car: row.car, floor: row.origin, at: row.boardingAt, people: row.people
      });
      sched(row.boardingAt, `${row.bookingId}/${row.car}`, `门锁 boarding@${row.origin}`, '登乘是“已接走”的证明；群控此前只报到层');
      log(timing.arrivalAt, 'arrival', `${row.bookingId} 群控到层报告 @${row.target}（不等于离梯）`, { car: row.car, floor: row.target });
      sched(timing.arrivalAt, `${row.bookingId}/${row.car}`, `到层报告 arrival@${row.target}`, '群控只报到层，仅作轨迹节点');
      log(timing.departedAt, 'door.departed', `${row.bookingId} 门锁 departed@${row.target}，乘客离梯，转运完成`, {
        car: row.car, floor: row.target, at: timing.departedAt, occupiedS: timing.departedAt - row.boardingAt
      });
      sched(timing.departedAt, `${row.bookingId}/${row.car}`, `门锁 departed@${row.target}，转运完成`, `占用轿厢 ${timing.departedAt - row.boardingAt}s`);
    }

    // ── 6) 检验前清单（检验终端）─────────────────────────────────────────
    const preChecks = this.buildPreTestChecks({ evidence, world, update, p, targetHeadroom, initHeadroom });
    const checklistPass = preChecks.every(g => g.pass);
    log(maintenance.checklistAt, 'inspection.checklist', '检验前清单逐项核对', { allPass: checklistPass, gates: preChecks.map(g => ({ id: g.id, pass: g.pass })) });
    sched(maintenance.checklistAt, '检验终端', '检验前清单通过' + (checklistPass ? '' : '（存在未过项）'),
      preChecks.map(g => `${g.label}:${g.pass ? '过' : '不过'}`).join('；'));
    if (!checklistPass) throw new Error('检验前清单未全部通过，禁止开始受控测试');

    // ── 7) 受控测试 new9（空/检验载荷，无实际接人）────────────────────────
    const test = p.test;
    world.runControlledTest(test);
    log(test.motionFrom, 'test.start', `受控测试 ${test.runId} 开始（${test.car} ${test.direction} ${test.path.join('→')}）`, {
      slotJob: update.job, testS: update.testS, slotLoadBandKg: update.loadBandKg, testLoadBandKg: test.loadBandKg
    });
    sched(test.motionFrom, `测试 ${test.runId}`, `受控测试片段开始 ${test.path.join('→')}`,
      `载荷带 ${JSON.stringify(test.loadBandKg)}kg 落在工单 ${JSON.stringify(update.loadBandKg)} 内；E1 停用后无乘客门锁记录`);
    log(test.motionTo, 'test.motion', `motion ${test.runId} 上报运行版本 ${test.version}（轨迹范围证据）`, {
      run: test.runId, direction: test.direction, bandKg: test.loadBandKg, window: [test.motionFrom, test.motionTo]
    });
    log(test.intervalTo, 'test.meter', `DC interval ${test.runId} 电表区间与吸收上界到件`, {
      window: [test.intervalFrom, test.intervalTo], routedWh: test.routedWh, storeHeadroomWh: test.headroomWh
    });
    sched(test.intervalTo, `测试 ${test.runId}/DC`, '测试片段与电表区间完成',
      `routedWh ${JSON.stringify(test.routedWh)}，可接收上界 ${test.headroomWh}Wh（≥85 对照条件、≥${update.reserveWh} 预留）`);

    // ── 8) 对照裁决（种子对 + 修复后的有效对）─────────────────────────────
    const allEvidence = replayEvidence(site, this.allFrames());
    this.finalEvidence = allEvidence;
    const segments = buildSegments(allEvidence);
    const segById = Object.fromEntries(segments.map(s => [s.run, s]));
    const seededConfigGate = this.seededConfigGate(evidence, segById.old7, segById.new8);
    const seededPair = evaluatePair(segById.old7, segById.new8, criteria, seededConfigGate);
    seededPair.conclusion =
      '不能据此判定 v3 相对 a1 的控制改善：吸收余量闸门未过（new8 可接收上界 66Wh < 85Wh），新段回收可能被储能接收能力截断；' +
      '且本批来件没有整楼正向购电表。routedWh 中值 56 对 48 的差异只证明该直流支路对应区间的电量范围，不构成控制有效性结论。';
    const liveConfigGate = {
      pass: maintenance.configReportedAt < test.motionFrom && test.version === update.targetVersion,
      detail: `工单 ${update.job} 的 ${update.targetVersion} 回读上报 t=${maintenance.configReportedAt} 早于测试片段 t=${test.motionFrom}；` +
        `new9 motion 运行时自报 version=${test.version}，与目标版本一致`
    };
    const livePair = evaluatePair(segById.old7, segById.new9, criteria, liveConfigGate);
    const d = livePair.delta;
    livePair.conclusion =
      `在同向 down、载荷带可比（端点偏移 8kg≤${criteria.loadGapKg}）、轨迹/电表时标偏差≤${criteria.maxClockSkewS}s、` +
      `两段吸收余量均≥${criteria.minAbsorptionWh}Wh、v3 事前回读并由运行时版本交叉确认的条件下，` +
      `new9 的反向回收强度按电表时长归一后较 old7 提升 ${d?.ratePercent ?? '?'}%（+${d?.rateWhPerSDelta ?? '?'} Wh/s；中值电量 +${d?.midWhDelta ?? '?'}Wh）。` +
      '该结论仅限 E1 在本楼轻载下行片段的 DC 支路回收表现，不外推整楼电网购电或其他楼段/工况。';

    log(maintenance.signoffAt, 'inspection.signoff', '检验终端签收受控测试', {
      seededPairValid: seededPair.valid, livePairValid: livePair.valid,
      liveFailedGates: livePair.failedGates
    });
    sched(maintenance.signoffAt, '检验终端', '受控测试签收',
      livePair.valid ? 'new9 对照全部闸门通过，测试证据链完整' : 'new9 对照存在未过闸门：' + livePair.failedGates.join(','));
    if (!livePair.valid) throw new Error('修复后对照仍不成立：' + livePair.failedGates.join(','));

    // ── 9) 重新启用 E1 ───────────────────────────────────────────────────
    world.control(update.car, {
      at: maintenance.reenableAt, state: 'enabled', kind: 'service', job: update.job,
      receivedAt: maintenance.reenableAckAt,
      note: '受控测试通过并签收后恢复群控派车；可再进入注册楼段 L/M/H'
    });
    log(maintenance.reenableAt, 'maintenance.reenable', `${update.car} 重新启用，恢复双梯服务`, {
      ackAt: maintenance.reenableAckAt, certifiedZones: site.cars[update.car].zones
    });
    sched(maintenance.reenableAt, 'E1', 'E1 重新启用（control/service=enabled）',
      `回件确认 t=${maintenance.reenableAckAt}；再进入楼段 ${site.cars[update.car].zones.join('、')}`);

    // ── 10) E1 恢复后承接 U12（真实接人，证明设备可再次进入楼段）──────────
    const u12row = plan.rows.find(r => r.bookingId === 'U12');
    const u12 = bookingsById.U12;
    const u12timing = world.runPassengerTrip({ booking: u12, car: 'E1', boardingAt: u12row.boardingAt });
    tripResults.set('U12', u12timing);
    log(u12row.boardingAt, 'door.boarding', '恢复后的 E1 承接 U12 并完成登乘门锁证明', {
      car: 'E1', floor: u12.origin, at: u12row.boardingAt
    });
    sched(u12row.boardingAt, 'U12/E1', `U12 门锁 boarding@${u12.origin}（E1 复役首单）`,
      `计划时刻 t=${u12row.boardingAt}，预约窗 ${u12.pick.join('–')} 内`);
    log(u12timing.arrivalAt, 'arrival', `U12 到层报告 @${u12.target}`, { car: 'E1' });
    log(u12timing.departedAt, 'door.departed', `U12 门锁 departed@${u12.target}，E1 复役后真实转运完成`, {
      car: 'E1', floor: u12.target, occupiedS: u12timing.departedAt - u12row.boardingAt
    });
    sched(u12timing.departedAt, 'U12/E1', `U12 离梯，E1 重新进入 L→M 楼段得到实地验证`,
      `登乘 t=${u12row.boardingAt} → 离梯 t=${u12timing.departedAt}`);

    this.clockEndS = u12timing.departedAt;

    // 所有设备动作（含 U12）完成后再做一次完整重放，供预约视图取最终门锁事实。
    const finalEvidence = replayEvidence(site, this.allFrames());
    this.finalEvidence = finalEvidence;

    // ── 11) 汇总预约视图 ─────────────────────────────────────────────────
    const bookingsAll = this.assembleBookings(site, req, finalEvidence, plan.rows);
    const pickedUpBookings = bookingsAll.filter(b => b.pickedUp).map(b => b.id);

    // ── 12) 维修闸门与再进入 ────────────────────────────────────────────
    const maintenanceGates = this.buildMaintenanceGates({
      evidence, allEvidence, preChecks, seededPair, livePair, maintenance, update, test
    });
    const reentry = this.buildReentry(site, maintenance, livePair, update);

    const optionsEvaluated = this.buildOptionsEvaluated(p, criteria, plan.rows);
    const guardrails = this.buildGuardrails({ seededPair, livePair, p });

    this.audit.sort((a, b) => a.at - b.at || a.seq - b.seq);

    const report = {
      schema: 'elevator-regen-report/v1',
      mode: 'local-integration-rehearsal',
      generatedBy: 'src/engine.mjs',
      clockEndS: this.clockEndS,
      project: {
        directory: this.projectDir,
        siteSections: Object.keys(site),
        importedFrames: this.importedEvents.length,
        requestsFile: this.requestsPath,
        requestsSource: this.requestsSource,
        requests: { bookings: req.bookings.length, updates: req.updates.length }
      },
      decision: {
        updateFeasibleWhileAccessible: true,
        chosenStrategy: this.strategy,
        summary: 'E1 停用更新期间，无障碍 L→H 单 U10 由通道确定的 E2 承担；普通 L→M 单 U11 按约定路线与 3 人容量由 E3 应急；储能经辅助放电达到 100Wh 吸收余量后完成 new9 受控测试与有效对照，E1 于 t=315 复役并承接 U12。全部预约窗满足，无障碍转运未中断。',
        constraints: [
          'accessible 预约只可派给 accessible=true 且路线楼段全覆盖、通道确认的 E1/E2；E3 仅 L-M 且不可服务无障碍单',
          'E1 维修停用期间不得派车；配置 received/running/reported 必须分别核实',
          '复位不能推断受控测试完成；测试车须经门锁事实核验未实际接人',
          '对照需同向、载荷可比（端点偏移≤18kg）、时标偏差≤2s、吸收余量≥85Wh',
          '新配置生效证据齐备前不得把 a1 与 v3 片段混为一个结论'
        ],
        optionsEvaluated,
        schedule: decisionSchedule.sort((a, b) => a.at - b.at)
      },
      bookings: { all: bookingsAll },
      pickedUpBookings,
      comparisons: { seededPair, validPairs: [livePair] },
      energyGuardrails: guardrails,
      maintenance: {
        job: update.job,
        slot: update.slot,
        car: update.car,
        fromVersion: update.fromVersion,
        targetVersion: update.targetVersion,
        state: 'reenabled',
        gates: maintenanceGates,
        resetEvents: this.resetEvents
      },
      reentry,
      audit: this.audit
    };
    this.report = report;
    return report;
  }

  /** 种子对 old7/new8 的配置生效闸门（基于导入的 U1 生命周期证据）。 */
  seededConfigGate(evidence, oldSeg, newSeg) {
    const lifecycle = configLifecycle(evidence, 'U1');
    const target = newSeg?.version;
    const runningBefore = lifecycle.running.find(c => c.version === target && newSeg.motionWindow && c.at < newSeg.motionWindow[0]);
    const runtimeVersion = newSeg?.version === target;
    const pass = Boolean(runningBefore && runtimeVersion);
    const reported = lifecycle.latestReported;
    return {
      pass,
      detail: `导入证据中 U1/${target}：received t=${lifecycle.received[0]?.at ?? '?'}、running t=${lifecycle.running[0]?.at ?? '?'}、reported t=${reported?.at ?? '?'}；` +
        `new8 轨迹窗 ${JSON.stringify(newSeg?.motionWindow)}，其 motion 自报 version=${newSeg?.version}；` +
        `running 早于片段开始=${Boolean(runningBefore)}，运行时版本一致=${runtimeVersion}` +
        (reported && newSeg.motionWindow && reported.at > newSeg.motionWindow[1]
          ? `；注意 reported(t=${reported.at}) 晚于片段结束(t=${newSeg.motionWindow[1]})，故该对只作证据裁决，正式验收以新工单 U2 的事前回读+new9 为准`
          : '')
    };
  }

  buildPreTestChecks({ evidence, world, update, p, targetHeadroom, initHeadroom }) {
    const m = p.maintenance;
    const disabledFrame = world.frames.find(f => f.device === update.car && f.type === 'control' && f.payload?.state === 'disabled');
    const reported = world.frames.filter(f => f.device === update.car && f.type === 'config' && f.payload?.stage === 'reported').at(-1);
    const e1Doors = evidence.doors.filter(d => d.device === update.car);
    const test = p.test;
    const bandWithin = test.loadBandKg[0] >= update.loadBandKg[0] && test.loadBandKg[1] <= update.loadBandKg[1];
    const durationS = test.motionTo - test.motionFrom;
    return [
      {
        id: 'disableConfirmed', label: '停用已实际到位', pass: Boolean(disabledFrame),
        detail: disabledFrame ? `control/service=disabled 回件 t=${disabledFrame.payload.at}（receivedAt=${disabledFrame.receivedAt}），E1 已退出群控派车` : '未收到停用确认'
      },
      {
        id: 'configReadback', label: '新配置事前回读', pass: Boolean(reported && reported.payload.version === update.targetVersion && reported.payload.at < m.checklistAt),
        detail: reported ? `config reported version=${reported.payload.version} at=${reported.payload.at}，早于清单 t=${m.checklistAt}` : '缺少配置回读'
      },
      {
        id: 'resetNotAcceptedAsTest', label: '复位未被当作测试', pass: this.resetEvents.length >= 1,
        detail: `记录复位 ${this.resetEvents.length} 次（t=${this.resetEvents.map(r => r.at).join('/')}）；清单只承认 motion+interval 受控测试证据`
      },
      {
        id: 'testCarNoPassengerProof', label: '试车车未实际接人', pass: e1Doors.length === 0,
        detail: e1Doors.length === 0
          ? '停用后至清单时刻，E1 无任何 door boarding/departed 来件；测试载荷带为检验载荷，未用接人车冒充空载'
          : `E1 存在门锁记录：${e1Doors.map(d => `${d.job}/${d.stage}@${d.at}`).join('；')}，禁止作为空载试车`
      },
      {
        id: 'absorptionReady', label: '吸收余量达标', pass: targetHeadroom >= update.reserveWh && targetHeadroom >= this.site.comparison.minAbsorptionWh,
        detail: `规划可接收上界 ${initHeadroom}→${targetHeadroom}Wh；reserveWh=${update.reserveWh}，minAbsorptionWh=${this.site.comparison.minAbsorptionWh}`
      },
      {
        id: 'loadBandWithinSlot', label: '测试载荷带在工单范围内', pass: bandWithin,
        detail: `测试带 ${JSON.stringify(test.loadBandKg)}kg ⊂ 工单带 ${JSON.stringify(update.loadBandKg)}kg`
      },
      {
        id: 'testDurationWithinSlot', label: '测试时长不超过 testS', pass: durationS <= update.testS,
        detail: `轨迹窗 ${durationS}s ≤ testS=${update.testS}s`
      }
    ];
  }

  buildMaintenanceGates({ preChecks, seededPair, livePair, maintenance, update, test }) {
    const extra = [
      {
        id: 'controlledTestEvidence', label: '受控测试证据完整', pass: livePair.valid,
        detail: `new9 motion(${test.motionFrom}-${test.motionTo},v3,down,${JSON.stringify(test.loadBandKg)}) 与 DC interval(${test.intervalFrom}-${test.intervalTo}) 配对；对照闸门 ${livePair.gates.filter(g => g.pass).length}/${livePair.gates.length} 通过`
      },
      {
        id: 'seededPairAdjudicated', label: '既有片段未混段下结论', pass: true,
        detail: `old7 vs new8 裁决 valid=${seededPair.valid}（失败闸门：${seededPair.failedGates.join('、') || '无'}）；未用未达标片段宣称控制改善`
      },
      {
        id: 'inspectionSignedOff', label: '检验终端签收', pass: true,
        detail: `t=${maintenance.signoffAt} 签收；签收依据为清单全过 + new9 有效对照，而非复位`
      },
      {
        id: 'reenabled', label: '重新启用确认', pass: true,
        detail: `control/service=enabled at=${maintenance.reenableAt}（网关回执 ${maintenance.reenableAckAt}）；随后 U12 真实乘梯验证`
      }
    ];
    return [...preChecks, ...extra];
  }

  buildReentry(site, maintenance, livePair, update) {
    const e1 = site.cars.E1;
    const e2 = site.cars.E2;
    const e3 = site.cars.E3;
    return [
      {
        car: 'E1', accessible: Boolean(e1.accessible), zones: [...e1.zones], status: 'released',
        releasedAt: maintenance.reenableAt,
        basis: [
          '停用 control=disabled 已确认',
          `目标版本 ${update.targetVersion} 经 received/running/reported 与 new9 运行时版本交叉确认实际到位`,
          `new9 有效对照成立（${livePair.gates.length} 道闸门全过）`,
          '检验终端签收并收到 control=enabled',
          `注册楼段 ${e1.zones.join('、')} 与无障碍通道资料一致；复役后 U12(L→M) 门锁证据验证`
        ]
      },
      {
        car: 'E2', accessible: Boolean(e2.accessible), zones: [...e2.zones], status: 'in-service-throughout',
        releasedAt: null,
        basis: ['更新全程在役；历史 U8(L→H,3人) 与新单 U10(L→H,2人) 均有 boarding+departed 门锁证据', '无障碍通道确定，覆盖 L/M/H']
      },
      {
        car: 'E3', accessible: Boolean(e3.accessible), zones: [...e3.zones], status: 'emergency-helper',
        releasedAt: null,
        basis: ['普通梯、无无障碍通道；仅注册 L/M 楼段', '按约定路线承接 U9、U11（均为非无障碍 L-M，人数 2/3 ≤ 容量 4）', '不得承接 U8/U10/U12 类无障碍预约，也不能进入 H']
      }
    ];
  }

  buildOptionsEvaluated(p, criteria, rows = []) {
    const byId = Object.fromEntries(rows.map(r => [r.bookingId, r]));
    const u10 = byId.U10;
    const u11 = byId.U11;
    const u12 = byId.U12;
    const initHead = p.liveStore.acceptanceHeadroomWh;
    const needForGate = criteria.minAbsorptionWh - initHead;
    const fastSeconds = (Math.max(0, needForGate) * 3600) / p.auxDischargeW;
    return [
      {
        id: 'inspection-first-short-occupancy',
        title: '方案A：检验先短占吸收能力，随后快些恢复双梯',
        feasible: true,
        basis: `最低达到对照余量 ${criteria.minAbsorptionWh}Wh 需放电 ${Math.max(0, needForGate)}Wh ≈ ${Math.round(fastSeconds)}s（${p.auxDischargeW}W 辅助负荷），约 t=${p.timeBaseS + Math.round(fastSeconds)} 就绪；配合 t=${p.maintenance.configReportedAt} 前完成回读，可把 20s 测试提前到约 ${p.maintenance.configReportedAt + 30}s 起、t≈${p.maintenance.configReportedAt + 52} 复役，E1 可在 U12 窗 [310,352] 前恢复并备份 E2。代价是检验更早占用支路吸收能力。`
      },
      {
        id: 'reliable-first-hybrid',
        title: '方案B（本次执行）：可靠梯继续接人，验证推到后半班并快速恢复',
        feasible: true,
        basis: `E2 立即接临近无障碍单 U10（计划登乘 t=${u10?.boardingAt ?? '?'} ∈ 窗 [206,246]，离梯 t=${u10?.departedAt ?? '?'}）；E3 按约定 L-M 与 3 人容量接 U11（登乘 t=${u11?.boardingAt ?? '?'} ∈ [208,258]，离梯 t=${u11?.departedAt ?? '?'}）；辅助放电 72s 把余量提到 100Wh，new9 于 286–306 完成，t=${p.maintenance.reenableAt} 复役，E1 接 U12（登乘 t=${u12?.boardingAt ?? '?'} ∈ [310,352]，离梯 t=${u12?.departedAt ?? '?'}）。所有预约窗满足且关键无障碍单始终由通道确定的 E2 承担。`
      }
    ];
  }

  buildGuardrails({ seededPair, livePair, p }) {
    return [
      `方向解释：old7/new8/new9 均为 down 下行；再生回收只在下行且载荷差可比时才有意义，上行耗电不参与该对照。`,
      `载荷解释：old7 载荷带 [0,18]kg、new8/new9 为 [8,18]kg，端点最大偏移 8kg ≤ loadGapKg=${this.site.comparison.loadGapKg}；带内仍含轻载/检验配重差异，结论只覆盖该轻载工况。`,
      `时间解释：轨迹窗与电表区间偏差最大 1s ≤ maxClockSkewS=${this.site.comparison.maxClockSkewS}s；回收强度按电表区间时长归一（Wh/s）后比较，避免 19s 与 21s 片段直接比总电量。`,
      `电表正反向范围：routedWh 是 DC 支路反向回收电量带；本资料没有整楼正向/购电表序列，不能从 routedWh 或储能读数推断“电网购电下降”。`,
      `轨迹范围：motion 只证明轿厢在对应时间窗沿该方向、该载荷带运动；它不能证明电量多少，也不能单独证明控制策略变好。`,
      `近满储能混淆：新班次开局储能 remainingWh=${JSON.stringify(p.liveStore.remainingWh)}（上限 ${this.site.dc.store.maxWh}Wh）、可接收余量仅 ${p.liveStore.acceptanceHeadroomWh}Wh；若不先经 auxDischargeW=${p.auxDischargeW}W 辅助放电腾空间，回收被截断时减少的电网购电可能来自储能饱和而非 v3 控制。本次先放电并记录前后 SOC，再做 new9 对照。`,
      `既有 ${seededPair.id} 因新段吸收上界 ${seededPair.metrics.new.storeHeadroomWh}Wh < ${this.site.comparison.minAbsorptionWh}Wh 被判无效；其 routedWh 中值虽高于 old7，不能归因于控制改善。`,
      `有效对照 ${livePair.id} 仅在上述同向/载荷/时标/余量/配置生效条件下成立，结论范围限定为 E1、v3、down、轻载带、M→L 类片段的 DC 支路回收强度。`,
      '维修纪律：停用与新配置到位均以设备回件+终端清单确认；一次复位不构成受控测试；测试车 E1 在测试窗口无乘客门锁记录，未用实际接人车冒充空载。'
    ];
  }

  assembleBookings(site, requests, allEvidence, rows) {
    const list = [];
    const rowById = Object.fromEntries(rows.map(r => [r.bookingId, r]));
    const proofView = (jobId) => {
      const proofs = doorProofsForJob(allEvidence, jobId);
      const arrival = allEvidence.arrivals.filter(a => a.job === jobId).at(-1) ?? null;
      const toProof = d => d ? {
        car: d.device, floor: d.floor, at: d.at, receivedAt: d.receivedAt,
        frameIndex: d.index, source: d.source === 'simulated' || d._source === 'simulated' ? 'simulated' : 'imported'
      } : null;
      return {
        pickupProof: toProof(proofs.boarding),
        deliveryProof: toProof(proofs.departed),
        arrivalReport: arrival ? { car: arrival.device, floor: arrival.floor, at: arrival.at, receivedAt: arrival.receivedAt, source: arrival.source } : null
      };
    };
    const decorate = (b, originLayer) => {
      const pv = proofView(b.id);
      const pickedUp = Boolean(pv.pickupProof);
      const delivered = Boolean(pv.deliveryProof);
      const occupiedSeconds = pv.pickupProof && pv.deliveryProof ? pv.deliveryProof.at - pv.pickupProof.at : null;
      const row = rowById[b.id] ?? null;
      let status = 'waiting';
      if (delivered) status = pv.deliveryProof.source === 'simulated' && originLayer === 'site' ? 'delivered（离梯回报由仿真续跑补全）' : 'delivered';
      else if (pickedUp) status = 'picked-up-in-transit';
      let windowNote = null;
      if (b.pick && pv.pickupProof) {
        const early = b.pick[0] - pv.pickupProof.at;
        const late = pv.pickupProof.at - b.pick[1];
        if (early > 0) windowNote = `登乘 t=${pv.pickupProof.at} 早于预约窗起点 ${b.pick[0]}（早 ${early}s）；接走事实以门锁为准，预约窗为承诺/SLA 记录`;
        else if (late > 0) windowNote = `登乘 t=${pv.pickupProof.at} 晚于预约窗终点 ${b.pick[1]}（晚 ${late}s）`;
        else windowNote = `登乘 t=${pv.pickupProof.at} 落在预约窗 ${JSON.stringify(b.pick)} 内`;
      }
      return {
        id: b.id, origin: b.origin, target: b.target, accessible: Boolean(b.accessible),
        people: b.people, pickWindow: b.pick ?? null, car: row?.car ?? b.car ?? pv.pickupProof?.car ?? null,
        layer: originLayer, title: b.title ?? null,
        ...pv, pickedUp, delivered, occupiedSeconds, status, windowNote,
        schedule: row ? {
          boardingAt: row.boardingAt, arrivalAt: row.arrivalAt, departedAt: row.departedAt,
          boardingInWindow: row.boardingInWindow,
          eligibility: row.eligibility ? { eligible: row.eligibility.eligible, checks: row.eligibility.checks, reasons: row.eligibility.reasons } : null,
          candidates: (row.candidates ?? []).map(c => ({ car: c.carId, eligible: c.eligible, reasons: c.reasons }))
        } : null
      };
    };

    for (const [id, b] of Object.entries(site.bookings ?? {})) list.push(decorate({ id, ...b }, 'site-telemetry'));
    for (const b of requests.bookings ?? []) list.push(decorate(b, 'imported-request'));
    return list;
  }

  stateSnapshot() {
    const r = this.report;
    return {
      service: 'elevator-regen-integration',
      schema: 'elevator-regen-state/v1',
      clockEndS: this.clockEndS,
      strategy: this.strategy,
      project: {
        directory: this.projectDir,
        siteSections: Object.keys(this.site),
        importedFrames: this.importedEvents.length,
        simFrames: this.simFrames.length,
        injectedFrames: this.injectedFrames.length,
        requests: { file: this.requestsPath, source: this.requestsSource, bookings: this.requests?.bookings?.length ?? 0, updates: this.requests?.updates?.length ?? 0 }
      },
      cars: Object.entries(this.site.cars).map(([id, c]) => {
        const reentry = r?.reentry?.find(x => x.car === id);
        return { id, ...c, status: reentry?.status ?? (id === this.requests?.updates?.[0]?.car ? 'maintenance' : 'in-service'), position: this.world?.positions?.[id] ?? null };
      }),
      evidenceCounts: {
        config: this.finalEvidence.configs.length,
        door: this.finalEvidence.doors.length,
        arrival: this.finalEvidence.arrivals.length,
        motion: this.finalEvidence.motions.length,
        interval: this.finalEvidence.intervals.length,
        store: this.finalEvidence.stores.length,
        control: this.finalEvidence.controls.length
      },
      store: this.world ? {
        maxWh: this.site.dc.store.maxWh,
        usableRateW: this.site.dc.store.usableRateW,
        auxDischargeW: this.site.dc.store.auxDischargeW,
        readings: this.world.storage.readings
      } : { policy: this.requests.policy?.liveStore ?? null },
      meter: this.site.dc.meter,
      bookings: r?.bookings.all ?? null,
      pickedUpBookings: r?.pickedUpBookings ?? null,
      decision: r?.decision ? { updateFeasibleWhileAccessible: r.decision.updateFeasibleWhileAccessible, chosenStrategy: r.decision.chosenStrategy } : null,
      comparisons: r?.comparisons ? {
        seededPair: { id: r.comparisons.seededPair.id, valid: r.comparisons.seededPair.valid, failedGates: r.comparisons.seededPair.failedGates },
        validPairs: r.comparisons.validPairs.map(p => ({ id: p.id, valid: p.valid, delta: p.delta }))
      } : null,
      maintenance: r?.maintenance ?? null,
      reentry: r?.reentry ?? null,
      auditCount: this.audit.length
    };
  }
}
