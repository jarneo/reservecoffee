// tests/bookingBadge.test.js — v6.8.1「满员文案统一」静态回归断言
//
// 背景：booking.wxml 在 showSeatInfo=false 时把场次徽章**写死成「可约」**，
//       导致按钮已灰（满员）却仍显示可约。本测试锁住修复后的关键点：
//       ① 满员文案全站统一「已满员」；② 状态徽章不再受 showSeatInfo 分支写死；
//       ③ 日期条的「满员」保持原样（用户明确不改）。
// 运行：node tests/bookingBadge.test.js

const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..', 'miniprogram')
const read = p => fs.readFileSync(path.join(root, p), 'utf8')

let pass = 0, fail = 0
const ok = (c, m) => { c ? (pass++, console.log('  PASS ' + m)) : (fail++, console.log('  FAIL ' + m)) }

const booking = read('pages/booking/booking.wxml')
const confirm = read('pages/confirm/confirm.wxml')
const sessionCard = read('components/sessionCard/sessionCard.wxml')
const adminView = read('pages/admin/view/view.wxml')

console.log('\n──── A. 顾客侧场次徽章（booking.wxml）────')
ok(!/wx:else class="sc-badge b-ok">可约/.test(booking), '不再有「showSeatInfo=false → 写死可约」分支')
ok(booking.includes("'已满员'"), '满员文案为「已满员」')
ok(booking.includes("'b-pau'") && booking.includes("'b-exp'") && booking.includes("'b-full'"), '三种不可约态样式齐全')
// 优先级：暂停必须写在过期/满员之前（用户确认的口径）
const badgeLine = booking.split('\n').find(l => l.includes('sc-badge {{item.paused'))
ok(badgeLine && badgeLine.indexOf("'已暂停'") < badgeLine.indexOf("'已过期'")
  && badgeLine.indexOf("'已过期'") < badgeLine.indexOf("'已满员'"), '状态优先级：暂停 > 过期 > 满员')
ok(badgeLine && badgeLine.includes("showSeatInfo?('剩'+item.remaining):'可约'"), '仅可约态且关闭席位信息时才显示「可约」')
ok(!booking.includes("'满':"), '旧的单字「满」已废弃')

console.log('\n──── B. 辅助说明与余位 ────')
ok(booking.includes('本场已满员'), '管理端辅助说明满员态为「本场已满员」')
ok(!booking.includes('人数已满'), '旧文案「人数已满」已清除')
ok(booking.includes("selSession.remaining<=0?'已满员'"), '内嵌表单满员时不再显示「可约剩 0 / N」')
ok(confirm.includes("session.remaining<=0?'已满员'"), '确认页满员时不再显示「可约剩 0 / N」')

console.log('\n──── C. 管理侧统一 ────')
ok(sessionCard.includes("'已满员'") && !sessionCard.includes("'已满'"), 'sessionCard 统一为「已满员」')
ok(adminView.includes("'已满员'") && !adminView.includes("'已满'"), 'admin/view 统一为「已满员」')

console.log('\n──── D. 用户明确不改的项 ────')
ok(booking.includes('class="chip-tag full">满员'), '日期条仍为「满员」（未改）')
ok(booking.includes('管理员代客预约'), '管理员代客满员补位逻辑未动')

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`)
process.exit(fail ? 1 : 0)
