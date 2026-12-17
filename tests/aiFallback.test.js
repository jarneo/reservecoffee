// aiFallback.test.js — AI 用户身份实例失败时回落管理员实例的回归（2026-12-17）
//
// 背景：12/14 模型迁移 cloudbase/hy4-flash 后，createNewInstance 成功不代表 generateText
//       一定有有效 access token。线上多次报「传入的 user 中没有 access token」。
// 修复：callAI 把用户实例的 generateText 也纳入 try/catch，身份类错误回落管理员实例；
//       非身份错误照旧抛出，避免掩盖真实模型故障。
//
// 运行：node tests/aiFallback.test.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')

let pass = 0, fail = 0
const ok = (c, m) => { c ? (pass++, console.log('  PASS ' + m)) : (fail++, console.log('  FAIL ' + m)) }

const ROOT = path.join(__dirname, '..')
const coreSrc = fs.readFileSync(path.join(ROOT, 'cloudfunctions/_lib/aiCore.js'), 'utf8')

console.log('\n──── A. 静态契约 ────')
ok(/const generate = \(client\) =>/.test(coreSrc), 'callAI 抽出 generate(client) 便于用户/管理员两条路径复用')
ok(/用户实例 generateText 身份失败，回落管理员实例/.test(coreSrc), '身份失败时打印回落日志')
ok(/if \(!isIdentityError\(e\)\) throw e/.test(coreSrc), '非身份错误不回落、照旧抛出')
ok(/module\.exports = \{[\s\S]*\bcallAI\b/.test(coreSrc), 'callAI 已导出供回归直接调用')

console.log('\n──── B. 运行时（mock wx-server-sdk）────')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aifallback-'))
const stubDir = path.join(tmp, 'node_modules', 'wx-server-sdk')
fs.mkdirSync(stubDir, { recursive: true })
fs.writeFileSync(path.join(tmp, 'lib.js'), `
module.exports = { db: {}, _: {}, COL: {}, bjTs: () => 0,
  loadAiLimits: async () => ({}), checkAiQuota: async () => ({ allowed: true }), incrAiQuota: async () => {} }
`)
fs.writeFileSync(path.join(tmp, 'kb.js'), 'module.exports = {}')
fs.writeFileSync(path.join(stubDir, 'package.json'), JSON.stringify({ name: 'wx-server-sdk', main: 'index.js' }))
fs.writeFileSync(path.join(stubDir, 'index.js'), `
const state = (global.__AI_SDK_STATE__ = { userCalls: 0, adminCalls: 0, mode: 'token-fail' })
function client(kind) {
  return { createModel() { return { generateText: async () => {
    if (kind === 'user') {
      state.userCalls++
      if (state.mode === 'token-fail') throw new Error('传入的 user 中没有 access token')
      if (state.mode === 'invalid-param') throw new Error('INVALID_PARAM: bad user')
      if (state.mode === 'model-error') throw new Error('model overloaded')
      return { text: 'USER_OK' }
    }
    state.adminCalls++
    if (state.mode === 'admin-error') throw new Error('admin quota exceeded')
    return { text: 'ADMIN_OK' }
  } } } }
}
module.exports = {
  DYNAMIC_CURRENT_ENV: 'mock-env',
  init() {},
  ai: () => client('admin'),
  createNewInstance: () => ({ ai: () => client('user') }),
  database: () => ({ command: {} })
}
`)
fs.writeFileSync(path.join(tmp, 'aiCore.js'), coreSrc)

const savedWarn = console.warn
console.warn = () => {}
// aiCore 在 callAI 内部才 require wx-server-sdk，先显式加载桩以初始化状态对象
require(path.join(stubDir, 'index.js'))
const core = require(path.join(tmp, 'aiCore.js'))
const state = global.__AI_SDK_STATE__

async function run() {
  const messages = [{ role: 'user', content: '测试' }]
  const userCtx = { event: { from: 'oa' }, context: {} }

  state.mode = 'token-fail'; state.userCalls = 0; state.adminCalls = 0
  let r = await core.callAI(messages, userCtx)
  ok(r.text === 'ADMIN_OK', 'access token 错误回落管理员实例成功')
  ok(state.userCalls === 1 && state.adminCalls === 1, '用户实例调用 1 次 + 管理员实例补调 1 次')

  state.mode = 'invalid-param'; state.userCalls = 0; state.adminCalls = 0
  r = await core.callAI(messages, userCtx)
  ok(r.text === 'ADMIN_OK', 'INVALID_PARAM 同样回落管理员实例')

  state.mode = 'model-error'; state.userCalls = 0; state.adminCalls = 0
  let threw = false
  try { await core.callAI(messages, userCtx) } catch (e) { threw = /model overloaded/.test(e.message) }
  ok(threw, '模型侧非身份错误不被吞掉')
  ok(state.userCalls === 1 && state.adminCalls === 0, '非身份错误不会触发管理员实例补调')

  state.mode = 'token-fail'; state.userCalls = 0; state.adminCalls = 0
  r = await core.callAI(messages, null)
  ok(r.text === 'ADMIN_OK' && state.userCalls === 0, '公众号入口（无 userCtx）仍走管理员实例')

  state.mode = 'admin-error'; state.userCalls = 0; state.adminCalls = 0
  threw = false
  try { await core.callAI(messages, null) } catch (e) { threw = /admin quota/.test(e.message) }
  ok(threw, '管理员实例自身错误照旧抛出')

  console.warn = savedWarn
  console.log('\n========== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==========')
  process.exit(fail ? 1 : 0)
}

run().catch(e => { console.warn = savedWarn; console.error(e); process.exit(1) })
