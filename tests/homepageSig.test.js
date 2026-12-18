// homepageSig.test.js — 首页内容签名回归（2026-12-18，修「加载完成后重载」）
// 目标：云函数每次返回带新 sign 的临时 URL，签名必须忽略 URL 查询串，
//       仅 sign/t 变化时判定为「内容未变」→ 跳过 setData → 图片不重载。
// 用运行时抽取 index.js 里的 stripQuery/contentSignature（stub 掉 Page/wx/require）。

const fs = require('fs')
const path = require('path')
const Module = require('module')

const FILE = path.resolve(__dirname, '../miniprogram/pages/index/index.js')
const src = fs.readFileSync(FILE, 'utf8')

// 抽取两个纯函数定义（从 function stripQuery 到 contentSignature 结束）
const start = src.indexOf('function stripQuery(url)')
const endMark = '// 双列瀑布流'
const end = src.indexOf(endMark, start)
if (start < 0 || end < 0) throw new Error('未找到签名函数定义区间')
const fnsSrc = src.slice(start, end)

const sandbox = {}
const fn = new Function(fnsSrc + '\nreturn { stripQuery, contentSignature }')
const { stripQuery, contentSignature } = fn()

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg) } }

const sign = (base, n) => base + '?sign=' + n + '&t=' + (1700000000 + n)
const base = {
  homepage: { intro: '欢迎', heroImageUrl: 'https://cdn/hero.png', logo: 'logo' },
  aiEnabled: true,
  projects: [{ _id: 'p1', name: '法兰绒', bookStatus: 'ok', intro: '深烘',
    iconUrl: 'https://cdn/icon.png', imageUrl: 'https://cdn/cover.png',
    availableDates: [{ ymd: '2026-12-19' }, { ymd: '2026-12-20' }] }],
  products: [{ _id: 'm1', name: '耶加', price: 38, imageUrl: 'https://cdn/m1.png', ratio: 1.2 }],
  categories: [{ id: 'c1', name: '自家煎焙' }]
}

console.log('stripQuery:')
ok(stripQuery(sign('https://cdn/hero.png', 1)) === 'https://cdn/hero.png', '剥掉 sign/t 参数')
ok(stripQuery('https://cdn/hero.png') === 'https://cdn/hero.png', '无查询串保持不变')
ok(stripQuery(undefined) === undefined, '非字符串原样返回')

console.log('contentSignature:')
const a = JSON.parse(JSON.stringify(base))
// 模拟第二次请求：所有 URL 换成带新 sign 的临时链接，内容完全一致
const b = JSON.parse(JSON.stringify(base))
b.homepage.heroImageUrl = sign(base.homepage.heroImageUrl, 999)
b.projects[0].iconUrl = sign(base.projects[0].iconUrl, 123)
b.projects[0].imageUrl = sign(base.projects[0].imageUrl, 456)
b.products[0].imageUrl = sign(base.products[0].imageUrl, 789)
ok(contentSignature(a) === contentSignature(b), '仅 sign 变化 → 签名相同（跳过渲染）')

// 真内容变化：价格改了
const c = JSON.parse(JSON.stringify(b))
c.products[0].price = 42
ok(contentSignature(a) !== contentSignature(c), '价格变化 → 签名不同（触发渲染）')

// 真内容变化：新增菜品
const d = JSON.parse(JSON.stringify(b))
d.products.push({ _id: 'm2', name: '哥伦比亚', price: 40, imageUrl: 'https://cdn/m2.png', ratio: 1.1 })
ok(contentSignature(a) !== contentSignature(d), '新增菜品 → 签名不同')

// 项目可约状态变化
const e = JSON.parse(JSON.stringify(b))
e.projects[0].bookStatus = 'paused'
ok(contentSignature(a) !== contentSignature(e), '项目状态变化 → 签名不同')

// 无关字段变化（模拟云函数新增字段）：不应误判
const f = JSON.parse(JSON.stringify(b))
f.someNewDebugField = 'x'
ok(contentSignature(a) === contentSignature(f), '无关字段变化 → 签名相同（不误判）')

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
