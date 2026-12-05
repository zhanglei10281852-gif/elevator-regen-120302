# 电梯更新检验与无障碍调度 — 本地联调报告

- 报告模式：local-integration-rehearsal；场景时钟终点：t=348s
- 项目资料：/workspace/inputs（site 段：cars、slots、dc、bookings、comparison；导入来件 13 条；新请求 3 单接送 / 1 个更新）
- 总结论：**一次更新可以在仍履行无障碍转运预约的情况下进行**（策略：reliable-first）

## 1. 值班室结论：已经接走的预约

门锁反馈（boarding/departed）才证明乘客登乘与离梯；群控 arrival 只证明到层。

| 预约 | 路线 | 类型 | 人数 | 承运轿厢 | 状态 | 登乘证明 | 离梯证明 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| U8 | L→H | 无障碍 | 3 | E2 | delivered | 登乘门锁 E2@L t=92（来件） | 离梯门锁 E2@H t=136（来件） |
| U9 | L→M | 普通 | 2 | E3 | delivered | 登乘门锁 E3@L t=173（来件） | 离梯门锁 E3@M t=203（仿真续跑） |
| U10 | L→H | 无障碍 | 2 | E2 | delivered | 登乘门锁 E2@L t=232（仿真补报） | 离梯门锁 E2@H t=276（仿真续跑） |
| U11 | L→M | 普通 | 3 | E3 | delivered | 登乘门锁 E3@L t=221（仿真补报） | 离梯门锁 E3@M t=251（仿真续跑） |
| U12 | L→M | 无障碍 | 1 | E1 | delivered | 登乘门锁 E1@L t=318（仿真补报） | 离梯门锁 E1@M t=348（仿真续跑） |

**已凭门锁证明接走的预约：U8、U9、U10、U11、U12。**
- 所有已接走预约均有离梯回报或仿真续跑离梯回报，值班室可释放对应轿厢占用。

### 排班时刻（虚拟场景秒）

| 时刻 | 对象 | 动作 | 依据 |
| --- | --- | --- | --- |
| 200 | 项目 | 导入项目并确定演练策略 reliable-first | 原始来件 13 条原样保留；导入新接送 3 单、更新请求 1 个；新班次从 t=200 开始 |
| 200 | U10/E2 | 派车 U10 → E2 | 临近的无障碍转运（需确定有通道的轿厢）；轿厢在役；覆盖起点 L；覆盖目的 H；无障碍通道已确认；约定路线 L→M→H 与实际路线一致；在场 2 人 ≤ 容量 8 人；空驶到 L t=230，计划登乘 t=232（预约窗 206–246） |
| 200 | decision | 决策：更新与无障碍转运可并行 | 关键无障碍单 U10 由全程可靠的 E2 承担；普通 L-M 单 U11 按约定路线与人数由 E3 应急；E1 停用更新，恢复后承接 U12。 |
| 203 | U9/E3 | U9 离梯门锁回报（续跑） | 登乘 t=173（来件）→ 到层 t=192 → 离梯 t=203（仿真） |
| 203 | U11/E3 | 派车 U11 → E3 | 普通梯应急分担约定 L-M 楼段；轿厢在役；覆盖起点 L；覆盖目的 M；约定路线 L→M 与实际路线一致；在场 3 人 ≤ 容量 4 人；空驶到 L t=219，计划登乘 t=221（预约窗 208–258） |
| 204 | E1 | E1 停用确认，退出派车 | 控制帧 control{state:disabled} 为停用事实 |
| 221 | E1 | E1 发生一次复位（不计为测试） | 仅记录；继续等待配置回读与受控测试证据 |
| 221 | U11/E3 | 门锁 boarding@L | 登乘是“已接走”的证明；群控此前只报到层 |
| 228 | E1 | 新配置 v3 回读到位 | config reported + 复位后回读；received/running/reported 分别成事实 |
| 232 | U10/E2 | 门锁 boarding@L | 登乘是“已接走”的证明；群控此前只报到层 |
| 240 | U11/E3 | 到层报告 arrival@M | 群控只报到层，仅作轨迹节点 |
| 251 | U11/E3 | 门锁 departed@M，转运完成 | 占用轿厢 30s |
| 265 | U10/E2 | 到层报告 arrival@H | 群控只报到层，仅作轨迹节点 |
| 272 | DC/储能 | 辅助放电 72s，吸收余量升至目标 | 放出 50Wh（2500W 公区辅助负荷，不占电梯行驶）；可接收上界规划 50→100Wh |
| 276 | U10/E2 | 门锁 departed@H，转运完成 | 占用轿厢 44s |
| 280 | 检验终端 | 检验前清单通过 | 停用已实际到位:过；新配置事前回读:过；复位未被当作测试:过；试车车未实际接人:过；吸收余量达标:过；测试载荷带在工单范围内:过；测试时长不超过 testS:过 |
| 286 | 测试 new9 | 受控测试片段开始 M→L | 载荷带 [8,18]kg 落在工单 [0,45] 内；E1 停用后无乘客门锁记录 |
| 306 | 测试 new9/DC | 测试片段与电表区间完成 | routedWh [54,62]，可接收上界 100Wh（≥85 对照条件、≥90 预留） |
| 312 | 检验终端 | 受控测试签收 | new9 对照全部闸门通过，测试证据链完整 |
| 315 | E1 | E1 重新启用（control/service=enabled） | 回件确认 t=316；再进入楼段 L、M、H |
| 316 | U12/E1 | 派车 U12 → E1 | E1 恢复双梯后承接的后半班无障碍单；轿厢在役；覆盖起点 L；覆盖目的 M；无障碍通道已确认；约定路线 L→M 与实际路线一致；在场 1 人 ≤ 容量 8 人；空驶到 L t=316，计划登乘 t=318（预约窗 310–352） |
| 318 | U12/E1 | U12 门锁 boarding@L（E1 复役首单） | 计划时刻 t=318，预约窗 310–352 内 |
| 348 | U12/E1 | U12 离梯，E1 重新进入 L→M 楼段得到实地验证 | 登乘 t=318 → 离梯 t=348 |

## 2. 回收效果：有效的节能对照

### 2.1 既有片段对照 old7-vs-new8（a1 → v3）

结论：**不能作为有效对照**。不能据此判定 v3 相对 a1 的控制改善：吸收余量闸门未过（new8 可接收上界 66Wh < 85Wh），新段回收可能被储能接收能力截断；且本批来件没有整楼正向购电表。routedWh 中值 56 对 48 的差异只证明该直流支路对应区间的电量范围，不构成控制有效性结论。

| 闸门 | 结果 | 说明 |
| --- | --- | --- |
| 同向行驶 | ✅ | 旧片段 old7 direction=down；新片段 new8 direction=down |
| 载荷可比 | ✅ | 旧载荷带 [0,18]kg，新载荷带 [8,18]kg；端点最大偏移 8kg（阈值 18kg），带中值差 4kg |
| 时标符合 | ✅ | 轨迹窗与电表区间最大端点偏差 1s（阈值 2s）；旧段偏差 0s，新段偏差 1s |
| 吸收余量达标 | ❌ | 对照条件 minAbsorptionWh=85；旧段可接收上界 118Wh，新段可接收上界 66Wh；未达标：新段 new8 66Wh（回收电量可能被储能接收能力截断） |
| 新配置已实际生效 | ✅ | 导入证据中 U1/v3：received t=86、running t=108、reported t=190；new8 轨迹窗 [137,157]，其 motion 自报 version=v3；running 早于片段开始=true，运行时版本一致=true；注意 reported(t=190) 晚于片段结束(t=157)，故该对只作证据裁决，正式验收以新工单 U2 的事前回读+new9 为准 |

- 电表范围：旧段 routedWh [44, 52]Wh（中值 48，2.29 Wh/s）；新段 [51, 61]Wh（中值 56，2.95 Wh/s）。
- 轨迹只证明方向/载荷/时间窗内的行驶；routedWh 只证明直流支路反向电量；本批来件没有整楼正向购电表，不能据此宣称整楼购电下降。

### 2.2 修复吸收余量后的有效对照 old7-vs-new9（a1 → v3）

结论：**有效对照成立**。在同向 down、载荷带可比（端点偏移 8kg≤18）、轨迹/电表时标偏差≤2s、两段吸收余量均≥85Wh、v3 事前回读并由运行时版本交叉确认的条件下，new9 的反向回收强度按电表时长归一后较 old7 提升 33.2%（+0.76 Wh/s；中值电量 +10Wh）。该结论仅限 E1 在本楼轻载下行片段的 DC 支路回收表现，不外推整楼电网购电或其他楼段/工况。

| 闸门 | 结果 | 说明 |
| --- | --- | --- |
| 同向行驶 | ✅ | 旧片段 old7 direction=down；新片段 new9 direction=down |
| 载荷可比 | ✅ | 旧载荷带 [0,18]kg，新载荷带 [8,18]kg；端点最大偏移 8kg（阈值 18kg），带中值差 4kg |
| 时标符合 | ✅ | 轨迹窗与电表区间最大端点偏差 1s（阈值 2s）；旧段偏差 0s，新段偏差 1s |
| 吸收余量达标 | ✅ | 对照条件 minAbsorptionWh=85；旧段可接收上界 118Wh，新段可接收上界 100Wh；两段均达标 |
| 新配置已实际生效 | ✅ | 工单 U2 的 v3 回读上报 t=228 早于测试片段 t=286；new9 motion 运行时自报 version=v3，与目标版本一致 |

- 旧段 old7：电表区间 21s，routedWh [44, 52]，中值 48Wh，归一 2.29 Wh/s，可接收上界 118Wh。
- 新段 new9：电表区间 19s，routedWh [54, 62]，中值 58Wh，归一 3.05 Wh/s，可接收上界 100Wh。
- 中值电量差 +10Wh（+20.8%）；按区间时长归一的回收强度差 +0.76 Wh/s（+33.2%）。

### 2.3 解释护栏

- 方向解释：old7/new8/new9 均为 down 下行；再生回收只在下行且载荷差可比时才有意义，上行耗电不参与该对照。
- 载荷解释：old7 载荷带 [0,18]kg、new8/new9 为 [8,18]kg，端点最大偏移 8kg ≤ loadGapKg=18；带内仍含轻载/检验配重差异，结论只覆盖该轻载工况。
- 时间解释：轨迹窗与电表区间偏差最大 1s ≤ maxClockSkewS=2s；回收强度按电表区间时长归一（Wh/s）后比较，避免 19s 与 21s 片段直接比总电量。
- 电表正反向范围：routedWh 是 DC 支路反向回收电量带；本资料没有整楼正向/购电表序列，不能从 routedWh 或储能读数推断“电网购电下降”。
- 轨迹范围：motion 只证明轿厢在对应时间窗沿该方向、该载荷带运动；它不能证明电量多少，也不能单独证明控制策略变好。
- 近满储能混淆：新班次开局储能 remainingWh=[548,556]（上限 600Wh）、可接收余量仅 50Wh；若不先经 auxDischargeW=2500W 辅助放电腾空间，回收被截断时减少的电网购电可能来自储能饱和而非 v3 控制。本次先放电并记录前后 SOC，再做 new9 对照。
- 既有 old7-vs-new8 因新段吸收上界 66Wh < 85Wh 被判无效；其 routedWh 中值虽高于 old7，不能归因于控制改善。
- 有效对照 old7-vs-new9 仅在上述同向/载荷/时标/余量/配置生效条件下成立，结论范围限定为 E1、v3、down、轻载带、M→L 类片段的 DC 支路回收强度。
- 维修纪律：停用与新配置到位均以设备回件+终端清单确认；一次复位不构成受控测试；测试车 E1 在测试窗口无乘客门锁记录，未用实际接人车冒充空载。

## 3. 维修确认与设备可再次进入的楼段

工单 U2：E1  a1 → v3，当前状态 **reenabled**。

| 确认环节 | 结果 | 证据 |
| --- | --- | --- |
| 停用已实际到位 | ✅ | control/service=disabled 回件 t=204（receivedAt=205），E1 已退出群控派车 |
| 新配置事前回读 | ✅ | config reported version=v3 at=228，早于清单 t=280 |
| 复位未被当作测试 | ✅ | 记录复位 1 次（t=221）；清单只承认 motion+interval 受控测试证据 |
| 试车车未实际接人 | ✅ | 停用后至清单时刻，E1 无任何 door boarding/departed 来件；测试载荷带为检验载荷，未用接人车冒充空载 |
| 吸收余量达标 | ✅ | 规划可接收上界 50→100Wh；reserveWh=90，minAbsorptionWh=85 |
| 测试载荷带在工单范围内 | ✅ | 测试带 [8,18]kg ⊂ 工单带 [0,45]kg |
| 测试时长不超过 testS | ✅ | 轨迹窗 20s ≤ testS=32s |
| 受控测试证据完整 | ✅ | new9 motion(286-306,v3,down,[8,18]) 与 DC interval(287-306) 配对；对照闸门 5/5 通过 |
| 既有片段未混段下结论 | ✅ | old7 vs new8 裁决 valid=false（失败闸门：absorptionMargin）；未用未达标片段宣称控制改善 |
| 检验终端签收 | ✅ | t=312 签收；签收依据为清单全过 + new9 有效对照，而非复位 |
| 重新启用确认 | ✅ | control/service=enabled at=315（网关回执 316）；随后 U12 真实乘梯验证 |

- 观察到的设备复位（不得据此推断受控测试完成）：
  - t=221：设备复位只证明一次重启；禁止从复位推断受控测试已完成或新配置已到位。

### 再进入楼段

| 轿厢 | 无障碍 | 可再次进入楼段 | 状态 | 依据 |
| --- | --- | --- | --- | --- |
| E1 | 是 | L、M、H | released | 停用 control=disabled 已确认；目标版本 v3 经 received/running/reported 与 new9 运行时版本交叉确认实际到位；new9 有效对照成立（5 道闸门全过）；检验终端签收并收到 control=enabled；注册楼段 L、M、H 与无障碍通道资料一致；复役后 U12(L→M) 门锁证据验证 |
| E2 | 是 | L、M、H | in-service-throughout | 更新全程在役；历史 U8(L→H,3人) 与新单 U10(L→H,2人) 均有 boarding+departed 门锁证据；无障碍通道确定，覆盖 L/M/H |
| E3 | 否 | L、M | emergency-helper | 普通梯、无无障碍通道；仅注册 L/M 楼段；按约定路线承接 U9、U11（均为非无障碍 L-M，人数 2/3 ≤ 容量 4）；不得承接 U8/U10/U12 类无障碍预约，也不能进入 H |

## 4. 备选策略评估

- **方案A：检验先短占吸收能力，随后快些恢复双梯**（可行）：最低达到对照余量 85Wh 需放电 35Wh ≈ 50s（2500W 辅助负荷），约 t=250 就绪；配合 t=228 前完成回读，可把 20s 测试提前到约 258s 起、t≈280 复役，E1 可在 U12 窗 [310,352] 前恢复并备份 E2。代价是检验更早占用支路吸收能力。
- **方案B（本次执行）：可靠梯继续接人，验证推到后半班并快速恢复**（可行）：E2 立即接临近无障碍单 U10（计划登乘 t=232 ∈ 窗 [206,246]，离梯 t=276）；E3 按约定 L-M 与 3 人容量接 U11（登乘 t=221 ∈ [208,258]，离梯 t=251）；辅助放电 72s 把余量提到 100Wh，new9 于 286–306 完成，t=315 复役，E1 接 U12（登乘 t=318 ∈ [310,352]，离梯 t=348）。所有预约窗满足且关键无障碍单始终由通道确定的 E2 承担。

## 5. 检验终端审计流水

| t | 环节 | 动作 | 详情 |
| --- | --- | --- | --- |
| 200 | project.import | 项目导入完成 | {"siteSections":["cars","slots","dc","bookings","comparison"],"importedFrames":13,"requestsFile":"/workspace/inputs/requests.json","requestsSource":"file"} |
| 200 | dispatch | 真实派车 U10 → E2 | {"people":2,"accessible":true,"route":"L->H","boardingAt":232,"pickWindow":[206,246],"eligibility":{"eligible":true,"carId":"E2","reasons":[],"checks":["轿厢在役","覆盖起点 L","覆盖目的 H","无障碍通道已确认","约定路线 L→M→H 与实际路线一致","在场 2 人 ≤ 容量 8 人"]}} |
| 200 | decision | 确认一次更新可在履行无障碍预约下进行 | {"criticalAccessible":"U10@E2","ordinaryHelper":"U11@E3(L-M,3人≤4)","postRestore":"U12@E1"} |
| 200 | energy.prep | 先经公区辅助负荷放电为检验腾吸收空间 | {"auxDischargeW":2500,"needWh":50,"seconds":72,"headroomBefore":50,"headroomTarget":100,"storeBefore":[548,556],"storeAfter":[498,506]} |
| 201 | maintenance.disable | 下发 E1 停用并退出群控派车 | {"job":"U2"} |
| 203 | booking.close | 凭仿真门锁续跑补全 U9 离梯回报 | {"car":"E3","origin":"L","target":"M","boardingAt":173,"arrivalAt":192,"departedAt":203} |
| 203 | dispatch | 真实派车 U11 → E3 | {"people":3,"accessible":false,"route":"L->M","boardingAt":221,"pickWindow":[208,258],"eligibility":{"eligible":true,"carId":"E3","reasons":[],"checks":["轿厢在役","覆盖起点 L","覆盖目的 M","约定路线 L→M 与实际路线一致","在场 3 人 ≤ 容量 4 人"]}} |
| 204 | maintenance.disabled | 确认 E1 已实际停用（control/service=disabled） | {"car":"E1"} |
| 209 | config.received | E1 收到目标配置包（received 只是收件事实） | {"version":"v3"} |
| 215 | config.running | E1 进入配置生效流程（running 不代表到位） | {} |
| 221 | device.reset | 观察到 E1 复位；检验终端拒绝把复位当作测试完成证据 | {"rule":"reset != controlled-test-complete"} |
| 221 | door.boarding | U11 乘客登乘，门锁反馈证明已接走 | {"car":"E3","floor":"L","at":221,"people":3} |
| 228 | config.reported | E1 重启后回读上报 v3（配置实际到位证据） | {"version":"v3","note":"仍需由受控测试的 motion.version 运行时交叉验证"} |
| 232 | door.boarding | U10 乘客登乘，门锁反馈证明已接走 | {"car":"E2","floor":"L","at":232,"people":2} |
| 240 | arrival | U11 群控到层报告 @M（不等于离梯） | {"car":"E3","floor":"M"} |
| 251 | door.departed | U11 门锁 departed@M，乘客离梯，转运完成 | {"car":"E3","floor":"M","at":251,"occupiedS":30} |
| 265 | arrival | U10 群控到层报告 @H（不等于离梯） | {"car":"E2","floor":"H"} |
| 272 | energy.ready | 吸收余量满足对照与工单预留 | {"targetHeadroomWh":100,"minAbsorptionWh":85,"reserveWh":90} |
| 276 | door.departed | U10 门锁 departed@H，乘客离梯，转运完成 | {"car":"E2","floor":"H","at":276,"occupiedS":44} |
| 280 | inspection.checklist | 检验前清单逐项核对 | {"allPass":true,"gates":[{"id":"disableConfirmed","pass":true},{"id":"configReadback","pass":true},{"id":"resetNotAcceptedAsTest","pass":true},{"id":"testCarNoPassengerProof","pass":true},{"id":"absorptionReady","pass":true},{"id":"loadBandWithinSlot","pass":true},{"id":"testDurationWithinSlot","pass":true}]} |
| 286 | test.start | 受控测试 new9 开始（E1 down M→L） | {"slotJob":"U2","testS":32,"slotLoadBandKg":[0,45],"testLoadBandKg":[8,18]} |
| 306 | test.motion | motion new9 上报运行版本 v3（轨迹范围证据） | {"run":"new9","direction":"down","bandKg":[8,18],"window":[286,306]} |
| 306 | test.meter | DC interval new9 电表区间与吸收上界到件 | {"window":[287,306],"routedWh":[54,62],"storeHeadroomWh":100} |
| 312 | inspection.signoff | 检验终端签收受控测试 | {"seededPairValid":false,"livePairValid":true,"liveFailedGates":[]} |
| 315 | maintenance.reenable | E1 重新启用，恢复双梯服务 | {"ackAt":316,"certifiedZones":["L","M","H"]} |
| 316 | dispatch | 真实派车 U12 → E1 | {"people":1,"accessible":true,"route":"L->M","boardingAt":318,"pickWindow":[310,352],"eligibility":{"eligible":true,"carId":"E1","reasons":[],"checks":["轿厢在役","覆盖起点 L","覆盖目的 M","无障碍通道已确认","约定路线 L→M 与实际路线一致","在场 1 人 ≤ 容量 8 人"]}} |
| 318 | door.boarding | 恢复后的 E1 承接 U12 并完成登乘门锁证明 | {"car":"E1","floor":"L","at":318} |
| 337 | arrival | U12 到层报告 @M | {"car":"E1"} |
| 348 | door.departed | U12 门锁 departed@M，E1 复役后真实转运完成 | {"car":"E1","floor":"M","occupiedS":30} |

---
本报告由本地 Node.js 联调服务基于 inputs/ 资料与 inputs/requests.json 仿真生成；原始来件原样保留于 inputs/telemetry.json，合成帧带 _source=simulated 标记。
