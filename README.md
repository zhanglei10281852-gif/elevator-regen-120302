# 电梯更新检验与无障碍调度

模拟乘梯、门控和支路电量，只用于本地物业演练。

## 现场资料

- inputs/site.json 是设备能力、场地图和现场登记资料，字段按所在设备的单位读。
- inputs/telemetry.json 是设备观测来件。receivedAt 是网关收件时间，device 标识发送端，type 标识消息，payload 内的 at、readingAt、observedAt、sampleAt 或区间起止是设备观测时间。时间从场景起点按秒计算，各资料使用同一时间轴。原样保留补报与重送。

轿厢配置的 received、running 与 reported 是不同事实。乘客登乘与离梯独立于到层。能量 Wh，storeHeadroomWh 是测试区间可接收上界观测。有效对照需同向、载荷可比、时标符合、且吸收余量达到本楼对照条件。auxDischargeW 指可在不占电梯行驶的公区辅助负荷，为检验前腾储能空间提供一个可能路径。

## 本地检查

使用 Node.js 22。读取工具会显示资料段、设备和来件数，可传入另一份包含两种 JSON 的目录。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

现有测试检查载荷读取、备用目录及坏记录提示。设备动作由本地合成数据和仿真定义。
