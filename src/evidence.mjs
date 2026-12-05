// 把设备来件原样重放为“事实”。
// 关键区分（README）：
//  - config 的 received / running / reported 是不同事实；
//  - arrival（群控到层）不等于乘客接走/离梯；
//  - door 的 boarding / departed（门锁反馈）才证明登乘与离梯；
//  - motion 的 from/to 是行驶片段时间窗（轨迹范围），DC interval 的 from/to 是电表区间（电量范围）。

export function replayEvidence(site, events) {
  const evidence = {
    frames: [],
    configs: [],
    doors: [],
    arrivals: [],
    motions: [],
    intervals: [],
    stores: [],
    controls: [],
    warnings: []
  };

  events.forEach((raw, index) => {
    const frame = { ...raw, index, source: raw._source ?? 'imported' };
    evidence.frames.push(frame);
    const p = raw.payload ?? {};
    const base = {
      index,
      receivedAt: raw.receivedAt,
      device: raw.device,
      type: raw.type,
      source: frame.source
    };
    switch (raw.type) {
      case 'config':
        evidence.configs.push({
          ...base,
          job: p.job,
          stage: p.stage,
          version: p.version,
          at: p.at ?? null
        });
        break;
      case 'door':
        evidence.doors.push({
          ...base,
          job: p.job,
          stage: p.stage,
          floor: p.floor,
          at: p.at ?? null
        });
        break;
      case 'arrival':
        evidence.arrivals.push({
          ...base,
          job: p.job,
          floor: p.floor,
          at: p.at ?? null
        });
        break;
      case 'motion':
        evidence.motions.push({
          ...base,
          run: p.run,
          version: p.version,
          direction: p.direction,
          bandKg: Array.isArray(p.bandKg) ? [...p.bandKg] : null,
          from: p.from,
          to: p.to,
          path: Array.isArray(p.path) ? [...p.path] : null
        });
        break;
      case 'interval':
        evidence.intervals.push({
          ...base,
          run: p.run,
          from: p.from,
          to: p.to,
          routedWh: Array.isArray(p.routedWh) ? [...p.routedWh] : null,
          storeHeadroomWh: p.storeHeadroomWh ?? null
        });
        break;
      case 'store':
        evidence.stores.push({
          ...base,
          at: p.at ?? null,
          remainingWh: Array.isArray(p.remainingWh) ? [...p.remainingWh] : null
        });
        break;
      case 'control':
        evidence.controls.push({
          ...base,
          job: p.job ?? null,
          kind: p.kind ?? null,
          state: p.state ?? null,
          at: p.at ?? null,
          note: p.note ?? null
        });
        break;
      default:
        evidence.warnings.push(`第 ${index + 1} 条来件类型未建模：${raw.type}`);
    }
  });

  return evidence;
}

export function doorProofsForJob(evidence, jobId) {
  const doors = evidence.doors.filter(d => d.job === jobId);
  return {
    boarding: doors.find(d => d.stage === 'boarding') ?? null,
    departed: doors.find(d => d.stage === 'departed') ?? null,
    all: doors
  };
}

export function arrivalForJob(evidence, jobId) {
  const list = evidence.arrivals.filter(a => a.job === jobId);
  return list.length ? list[list.length - 1] : null;
}

export function configLifecycle(evidence, jobId) {
  const list = evidence.configs.filter(c => c.job === jobId);
  const byStage = stage => list.filter(c => c.stage === stage).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  return {
    all: list,
    received: byStage('received'),
    running: byStage('running'),
    reported: byStage('reported'),
    latestReported: byStage('reported').at(-1) ?? null
  };
}

/** 把同一 run 的 motion（轨迹）与 DC interval（电表区间）配成片段。 */
export function buildSegments(evidence) {
  const segments = new Map();
  for (const motion of evidence.motions) {
    segments.set(motion.run, { run: motion.run, motion, interval: null });
  }
  for (const interval of evidence.intervals) {
    const seg = segments.get(interval.run);
    if (seg) seg.interval = interval;
    else segments.set(interval.run, { run: interval.run, motion: null, interval });
  }
  return [...segments.values()].map(seg => ({
    run: seg.run,
    version: seg.motion?.version ?? null,
    direction: seg.motion?.direction ?? null,
    bandKg: seg.motion?.bandKg ?? null,
    motionWindow: seg.motion ? [seg.motion.from, seg.motion.to] : null,
    meterWindow: seg.interval ? [seg.interval.from, seg.interval.to] : null,
    routedWh: seg.interval?.routedWh ?? null,
    storeHeadroomWh: seg.interval?.storeHeadroomWh ?? null,
    motionFrame: seg.motion ?? null,
    intervalFrame: seg.interval ?? null
  }));
}
