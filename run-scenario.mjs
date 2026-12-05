#!/usr/bin/env node
// 一键端到端演练：等价于 `node cli.mjs run`，供评审/CI 直接执行。
import { main } from './cli.mjs';

main(['run', ...process.argv.slice(2)]).then(code => {
  process.exitCode = code ?? 0;
}).catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
