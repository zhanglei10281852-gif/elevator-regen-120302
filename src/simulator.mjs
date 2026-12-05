// 本地合成设备：模拟轿厢、门锁、分路表、储能与检验终端记录。
// 设备动作由本文件的仿真定义产生（README 末句）；所有合成来件带 _source='simulated'，
// 与 inputs/telemetry.json 的原始来件严格区分，但报文形状与既有设备来件一致。
import { BranchMeter, Storage } from './energy.mjs';
import { tripTiming } from './planner.mjs';

let frameSeq = 0;

export class SimWorld {
  constructor(site, policy) {
    this.site = site;
    this.policy = policy;
    this.frames = [];
    this.audit = [];
    this.positions = { ...(policy.initialPositions ?? {}) };
    this.meter = new BranchMeter(site.dc?.meter ?? {});
    this.storage = new Storage(site.dc ?? {});
    if (policy.liveStore) {
      this.storage.setReading(policy.liveStore.remainingWh, policy.liveStore.at);
    }
  }

  /** 检验终端/值班室审计记录（不是设备来件，单独落 audit.jsonl）。 */
  log(at, kind, action, detail = {}) {
    const rec = { seq: ++frameSeq, at, terminal: 'inspection-terminal', kind, action, detail };
    this.audit.push(rec);
    return rec;
  }

  /** 产生一条与 telemetry 同形状的设备来件。 */
  emit(device, type, payload, { receivedAt, source = 'simulated' } = {}) {
    const at = receivedAt ?? this.defaultReceivedAt(type, payload);
    const frame = { receivedAt: at, device, type, payload, _source: source };
    this.frames.push(frame);
    return frame;
  }

  defaultReceivedAt(type, payload) {
    const obs = payload?.at ?? payload?.to ?? payload?.intervalTo ?? 0;
    return Math.round(obs) + 1;
  }

  control(car, { at, state, kind = 'service', job = null, note = null, receivedAt }) {
    return this.emit(car, 'control', { job, kind, state, at, note }, { receivedAt: receivedAt ?? at + 1 });
  }

  config(car, { job, stage, version, at, receivedAt }) {
    return this.emit(car, 'config', { job, stage, version, at }, { receivedAt: receivedAt ?? at + 1 });
  }

  door(car, { job, stage, floor, at, receivedAt }) {
    return this.emit(car, 'door', { job, stage, floor, at }, { receivedAt: receivedAt ?? at + 2 });
  }

  arrival(car, { job, floor, at, receivedAt }) {
    return this.emit(car, 'arrival', { job, floor, at }, { receivedAt: receivedAt ?? at + 3 });
  }

  motion(payload, { receivedAt } = {}) {
    return this.emit(payload.run ? (payload.car ?? 'E1') : 'E1', 'motion', payload, {
      receivedAt: receivedAt ?? payload.to + 1
    });
  }

  interval(payload, { receivedAt } = {}) {
    const frame = this.emit('DC', 'interval', payload, { receivedAt: receivedAt ?? payload.to + 3 });
    this.meter.observeInterval(payload);
    return frame;
  }

  storeReading({ at, remainingWh, receivedAt }) {
    this.storage.setReading(remainingWh, at);
    return this.emit('DC', 'store', { at, remainingWh }, { receivedAt: receivedAt ?? at + 2 });
  }

  /**
   * 执行一次真实（合成）乘梯：门锁 boarding 证明登乘，arrival 只是到层报告，
   * door departed 证明离梯。返回三个时刻。
   */
  runPassengerTrip({ booking, car, boardingAt }) {
    const timing = tripTiming({
      boardingAt,
      origin: booking.origin,
      target: booking.target,
      policy: this.policy
    });
    this.door(car, { job: booking.id, stage: 'boarding', floor: booking.origin, at: boardingAt });
    this.arrival(car, { job: booking.id, floor: booking.target, at: timing.arrivalAt });
    this.door(car, { job: booking.id, stage: 'departed', floor: booking.target, at: timing.departedAt });
    this.positions[car] = booking.target;
    return timing;
  }

  /** 补全导入证据中已登乘但未见离梯回报的预约（用同一仿真物理定义续跑）。 */
  continueBoardedBooking({ booking, car, boardingAt }) {
    const timing = tripTiming({
      boardingAt,
      origin: booking.origin,
      target: booking.target,
      policy: this.policy
    });
    this.arrival(car, { job: booking.id, floor: booking.target, at: timing.arrivalAt });
    this.door(car, { job: booking.id, stage: 'departed', floor: booking.target, at: timing.departedAt });
    this.positions[car] = booking.target;
    return timing;
  }

  /** 检验前经公区辅助负荷放电腾储能空间（不占用电梯行驶）。 */
  dischargeAux({ fromAt, seconds }) {
    const endAt = fromAt + seconds;
    const result = this.storage.discharge(seconds, Math.round(endAt));
    this.storeReading({ at: Math.round(endAt), remainingWh: result.remainingWh });
    return { fromAt, endAt: Math.round(endAt), ...result };
  }

  /** 产生受控测试的 motion + DC interval 配对帧。 */
  runControlledTest(test) {
    const motionPayload = {
      run: test.runId,
      version: test.version,
      direction: test.direction,
      bandKg: test.loadBandKg,
      from: test.motionFrom,
      to: test.motionTo,
      path: test.path ?? null
    };
    const motionFrame = this.motion({ ...motionPayload, car: test.car }, { receivedAt: test.motionTo + 1 });
    this.positions[test.car] = test.path?.at(-1) ?? this.positions[test.car];
    const intervalPayload = {
      run: test.runId,
      from: test.intervalFrom,
      to: test.intervalTo,
      routedWh: test.routedWh,
      storeHeadroomWh: test.headroomWh
    };
    const intervalFrame = this.interval(intervalPayload, { receivedAt: test.intervalTo + 3 });
    // 测试后储能记账（回收电量中值入储能，仅作状态演示）
    const routedMid = (test.routedWh[0] + test.routedWh[1]) / 2;
    const soc = Math.min(this.site.dc.store.maxWh, (this.storage.socMidWh ?? 0) + routedMid);
    const remaining = [Math.round(soc - 4), Math.round(soc + 4)];
    this.storeReading({ at: test.intervalTo + 2, remainingWh: remaining });
    return { motionFrame, intervalFrame };
  }
}
