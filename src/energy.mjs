// 回收效果对照：方向、载荷、时标、吸收余量四道闸；电表与轨迹各自只证明相应范围。
import {
  loadEndpointDeltaKg,
  bandMidDeltaKg,
  intervalSeconds,
  midpoint,
  round1,
  round2,
  windowSkewS
} from './domain.mjs';

/** 单个运行片段的可解释指标。 */
export function segmentMetrics(seg) {
  const motionS = seg.motionWindow ? intervalSeconds(seg.motionWindow) : null;
  const meterS = seg.meterWindow ? intervalSeconds(seg.meterWindow) : null;
  const routedMid = seg.routedWh ? midpoint(seg.routedWh) : null;
  return {
    motionWindowS: motionS,
    meterWindowS: meterS,
    routedLoWh: seg.routedWh?.[0] ?? null,
    routedHiWh: seg.routedWh?.[1] ?? null,
    routedMidWh: routedMid === null ? null : round2(routedMid),
    routedRateWhPerS: routedMid !== null && meterS ? round2(routedMid / meterS) : null,
    storeHeadroomWh: seg.storeHeadroomWh,
    trajectorySkewS:
      seg.motionWindow && seg.meterWindow ? windowSkewS(seg.motionWindow, seg.meterWindow) : null
  };
}

function gate(id, pass, label, detail) {
  return { id, pass: Boolean(pass), label, detail };
}

/**
 * 评估一对新旧片段是否构成“有效对照”。
 * criteria = site.comparison { loadGapKg, minAbsorptionWh, maxClockSkewS }
 * configGate: { pass, detail } 可选，用于要求新片段运行时目标版本已实际生效。
 */
export function evaluatePair(oldSeg, newSeg, criteria, configGate = null) {
  const oldM = segmentMetrics(oldSeg);
  const newM = segmentMetrics(newSeg);
  const gates = [];

  // 1) 行驶方向一致
  const sameDirection = oldSeg.direction && newSeg.direction && oldSeg.direction === newSeg.direction;
  gates.push(gate(
    'sameDirection',
    sameDirection,
    '同向行驶',
    `旧片段 ${oldSeg.run} direction=${oldSeg.direction ?? '未知'}；新片段 ${newSeg.run} direction=${newSeg.direction ?? '未知'}`
  ));

  // 2) 载荷可比：载荷带对应端点偏移不超过 loadGapKg
  let loadPass = false;
  let loadDetail = '缺少载荷带';
  if (oldSeg.bandKg && newSeg.bandKg) {
    const endpointDelta = loadEndpointDeltaKg(oldSeg.bandKg, newSeg.bandKg);
    const midDelta = bandMidDeltaKg(oldSeg.bandKg, newSeg.bandKg);
    loadPass = endpointDelta <= criteria.loadGapKg;
    loadDetail =
      `旧载荷带 ${JSON.stringify(oldSeg.bandKg)}kg，新载荷带 ${JSON.stringify(newSeg.bandKg)}kg；` +
      `端点最大偏移 ${endpointDelta}kg（阈值 ${criteria.loadGapKg}kg），带中值差 ${round1(midDelta)}kg`;
  }
  gates.push(gate('loadComparable', loadPass, '载荷可比', loadDetail));

  // 3) 时标符合：每段轨迹窗与电表区间的端点偏差不超过 maxClockSkewS
  const skews = [oldM.trajectorySkewS, newM.trajectorySkewS].filter(v => v !== null);
  const maxSkew = skews.length ? Math.max(...skews) : null;
  const timePass = maxSkew !== null && maxSkew <= criteria.maxClockSkewS;
  gates.push(gate(
    'timeConform',
    timePass,
    '时标符合',
    `轨迹窗与电表区间最大端点偏差 ${maxSkew === null ? '未知' : maxSkew + 's'}（阈值 ${criteria.maxClockSkewS}s）；` +
    `旧段偏差 ${oldM.trajectorySkewS ?? '未知'}s，新段偏差 ${newM.trajectorySkewS ?? '未知'}s`
  ));

  // 4) 吸收余量达到本楼对照条件（两段都不能被储能接收上限截断）
  const oldHead = oldM.storeHeadroomWh;
  const newHead = newM.storeHeadroomWh;
  const absorptionPass =
    oldHead !== null && newHead !== null &&
    oldHead >= criteria.minAbsorptionWh && newHead >= criteria.minAbsorptionWh;
  const failedHead = [];
  if (oldHead !== null && oldHead < criteria.minAbsorptionWh) failedHead.push(`旧段 ${oldSeg.run} ${oldHead}Wh`);
  if (newHead !== null && newHead < criteria.minAbsorptionWh) failedHead.push(`新段 ${newSeg.run} ${newHead}Wh`);
  gates.push(gate(
    'absorptionMargin',
    absorptionPass,
    '吸收余量达标',
    `对照条件 minAbsorptionWh=${criteria.minAbsorptionWh}；旧段可接收上界 ${oldHead ?? '未知'}Wh，` +
    `新段可接收上界 ${newHead ?? '未知'}Wh` +
    (failedHead.length ? `；未达标：${failedHead.join('；')}（回收电量可能被储能接收能力截断）` : '；两段均达标')
  ));

  // 5) 新配置在新片段运行时已实际生效（不能把生效前后的片段混在一起）
  if (configGate) {
    gates.push(gate('configEffective', configGate.pass, '新配置已实际生效', configGate.detail));
  }

  const failedGates = gates.filter(g => !g.pass).map(g => g.id);
  const delta = energyDelta(oldM, newM, criteria);

  return {
    id: `${oldSeg.run}-vs-${newSeg.run}`,
    oldRun: oldSeg.run,
    newRun: newSeg.run,
    oldVersion: oldSeg.version,
    newVersion: newSeg.version,
    gates,
    failedGates,
    valid: failedGates.length === 0,
    metrics: { old: oldM, new: newM },
    delta,
    evidenceScope: {
      trajectory: 'motion 片段只证明轿厢在该时间窗、该方向、该载荷带内发生了行驶（轨迹范围）。',
      meter: 'DC interval 的 routedWh 只证明该直流支路在对应电表区间内的反向回收电量范围；未含整楼正向购电表时，不能推断整楼电网购电变化。',
      storage: 'storeHeadroomWh 是区间可接收上界观测；储能近满时回收可能被截断或改道，购电减少不能单独归因于轿厢控制。'
    }
  };
}

/** 电量与按时间归一的回收强度差异。 */
export function energyDelta(oldM, newM) {
  if (oldM.routedMidWh === null || newM.routedMidWh === null) return null;
  const midDelta = round2(newM.routedMidWh - oldM.routedMidWh);
  const midPct = oldM.routedMidWh ? round1((midDelta / oldM.routedMidWh) * 100) : null;
  let ratePct = null;
  let rateDelta = null;
  if (oldM.routedRateWhPerS && newM.routedRateWhPerS) {
    rateDelta = round2(newM.routedRateWhPerS - oldM.routedRateWhPerS);
    ratePct = round1((rateDelta / oldM.routedRateWhPerS) * 100);
  }
  return { midWhDelta: midDelta, midPercent: midPct, rateWhPerSDelta: rateDelta, ratePercent: ratePct };
}

/** 检验前用公区辅助负荷放电腾空间所需秒数。 */
export function auxDischargeSeconds(needWh, auxDischargeW) {
  if (needWh <= 0) return 0;
  return (needWh * 3600) / auxDischargeW;
}

/** 电表校准修正：把读数带按 correctionWh 扩展为保守校正带（仅作解释，不参与有效性闸门）。 */
export function correctedBand(routedWh, correctionWh) {
  if (!routedWh) return null;
  return [round2(routedWh[0] - correctionWh), round2(routedWh[1] + correctionWh)];
}

/**
 * 分路表寄存器模型：支持 modulus 回绕与校准修正的双向累计。
 * 本地联调中既用于处理合成电表区间，也用于说明正/反向各自的证明范围。
 */
export class BranchMeter {
  constructor({ modulusWh = 800, correctionWh = 2 } = {}) {
    this.modulusWh = modulusWh;
    this.correctionWh = correctionWh;
    this.forwardRegisterWh = 0; // 电网/前向送入支路
    this.reverseRegisterWh = 0;  // 轿厢再生反向送入直流支路
    this.intervals = [];
  }

  _wrap(value) {
    if (!this.modulusWh) return value;
    return ((value % this.modulusWh) + this.modulusWh) % this.modulusWh;
  }

  /** 记录一个区间观测（routedWh 为设备给出的回收电量带）。 */
  observeInterval(interval) {
    const corrected = correctedBand(interval.routedWh, this.correctionWh);
    const record = {
      run: interval.run,
      window: [interval.from, interval.to],
      rawRoutedWh: interval.routedWh ?? null,
      correctedRoutedWh: corrected,
      storeHeadroomWh: interval.storeHeadroomWh ?? null,
      modulusWh: this.modulusWh,
      correctionWh: this.correctionWh,
      wrapNote: this.modulusWh ? `寄存器按 ${this.modulusWh}Wh 回绕，跨回绕区间需按增量复原` : null
    };
    this.intervals.push(record);
    return record;
  }

  /** 模拟一次正/反向采样累计（Wh 增量），返回回绕后的寄存器读数。 */
  sample({ forwardWh = 0, reverseWh = 0 } = {}) {
    this.forwardRegisterWh = this._wrap(this.forwardRegisterWh + forwardWh);
    this.reverseRegisterWh = this._wrap(this.reverseRegisterWh + reverseWh);
    return {
      forwardRegisterWh: round2(this.forwardRegisterWh),
      reverseRegisterWh: round2(this.reverseRegisterWh),
      modulusWh: this.modulusWh
    };
  }
}

/** 储能模型：容量、可用功率与辅助放电。 */
export class Storage {
  constructor(siteDc) {
    this.maxWh = siteDc?.store?.maxWh ?? 600;
    this.usableRateW = siteDc?.store?.usableRateW ?? 13500;
    this.auxDischargeW = siteDc?.store?.auxDischargeW ?? 2500;
    this.socMidWh = null;
    this.readings = [];
  }

  setReading(remainingWh, at) {
    this.socMidWh = midpoint(remainingWh);
    const rec = { at, remainingWh, socMidWh: round2(this.socMidWh), socHeadroomWh: round2(this.maxWh - this.socMidWh) };
    this.readings.push(rec);
    return rec;
  }

  /** 以 auxDischargeW 放电 seconds 秒，返回实际放出 Wh 与新 SOC 带（按测量带宽度保守表达）。 */
  discharge(seconds, at) {
    const removedWh = (this.auxDischargeW * seconds) / 3600;
    const before = this.socMidWh ?? 0;
    const after = Math.max(0, before - removedWh);
    const bandHalf = 4; // 与现场读数一样保留观测带宽
    const remainingWh = [Math.round(after - bandHalf), Math.round(after + bandHalf)];
    const rec = this.setReading(remainingWh, at);
    return { seconds, removedWh: round2(removedWh), ...rec };
  }
}
