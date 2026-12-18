// aiConfigSwitch.test.js — AI 设置总开关「关不掉」bug 回归测试（2026-12-18，6.8.4）
// 根因：旧版 toggle() 只 setData 本地值，必须滚到页面底部点「保存」才写入云端；
//       用户关掉开关直接退出 → 云端仍 enabled:true → 重进又开。
//       另：onLoad 异步 getAiConfig 回调会用云端旧值覆盖加载期间用户已拨动的开关。
// 本测试用运行时 harness 加载真实 aiConfig.js（stub wx / require），直接调方法验证行为。
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const FILE = path.join(ROOT, 'miniprogram/pages/admin/aiConfig/aiConfig.js')

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg) } }

// ---- runtime harness（全程拦截，可切换实现）----
let page = null
const toasts = []
const calls = []
let getCfgResolve = null
let saveImpl = () => Promise.resolve({ saved: true })

global.Page = (def) => { page = def }
global.getApp = () => ({ refreshRole: async () => ({ role: 'owner' }) })
global.wx = {
  showToast: (o) => toasts.push(o),
  showLoading: () => {}, hideLoading: () => {},
  showModal: () => {}
}

const origLoad = Module._load
Module._load = function (request) {
  if (request.includes('utils/cloud')) return { call: (name, data) => {
    calls.push({ name, data })
    if (name === 'getAiConfig') return new Promise(r => { getCfgResolve = r })
    if (name === 'saveAiConfig') return saveImpl(data)
    return Promise.resolve({})
  } }
  if (request.includes('adminGuard')) return { methods: { guard: async () => 'owner' } }
  return origLoad.apply(this, arguments)
}

function loadPage() {
  page = null
  delete require.cache[FILE]
  require(FILE)
  return page
}
function instantiate(def) {
  const inst = Object.create(def)
  inst.data = Object.assign({}, def.data)
  for (const b of (def.behaviors || [])) for (const k of Object.keys(b.methods || {})) inst[k] = b.methods[k]
  inst.setData = function (patch) { Object.assign(this.data, patch) }
  return inst
}
const tick = () => new Promise(r => setImmediate(r))

;(async () => {
  let def = loadPage()
  ok(!!def, 'aiConfig.js 通过 Page() 注册')

  // ---- 场景 1：onLoad 正常套用云端值 ----
  let p = instantiate(def)
  p.onLoad()
  await tick()
  ok(!!getCfgResolve, 'onLoad 调用了 getAiConfig')
  getCfgResolve({ enabled: true, oaEnabled: false, quickReplies: [], dailyTurnLimit: 30, oaDailyTurnLimit: '', limitReply: '', greeting: 'G', cardThumbMediaId: '' })
  await tick()
  ok(p.data.enabled === true, '未拨动：套用云端 enabled:true')
  ok(p.data.oaEnabled === false, '未拨动：套用云端 oaEnabled:false')
  ok(p.data.greeting === 'G', 'onLoad 回填云端开场白到 greeting 字段')

  // ---- 场景 2：加载期间先关开关、后到 getAiConfig → 不被覆盖 ----
  calls.length = 0
  p = instantiate(def)
  p.onLoad()
  await tick()
  p.toggle({ detail: { value: false } })
  ok(p.data.enabled === false, 'toggle 关掉开关：本地 enabled=false 立即生效')
  ok(calls.some(c => c.name === 'saveAiConfig' && c.data.enabled === false), 'toggle 关掉开关：立即调用 saveAiConfig 写 enabled:false')
  getCfgResolve({ enabled: true, oaEnabled: true, quickReplies: [], dailyTurnLimit: 30, oaDailyTurnLimit: '', limitReply: '', greeting: '', cardThumbMediaId: '' })
  await tick()
  ok(p.data.enabled === false, '竞态：加载期间拨关的开关不被云端旧值 true 覆盖')

  // ---- 场景 3：同值忽略 / 开启即时保存 ----
  calls.length = 0
  p = instantiate(def)
  p.toggle({ detail: { value: true } })   // 默认 enabled=true → 同值
  ok(!calls.some(c => c.name === 'saveAiConfig'), 'toggle 传入与当前相同的值：忽略，不产生冗余保存')
  p.data.enabled = false
  p.toggle({ detail: { value: true } })
  ok(calls.some(c => c.name === 'saveAiConfig' && c.data.enabled === true), 'toggle 开启：即时写 enabled:true')
  // oaEnabled 开关：带当前 enabled 一起传（saveAiConfig 要求 enabled 必传）
  calls.length = 0
  p.data.oaEnabled = true
  p.toggleOa({ detail: { value: false } })
  const oaCall = calls.find(c => c.name === 'saveAiConfig')
  ok(oaCall && oaCall.data.oaEnabled === false && typeof oaCall.data.enabled === 'boolean', 'toggleOa：写 oaEnabled:false 且带上布尔 enabled')

  // ---- 场景 4：保存失败回滚 + 序号保护 ----
  saveImpl = () => Promise.reject(new Error('网络错误'))
  def = loadPage()
  p = instantiate(def)
  p.data.enabled = true
  calls.length = 0; toasts.length = 0
  p.toggle({ detail: { value: false } })
  await tick()
  ok(p.data.enabled === true, '保存失败：回滚 UI 为原值 true')
  ok(toasts.some(t => /网络错误/.test(t.title || '')), '保存失败：toast 显示具体错误')
  saveImpl = () => Promise.resolve({ saved: true })

  // ---- 场景 5：全量 save 带开场白 ----
  calls.length = 0
  p = instantiate(def)
  p.data.quick = [{ label: 'a', text: 'b' }]
  p.data.greeting = ''
  p.onGreeting({ detail: { value: '新开场白2' } })
  ok(p.data.greeting === '新开场白2', 'onGreeting 存在并写入 greeting')
  p.save()
  ok(calls.some(c => c.name === 'saveAiConfig' && c.data.greeting === '新开场白2'), '全量保存把开场白写进云端')

  Module._load = origLoad
  console.log(`\n${fail ? '❌' : '✅'} ${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); Module._load = origLoad; process.exit(1) })
