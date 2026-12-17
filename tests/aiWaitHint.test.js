// aiWaitHint.test.js — AI「正在赶来路上」等待提示契约（2026-12-17）
// 背景：维持 fallback 方案 A（每次先试用户实例失败再回落），实测 5–12s。
//       发送后到回复到达之间需有可见等待提示，避免误认为卡死。
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/ai/ai.wxml'), 'utf8')
const wxss = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/ai/ai.wxss'), 'utf8')
const js = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/ai/ai.js'), 'utf8')

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++ } else { fail++; console.log('  ✗', msg) } }

// 模板：等待气泡受 sending 控制、文案正确、位于 messages 之后
ok(/wx:if="\{\{sending\}\}"/.test(wxml), '等待提示由 sending 控制显隐')
ok(/AI 正在赶来路上，请耐心等待/.test(wxml), '等待提示文案存在')
const hintPos = wxml.indexOf('wait-row')
const msgsPos = wxml.indexOf('wx:for="{{messages}}"')
ok(hintPos > msgsPos, '等待气泡在消息列表之后渲染')
const confirmPos = wxml.indexOf("intent==='confirm'")
ok(hintPos < confirmPos, '等待气泡在确认卡之前，不遮挡表单')

// 样式：呼吸动画存在且用主题弱化色
ok(/wait-bubble\s*\{[^}]*var\(--ink-3\)/.test(wxss), '等待气泡用弱化文字色 var(--ink-3)')
ok(/@keyframes wait-blink/.test(wxss), '点点点呼吸动画已定义')
ok(/\.wait-dot:nth-child\(2\)/.test(wxss) && /\.wait-dot:nth-child\(3\)/.test(wxss), '三个点依次延迟')

// 逻辑：发送置 true、finally 收起并补滚，且不破坏既有发送契约
ok(/sending: true/.test(js), '发送时置 sending=true 触发等待提示')
ok(/finally[\s\S]{0,120}sending: false[\s\S]{0,80}scrollBottom\(\)/.test(js), 'finally 收起等待气泡并补滚贴底')
ok(/if \(!text \|\| this\.data\.sending\) return/.test(js), '防重复发送守卫仍在')
ok(/typeof textOverride === 'string' \? textOverride : ''/.test(js), 'send 只认字符串覆盖，事件对象不污染为 [object Object]')
ok(/const override = typeof textOverride/.test(js) && /override \|\| this\.data\.draft/.test(js), '非字符串覆盖回落到 draft')

console.log(`\n${fail ? '❌' : '✅'} ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
