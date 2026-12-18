// utils/privacy.js — 全局隐私授权守卫（单例）
//
// 背景 / 为什么必须有这个文件：
//   微信自 2023-10-17 起强制启用隐私校验（与 app.json 是否配置 __usePrivacyCheck__ 无关）。
//   chooseAvatar / getPhoneNumber / chooseMedia / 录音 / input[type=nickname] 等隐私接口，
//   在用户未同意《用户隐私保护指引》前会被拦截。此时：
//     · button 类（chooseAvatar/getPhoneNumber）会触发 wx.onNeedPrivacyAuthorization，
//       组件进入 pending；必须有人调用 resolve() 才会继续，否则表现为「点击无任何反应」——
//       这正是 6.8.4 审核被拒的现象（审核号首次进入、未同意隐私）。
//     · input[type=nickname] 是特例：未同意时聚焦不会触发 onNeedPrivacyAuthorization，
//       而是直接降级为普通 text input，所以只能靠主动 ensure() 提前拿到同意状态。
//
// 设计要点：
//   1) wx.onNeedPrivacyAuthorization 是【全局】API，整个小程序只能注册一次。
//      此前 AI 页在 initVoice() 里注册，并把 resolve 存在 AI 页实例、弹窗只渲染在 AI 页；
//      于是用户在其它页（如评论页点头像）触发的隐私事件被这个全局监听接管，却没人点同意，
//      resolve 永不调用 → 永久挂起。现收敛到本单例，弹窗由全局组件在任何页面统一呈现。
//   2) 本模块只管状态与回调，不含 UI；UI 交给 components/privacyGate 订阅本模块渲染。
//   3) agree/disagree 都做去重与批量放行：等待队列里可能有多个 ensure() 调用，
//      同意后一次性 resolve，避免重复弹窗。

let inited = false
let show = false
let privacyName = '《用户隐私保护指引》'
let pendingResolve = null      // onNeedPrivacyAuthorization 交给我们的 resolve
let waiters = []               // 主动 ensure() 的 Promise resolve 队列
let listeners = []             // UI 订阅者（全局组件）

function notify() {
  listeners.slice().forEach(fn => {
    try { fn({ show, privacyName }) } catch (e) { /* UI 异常不影响授权流程 */ }
  })
}

// 订阅弹窗状态，返回取消订阅函数
function subscribe(fn) {
  listeners.push(fn)
  try { fn({ show, privacyName }) } catch (e) {}
  return function () {
    const i = listeners.indexOf(fn)
    if (i >= 0) listeners.splice(i, 1)
  }
}

// 在 app.onLaunch 调用一次，注册唯一的全局监听
function init() {
  if (inited) return
  inited = true

  if (wx.getPrivacySetting) {
    wx.getPrivacySetting({
      success: r => {
        if (r && r.privacyContractName) { privacyName = r.privacyContractName; notify() }
      },
      fail: () => {}
    })
  }

  if (wx.onNeedPrivacyAuthorization) {
    wx.onNeedPrivacyAuthorization(resolve => {
      pendingResolve = resolve
      show = true
      notify()
    })
  }
}

// 主动确保隐私协议已同意：已同意/低基础库直接 resolve(true)；否则弹全局窗等待用户点同意。
// 用于 input[type=nickname] 这类不会触发被动监听的隐私组件，以及语音等主动手势场景。
function ensure() {
  return new Promise(resolve => {
    if (!wx.getPrivacySetting) return resolve(true)   // 基础库 <2.32.3 无校验
    wx.getPrivacySetting({
      success: r => {
        if (!r || !r.needAuthorization) return resolve(true)
        waiters.push(resolve)
        show = true
        notify()
      },
      fail: () => resolve(true)                        // 查询失败不阻断主流程
    })
  })
}

// 用户点了弹窗里的 agreePrivacyAuthorization 按钮（buttonId 必须与组件按钮 id 一致）。
// 必须在该按钮的 bindagreeprivacyauthorization 事件回调里调用，微信才会检查 buttonId 是否被点过。
function agree(buttonId) {
  show = false
  notify()
  if (pendingResolve) {
    const r = pendingResolve
    pendingResolve = null
    try { r({ buttonId: buttonId || 'agree-btn', event: 'agree' }) } catch (e) {}
  }
  const ws = waiters.slice()
  waiters = []
  ws.forEach(w => { try { w(true) } catch (e) {} })
}

// 用户拒绝：放行被动组件返回失败，主动等待返回 false；主流程改走手动填写。
function disagree() {
  show = false
  notify()
  if (pendingResolve) {
    const r = pendingResolve
    pendingResolve = null
    try { r({ event: 'disagree' }) } catch (e) {}
  }
  const ws = waiters.slice()
  waiters = []
  ws.forEach(w => { try { w(false) } catch (e) {} })
}

// 仅收起弹窗（如页面卸载兜底），不改授权状态、不 resolve
function close() {
  show = false
  notify()
}

function openContract() {
  if (wx.openPrivacyContract) wx.openPrivacyContract({})
}

function getState() { return { show, privacyName } }

module.exports = {
  init, ensure, agree, disagree, close, openContract, subscribe, getState
}
