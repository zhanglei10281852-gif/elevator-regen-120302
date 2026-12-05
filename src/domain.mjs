// 领域纯函数：楼段路线、时间窗、载荷带、时标偏差与来件校验。
// 所有时间均为“场景秒”，各资料共用同一时间轴（见 README）。

export const FLOOR_ORDER = ['L', 'M', 'H'];

export function floorIndex(floor) {
  const i = FLOOR_ORDER.indexOf(floor);
  if (i < 0) throw new Error('未知楼段：' + String(floor));
  return i;
}

export function midpoint(range) {
  if (!Array.isArray(range) || range.length !== 2) throw new Error('区间应为 [lo, hi]');
  return (Number(range[0]) + Number(range[1])) / 2;
}

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function round2(value) {
  return Math.round(value * 100) / 100;
}

/** 计算一条路线经过的边与行驶秒数（edgeTravelS 键形如 "L-M"）。 */
export function routeTiming(origin, target, edgeTravelS) {
  const a = floorIndex(origin);
  const b = floorIndex(target);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const edges = [];
  let seconds = 0;
  for (let i = lo; i < hi; i += 1) {
    const key = `${FLOOR_ORDER[i]}-${FLOOR_ORDER[i + 1]}`;
    const edgeS = Number(edgeTravelS?.[key] ?? 0);
    if (!Number.isFinite(edgeS) || edgeS < 0) throw new Error('路线边时长无效：' + key);
    edges.push(key);
    seconds += edgeS;
  }
  return { edges, seconds, direction: b > a ? 'up' : b < a ? 'down' : 'idle' };
}

export function coversZone(zones, floor) {
  return Array.isArray(zones) && zones.includes(floor);
}

/** 载荷带端点差：对应端点（下界对下界、上界对上界）的最大偏移。 */
export function loadEndpointDeltaKg(a, b) {
  return Math.max(Math.abs(Number(a[0]) - Number(b[0])), Math.abs(Number(a[1]) - Number(b[1])));
}

export function bandOverlapKg(a, b) {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

export function bandMidDeltaKg(a, b) {
  return Math.abs(midpoint(a) - midpoint(b));
}

/** 两个时间窗对应端点的最大偏差（秒）。 */
export function windowSkewS(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}

export function withinWindow(windowStartEnd, at) {
  return Array.isArray(windowStartEnd) && at >= windowStartEnd[0] && at <= windowStartEnd[1];
}

export function intervalSeconds(window) {
  return Number(window[1]) - Number(window[0]);
}

/** 与 inspect-inputs.mjs 相同的来件形状校验，供服务端注入设备帧复用。 */
export function validateDeviceEvent(event, indexLabel = '设备记录') {
  const { receivedAt, device, type, payload } = event ?? {};
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0 || typeof device !== 'string' ||
      !device || typeof type !== 'string' || !type || !payload || typeof payload !== 'object' ||
      Array.isArray(payload)) {
    throw new Error(indexLabel + '格式错误：需要 receivedAt(非负整数)、device、type、payload(对象)');
  }
  return true;
}

/** 从一条来件的 payload 中取设备观测时间（at 优先；区间取起止中点不适用，这里只返回锚点）。 */
export function observationAt(payload) {
  if (payload && Number.isFinite(payload.at)) return payload.at;
  if (payload && Number.isFinite(payload.readingAt)) return payload.readingAt;
  if (payload && Number.isFinite(payload.observedAt)) return payload.observedAt;
  if (payload && Number.isFinite(payload.sampleAt)) return payload.sampleAt;
  if (payload && Number.isFinite(payload.from) && Number.isFinite(payload.to)) return payload.to;
  return null;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
