// imgLazy.test.js — 首页/菜单页「菜品图懒加载 + 图片门只认头图」回归（2026-12-17）
//
// 背景：首屏曾一次性并发加载 15 张店铺菜单原图（thumb 阶段 0 停用后是原图），拖慢首屏。
// 改造：菜品图改 lazy-load 且不参与 boot 图片门；图片门只等头图（首页）/虚拟渲染位（菜单页）。
// ⚠️ 关键回归风险：若给「被图片门计数的图」加 lazy-load，视口外不触发 bindload →
//    门永远凑不齐 → 遮罩卡到 6s 硬超时（booking.wxml 早有同款注释）。故用静态断言锁死契约。
//
// 运行：node tests/imgLazy.test.js

const fs = require('fs')
const path = require('path')

let pass = 0, fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name) }
  else { fail++; console.log('  FAIL ' + name) }
}

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')

// ===== 1) 首页 index.wxml =====
const idxWxml = read('miniprogram/pages/index/index.wxml')
// 头图：保留 bindload/binderror（图片门唯一驱动）
const heroLine = (idxWxml.split('\n').find(l => l.indexOf('hero-img') >= 0) || '')
ok('首页头图仍绑 onBootImg（图片门唯一来源）', /bindload="onBootImg"/.test(heroLine) && /binderror="onBootImg"/.test(heroLine))
// 菜品图：lazy-load、且不再绑 onBootImg
const menuImgLines = idxWxml.split('\n').filter(l => l.indexOf('class="menu-img"') >= 0 && l.indexOf('<image') >= 0)
ok('首页菜品图有 2 处（两列瀑布流）', menuImgLines.length === 2)
ok('首页菜品图全部 lazy-load', menuImgLines.every(l => /\blazy-load\b/.test(l)))
ok('首页菜品图不再绑 onBootImg（与图片门解耦）', menuImgLines.every(l => l.indexOf('onBootImg') < 0))

// ===== 2) 首页 index.js =====
const idxJs = read('miniprogram/pages/index/index.js')
const renderBlock = (idxJs.match(/renderHomepage\(d\) \{[\s\S]*?\n  \},/) || [''])[0]
ok('首页 budget 只取 heroN（不含菜品图）', /const budget = heroN\b/.test(renderBlock))
ok('首页不再按菜品图数量统计 menuN', !/const menuN\s*=/.test(renderBlock))
ok('首页图片门 = budget(头图) + settle(1)', /this\._boot\.images\(budget\)\.settle\(1\)/.test(renderBlock))
const bootImgBlock = (idxJs.match(/onBootImg\(\) \{[\s\S]*?\n  \}/) || [''])[0]
ok('首页 onBootImg 仍有过闸保护（_imgBudget）', /_imgBudget > 0/.test(bootImgBlock))

// ===== 3) 菜单页 menu.wxml =====
const menuWxml = read('miniprogram/pages/menu/menu.wxml')
const mImgLines = menuWxml.split('\n').filter(l => l.indexOf('class="menu-img"') >= 0 && l.indexOf('<image') >= 0)
ok('菜单页菜品图有 2 处（两列瀑布流）', mImgLines.length === 2)
ok('菜单页菜品图全部 lazy-load', mImgLines.every(l => /\blazy-load\b/.test(l)))
ok('菜单页菜品图不再绑 onBootImg', mImgLines.every(l => l.indexOf('onBootImg') < 0))

// ===== 4) 菜单页 menu.js =====
const menuJs = read('miniprogram/pages/menu/menu.js')
ok('菜单页移除 onBootImg 回调', !/onBootImg\(\)/.test(menuJs))
ok('菜单页图片门 = images(1) 虚拟位 + settle(1)', /this\._boot\.images\(1\)\.settle\(1\)/.test(menuJs))
ok('菜单页不再按图张数计数', !/items\.filter\(p => p\.imageUrl\)\.length/.test(menuJs))

// ===== 5) boot 工具契约（防止有人让图片门等懒加载图）=====
const bootJs = read('miniprogram/utils/boot.js')
ok('boot.images(n) 仍会 hold n 个计数（门控语义未变）', /images\(n\)[\s\S]*?api\.hold\(c\)/.test(bootJs))
ok('boot.settle(1) 仍会 release（帧收敛语义未变）', /settle\(depth\)[\s\S]*?api\.release\(\)/.test(bootJs))

console.log('\n========== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==========')
process.exit(fail ? 1 : 0)
