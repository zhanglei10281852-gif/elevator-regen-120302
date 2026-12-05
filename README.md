# 电梯更新检验与无障碍调度

模拟乘梯、门控和支路电量，只用于本地物业演练。

本仓库在原始资料读取工具之外，提供一个**零第三方依赖的 Node.js 22 本地联调服务**：接入模拟轿厢（E1/E2/E3）、门锁与到层状态、DC 分路表、公区储能和检验终端，并把 `inputs/requests.json` 中新导入的接送与更新请求真正跑完“派车 → 检验 → 重新启用”，产出接走预约、有效节能对照和设备可再进入楼段三类结论。

## 现场资料

- inputs/site.json 是设备能力、场地图和现场登记资料，字段按所在设备的单位读。
- inputs/telemetry.json 是设备观测来件。receivedAt 是网关收件时间，device 标识发送端，type 标识消息，payload 内的 at、readingAt、observedAt、sampleAt 或区间起止是设备观测时间。时间从场景起点按秒计算，各资料使用同一时间轴。原样保留补报与重送。
- inputs/requests.json 是本次“项目导入”的新接送预约（U10/U11/U12）与更新请求（U2，沿用 site.slots.U1 的检验参数），并给出仿真排班策略与物理时刻参数。

轿厢配置的 received、running 与 reported 是不同事实。乘客登乘与离梯独立于到层。能量 Wh，storeHeadroomWh 是测试区间可接收上界观测。有效对照需同向、载荷可比、时标符合、且吸收余量达到本楼对照条件。auxDischargeW 指可在不占电梯行驶的公区辅助负荷，为检验前腾储能空间提供一个可能路径。

## 本地检查（原有测试保持不变）

使用 Node.js 22。读取工具会显示资料段、设备和来件数，可传入另一份包含两种 JSON 的目录。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
node inspect-inputs.mjs outputs/replay   # 也可再导入演练生成的回放目录
npm test                                # 原 3 项 + 联调服务 10 项，共 13 项
```

现有测试检查载荷读取、备用目录及坏记录提示。设备动作由本地合成数据和仿真定义（见 src/simulator.mjs）。

## 联调服务

```sh
# 一键跑完导入请求的完整演练，写 outputs/ 报告并打印三类结论
npm run scenario                 # = node run-scenario.mjs

# 启动 HTTP 联调服务（启动即自动执行一次演练；默认 127.0.0.1:8787）
npm start                        # = node server.mjs
PORT=8787 HOST=0.0.0.0 npm start
AUTO_RUN=0 npm start            # 只载入原始证据，通过 API 手动触发

# 等价 CLI
node cli.mjs run --dir inputs --requests inputs/requests.json --out outputs
node cli.mjs serve --port 8787
node cli.mjs inspect inputs
```

打开 `http://127.0.0.1:8787/` 即检验终端页面：决策排班、预约门锁证明、对照闸门、维修清单、再进入楼段、储能记账与设备来件流均可查看，并可在页面上重跑全流程。

### HTTP API

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/state` | 车辆、证据计数、储能、预约、对照摘要、维修与再进入状态 |
| `GET /api/report` | 完整报告（未演练时自动执行一次） |
| `GET /api/events?device=&type=&source=` | 设备来件（原始 imported / 仿真 simulated / 注入 injected） |
| `POST /api/project/import` | 导入项目：`{"dir":"inputs"}`（含 site/telemetry/requests）或内联 `{"site":{...},"events":[...],"requests":{...}}` |
| `POST /api/events` | 注入一条设备来件（同 telemetry 形状，坏记录返回 400） |
| `POST /api/scenario/run` | 重新执行完整演练，body 可带 `{"strategy":"reliable-first"}` |
| `POST /api/reset` | 清空演练会话，回到仅导入证据 |

## 代码结构

```
inspect-inputs.mjs        原始 site/telemetry 读取与校验（未改动）
server.mjs                HTTP 服务入口（启动即演练）
cli.mjs / run-scenario.mjs 命令行与一键演练
inputs/requests.json      新接送 + 更新请求导入批次与仿真策略
src/domain.mjs            楼段路线、时间窗/偏差、载荷带、来件校验等纯函数
src/evidence.mjs          来件重放：config/door/arrival/motion/interval/store/control 事实分离
src/energy.mjs            对照五闸门、电量归一、辅助放电、分路表与储能模型
src/planner.mjs           无障碍通道、约定路线、人数容量、停用锁定与排班时刻
src/simulator.mjs         合成轿厢/门锁/电表/储能设备与检验终端审计
src/engine.mjs            编排：导入→补证→排班→腾能→维修→测试→对照→复役→报告
src/report.mjs            outputs/report.json 与 report.md、events/audit、可再导入 replay
src/http.mjs              零依赖 HTTP API 与静态终端
public/index.html         检验终端单页（无外部依赖）
test/service.test.mjs     10 项端到端与规则测试
outputs/                  演练产物（report.json/report.md、events.jsonl、audit.jsonl、replay/）
```

## 本次演练的结论（由 `npm run scenario` 实际算出）

1. **更新可以在不中断无障碍转运的情况下进行。** 新班次 t=200 起：
   - 临近无障碍单 **U10（L→H，2 人）** 由通道确定、全程在役的 **E2** 承担：空驶回 L 后 t=232 门锁 boarding（预约窗 206–246），t=265 到层，t=276 门锁 departed。
   - 普通单 **U11（L→M，3 人）** 按约定路线 L-M 与 E3 容量 4 人由普通梯 **E3** 应急：t=221 登乘（窗 208–258），t=251 离梯。
   - 导入证据中已登乘的 **U9（E3，t=173 boarding）** 由仿真按同一物理定义补全 t=192 到层、t=203 离梯回报；历史 **U8（E2，L→H，3 人）** 凭 t=92 boarding 与 t=136 departed 判定已完整接走。
   - E1 完成停用确认（t=204 `control=disabled`）→ v3 配置 received/running/复位/t=228 reported 回读 → 辅助放电 72s（2500W，腾出 50Wh，吸收余量 50→100Wh）→ t=286–306 受控测试 `new9`（down M→L，载荷带 [8,18]kg 在工单 [0,45] 内，E1 无乘客门锁记录）→ t=312 签收 → t=315 `control=enabled` 复役 → 承接后半班无障碍单 **U12（L→M，1 人）**，t=318 登乘、t=348 离梯。
   - 已凭门锁证明接走的预约：**U8、U9、U10、U11、U12**。
2. **有效的节能对照。** 既有 `old7(a1) vs new8(v3)` 五闸门中四道通过（同向 down；载荷带端点偏移 8kg≤18；轨迹/电表时标偏差最大 1s≤2；配置运行时版本证据成立），但**吸收余量闸门失败**：new8 区间可接收上界仅 66Wh < `minAbsorptionWh=85`（也低于工单 reserveWh=90），回收可能被截断，因此该对**不能**归因于 v3 控制改善（其 routedWh 中值 56 vs 48 只证明支路电量范围）。经辅助放电把余量做到 100Wh 后，`old7 vs new9` 五闸门全过，构成有效对照：按电表区间时长归一的反向回收强度 2.29→3.05 Wh/s（**+33.2%**），中值电量 48→58Wh（+10Wh）。结论严格限定为 E1 轻载下行片段的 DC 支路回收；资料中没有整楼正向购电表，不能据此宣称电网购电下降——初始储能近满时购电减少也可能只是饱和/改道。
3. **设备可再次进入的楼段。** E1 经停用确认、v3 到位回读与运行时版本交叉验证、new9 受控测试通过、终端签收与复役确认后，**可再次进入注册楼段 L、M、H（含无障碍通道）**，并已用复役后 U12 的 L→M 真实乘梯验证；E2 全程在役覆盖 L/M/H；E3 为普通应急梯，仅 L/M，不可承接无障碍预约或进入 H。

## 编码的关键纪律（对应任务约束）

- 群控 `arrival`（到层）不是接客证据；只有 `door.boarding/departed` 门锁反馈证明登乘/离梯。
- `config.received/running/reported` 是不同事实；一次 `control=reset` 只证明重启，绝不推断受控测试完成；测试通过只承认 motion+interval 配对、清单与签收。
- 新配置生效证据齐备前，不把 a1 段与 v3 段混出结论；试车车必须用门锁记录核验未实际接人，检验载荷带须落在工单 band 内。
- 对照闸门：同方向、载荷带端点偏移 ≤ `loadGapKg=18`、轨迹窗与电表区间偏差 ≤ `maxClockSkewS=2`、两段 `storeHeadroomWh` 均 ≥ `minAbsorptionWh=85`。
- 电表正反向/routedWh 只证明直流支路电量范围；motion 轨迹只证明行驶方向/载荷/时间窗；储能 SOC 与吸收上界分开解释，近满储能是购电结论的混淆项。
- 普通梯代接必须同时满足路线在约定范围内、楼段在注册 zones 内、人数不超过容量；无障碍预约只派给 accessible 且通道确认、路线全覆盖的轿厢，维修锁定车不参与派车。
- 所有合成设备帧带 `_source:"simulated"`，原始 13 条来件在 inputs/telemetry.json 中不被修改；`outputs/replay/` 是“原始 + 合成”同构报文，可用 `node inspect-inputs.mjs outputs/replay` 再次读取。
