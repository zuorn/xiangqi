#!/usr/bin/env node
// 测试用假引擎：node mock-uci.mjs [ucci]
// 供 tests/session.rs 启动，模拟 UCI/UCCI 协议（协议探测、分析流、stop/quit）。
import readline from 'node:readline';

const mode = process.argv[2] === 'ucci' ? 'ucci' : 'uci';
const out = (s) => process.stdout.write(s + '\n');
let timer = null;

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (raw) => {
  const cmd = raw.trim();
  if (cmd === 'uci') {
    if (mode !== 'uci') return;
    out('id name MockEngine');
    out('id author mock');
    out('option name MultiPV type spin default 1 min 1 max 500');
    out('option name Skill Level type spin default 20 min 0 max 20');
    out('option name Threads type spin default 1 min 1 max 128');
    out('option name Hash type spin default 16 min 1 max 4096');
    out('uciok');
  } else if (cmd === 'ucci') {
    if (mode !== 'ucci') return;
    out('id name MockEngine');
    out('id author mock');
    out('option name MultiPV type spin default 1 min 1 max 500');
    out('option name Threads type spin default 1 min 1 max 128');
    out('ucciok');
  } else if (cmd === 'isready') {
    out('readyok');
  } else if (cmd.startsWith('go')) {
    if (timer) clearInterval(timer);
    let depth = 0;
    timer = setInterval(() => {
      depth += 1;
      if (mode === 'uci') {
        out(
          `info depth ${depth} seldepth ${depth + 3} multipv 1 score cp ${depth * 10} nodes ${depth * 1000} nps 45000 time ${depth * 30} pv h2e2 h9g7 h0g2`,
        );
        out(
          `info depth ${depth} seldepth ${depth + 3} multipv 2 score cp ${depth * 10 - 25} nodes ${depth * 2000} nps 45000 time ${depth * 30} pv b2b6 b9c7`,
        );
      } else {
        out(`info depth ${depth} score ${depth * 10} pv h2e2 h9g7`);
      }
    }, 30);
  } else if (cmd === 'stop') {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    out('bestmove h2e2 ponder h9g7');
  } else if (cmd === 'quit') {
    if (timer) clearInterval(timer);
    rl.close();
    process.exit(0);
  }
});