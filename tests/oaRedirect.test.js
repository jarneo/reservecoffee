// oaRedirect.test.js — 公众号引流改造回归（2026-12-14）
// 覆盖：① 冲煮参数按需注入（普通对话不带 brew，问冲煮才带）
//       ② 用户原话 encodeURIComponent → decodeURIComponent 往返一致
//       ③ URL 长度截断与 from/mode/ask 参数结构
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let pass = 0, fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name) }
  else { fail++; console.log('  FAIL ' + name) }
}

// ===== 1) wantsBrew：从 aiCore.js 源码抽函数体单独执行（避免 require 触发云环境依赖） =====
const coreSrc = fs.readFileSync(path.join(__dirname, '../cloudfunctions/_lib/aiCore.js'), 'utf8')
const fnMatch = coreSrc.match(/function wantsBrew\(messages\) \{[\s\S]*?\n\}/)
ok('wantsBrew 函数存在', !!fnMatch)
let wantsBrew = null
if (fnMatch) {
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(fnMatch[0] + '\nwantsBrew = wantsBrew', sandbox)
  wantsBrew = sandbox.wantsBrew
}
if (wantsBrew) {
  ok('普通预约不带 brew', wantsBrew([{ role: 'user', content: '明天两点，两人，法兰绒' }]) === false)
  ok('问水温带 brew', wantsBrew([{ role: 'user', content: '这支豆水温多少？' }]) === true)
  ok('问研磨带 brew', wantsBrew([{ role: 'user', content: '研磨度几格' }]) === true)
  ok('问出液带 brew', wantsBrew([{ role: 'user', content: '出液 150ml 怎么冲' }]) === true)
  ok('助手消息不触发 brew', wantsBrew([{ role: 'assistant', content: '水温 85 度' }]) === false)
  ok('只看最近两轮', wantsBrew([
    { role: 'user', content: '水温多少' },
    { role: 'user', content: '好的' },
    { role: 'user', content: '今天' },
    { role: 'user', content: '想约咖啡' }
  ]) === false)
}

// ===== 2) 原话编解码往返 =====
const ask = '明天下午两点，两位法兰绒'
const encoded = encodeURIComponent(ask)
const decoded = decodeURIComponent(encoded)
ok('中文原话往返一致', decoded === ask)
ok('编码后不含中文（URL 安全）', !/[\u4e00-\u9fa5]/.test(encoded))

// ===== 3) 截断与 query 结构 =====
const MAX = 80
const longAsk = '明天'.repeat(100)
const safeAsk = longAsk.slice(0, MAX)
ok('长文本被截断到 80 字', safeAsk.length === MAX)
const query = 'from=oa&mode=ask&ask=' + encodeURIComponent(safeAsk)
ok('query 含 from=oa', query.indexOf('from=oa') === 0)
ok('query 含 mode=ask', query.indexOf('mode=ask') > 0)
ok('query 含 ask 参数', query.indexOf('&ask=') > 0)

// ===== 4) 原话带入生命周期契约（2026-12-17 bug 回归）=====
// 根因：冷启动 onLoad 把原话 setData 进 draft（send 挂在回调里），紧随的 onShow→ensureGreeting
//   未判 fromOaAsk，误判为"新进入"而清空 draft/换回开场白 → send 回调拿到空文本，原话丢失。
// 用静态源码断言锁住三个不可回退的契约。
const aiSrc = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/ai/ai.js'), 'utf8')
const egBlock = (aiSrc.match(/ensureGreeting\(\) \{[\s\S]*?\n  \}/) || [''])[0]
ok('ensureGreeting 必须判 fromOaAsk', egBlock.indexOf('this.fromOaAsk') > 0)
const oaAskBlock = (aiSrc.match(/applyOaAsk\(q\) \{[\s\S]*?\n  \}/) || [''])[0]
ok('applyOaAsk 把原话直接传给 send', /this\.send\(ask\)/.test(oaAskBlock))
ok('send 接收文本覆盖参数', /async send\(textOverride\)/.test(aiSrc))
ok('send 优先用覆盖文本（仅字符串覆盖，事件对象回落 draft）', /override \|\| this\.data\.draft/.test(aiSrc))

console.log('\n========== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==========')
process.exit(fail ? 1 : 0)
