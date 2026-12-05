// 派车规则与排班：
//  - accessible 预约只能派给 accessible=true 且路线楼段全部在其 zones 内、并已确认通道的轿厢；
//  - E3 这类普通梯只能应急分担“约定路线 + 在场人数/容量”都满足的非无障碍单；
//  - 维修停用中的轿厢不得参与派车；
//  - 预约窗是承诺窗口，门锁登乘时间才是接走证据；排班用物理行驶时长给出可核验时刻。
import { coversZone, routeTiming, withinWindow } from './domain.mjs';

export function tripTiming({ boardingAt, origin, target, policy }) {
  const route = routeTiming(origin, target, policy.edgeTravelS);
  const arrivalAt = boardingAt + Number(policy.settleS ?? 3) + route.seconds;
  const departedAt = arrivalAt + Number(policy.doorCycleS ?? 11);
  return { route, boardingAt, arrivalAt, departedAt };
}

export function emptyMoveArrival({ fromFloor, toFloor, at, policy }) {
  const route = routeTiming(fromFloor, toFloor, policy.edgeTravelS);
  return { route, arrivalAt: at + route.seconds };
}

/**
 * 判断某轿厢能否接某预约。
 * ctx: { locked: Set<carId>, capacitiesPeople: {car: n}, agreedRoutes: {bookingId:[floors]} }
 */
export function assessEligibility(car, booking, ctx = {}) {
  const reasons = [];
  const ok = [];
  if (ctx.locked?.has(car.id)) {
    reasons.push(`轿厢 ${car.id} 处于维修停用/检验状态，禁止派车`);
  } else {
    ok.push('轿厢在役');
  }
  if (!coversZone(car.zones, booking.origin)) {
    reasons.push(`${car.id} 不覆盖起点楼段 ${booking.origin}（注册楼段 ${car.zones.join('/')}）`);
  } else {
    ok.push(`覆盖起点 ${booking.origin}`);
  }
  if (!coversZone(car.zones, booking.target)) {
    reasons.push(`${car.id} 不覆盖目的楼段 ${booking.target}（注册楼段 ${car.zones.join('/')}）`);
  } else {
    ok.push(`覆盖目的 ${booking.target}`);
  }
  if (booking.accessible) {
    if (!car.accessible) {
      reasons.push(`预约 ${booking.id} 为无障碍转运，${car.id} 无无障碍通道，不能承接`);
    } else if (ctx.passageConfirmed?.[car.id] === false) {
      reasons.push(`${car.id} 无障碍通道尚未确认`);
    } else {
      ok.push('无障碍通道已确认');
    }
  }
  // 约定路线是该预约的代接约束：只要预约（或派车上下文）给出约定路线，就逐边核对。
  const agreed = ctx.agreedRoutes?.[booking.id] ?? booking.agreedRoute ?? null;
  if (agreed) {
    const route = routeTiming(booking.origin, booking.target, ctx.edgeTravelS ?? {});
    const missing = route.edges.map(e => e.split('-')).flat().filter(f => !agreed.includes(f));
    if (missing.length) {
      reasons.push(`约定路线不含楼段 ${[...new Set(missing)].join('/')}，${car.id} 不得代接`);
    } else {
      ok.push(`约定路线 ${agreed.join('→')} 与实际路线一致`);
    }
  }
  const capacity = ctx.capacitiesPeople?.[car.id] ?? car.capacityPeople ?? null;
  if (capacity !== null && Number.isFinite(capacity) && booking.people > capacity) {
    reasons.push(`在场 ${booking.people} 人超过 ${car.id} 容量 ${capacity} 人`);
  } else if (capacity !== null) {
    ok.push(`在场 ${booking.people} 人 ≤ 容量 ${capacity} 人`);
  }
  return { eligible: reasons.length === 0, carId: car.id, reasons, checks: ok };
}

/** 按规则为预约选择轿厢（优先显式指定且通过资格校验的车）。 */
export function chooseCar(booking, carsById, ctx) {
  const candidates = Object.values(carsById).map(car => assessEligibility(car, booking, ctx));
  const eligible = candidates.filter(c => c.eligible);
  if (booking.car && carsById[booking.car]) {
    const specified = candidates.find(c => c.carId === booking.car);
    return { chosen: booking.car, assessment: specified, candidates };
  }
  // 无障碍单优先 accessible；普通单优先专用/普通梯并让主梯保留给无障碍。
  eligible.sort((a, b) => {
    const ca = carsById[a.carId];
    const cb = carsById[b.carId];
    if (Boolean(ca.accessible) !== Boolean(cb.accessible)) return ca.accessible ? 1 : -1;
    return a.carId.localeCompare(b.carId);
  });
  return { chosen: eligible[0]?.carId ?? null, assessment: eligible[0] ?? null, candidates };
}

/**
 * 为新批次构建可执行排班。时间均为场景秒；返回每条派车的时刻与窗内校验。
 * worldState: { positions: {car: floor}, freeAt: {car: seconds} }
 */
export function buildSchedule(requests, site, ctx) {
  const policy = requests.policy;
  const carsById = Object.fromEntries(Object.entries(site.cars).map(([id, c]) => [id, { ...c, id }]));
  const schedule = [];
  const rows = [];

  for (const booking of requests.bookings) {
    const selection = chooseCar(booking, carsById, {
      ...ctx,
      edgeTravelS: policy.edgeTravelS,
      capacitiesPeople: policy.capacityPeople,
      agreedRoutes: Object.fromEntries(requests.bookings.map(b => [b.id, b.agreedRoute]))
    });
    const carId = selection.chosen ?? booking.car;
    const car = carsById[carId];
    const position = ctx.positions?.[carId] ?? car.zones[0];
    const freeAt = ctx.freeAt?.[carId] ?? policy.timeBaseS;
    const move = emptyMoveArrival({ fromFloor: position, toFloor: booking.origin, at: freeAt, policy });
    const boardingAt = move.arrivalAt + Number(policy.doorOpenS ?? 2);
    const timing = tripTiming({ boardingAt, origin: booking.origin, target: booking.target, policy });
    const boardingInWindow = withinWindow(booking.pick, boardingAt);
    const row = {
      bookingId: booking.id,
      car: carId,
      accessible: booking.accessible,
      people: booking.people,
      origin: booking.origin,
      target: booking.target,
      pickWindow: booking.pick,
      eligibility: selection.assessment,
      candidates: selection.candidates,
      positionAtStart: position,
      freeAt,
      emptyMove: { from: position, to: booking.origin, arrivalAt: move.arrivalAt },
      boardingAt,
      arrivalAt: timing.arrivalAt,
      departedAt: timing.departedAt,
      boardingInWindow,
      status: boardingInWindow ? 'scheduled' : 'windowMiss'
    };
    rows.push(row);
    schedule.push(row);
    // 顺序占用：该车本单离梯后才空闲
    ctx.freeAt ??= {};
    ctx.freeAt[carId] = timing.departedAt;
    ctx.positions ??= {};
    ctx.positions[carId] = booking.target;
  }
  return { rows, carsById };
}
