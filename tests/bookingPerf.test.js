// tests/bookingPerf.test.js — 预约项目页提速回归
// A. 介绍图不再参与 boot 图片门（全量 lazy-load，移除 onBootImg）
// B. getProject 的介绍图 / 关联图标 / 项目图标 / 封面共用一次 getTempFileURL
//
// 运行：node tests/bookingPerf.test.js
// ⚠️ 运行时部分依赖 tests/stubs/wx-server-sdk，通过 NODE_PATH 注入；桩不得放进云函数目录。

const path = require('path')
const fs = require('fs')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
const ok = (c, m) => { c ? (pass++, console.log('  PASS ' + m)) : (fail++, console.log('  FAIL ' + m)) }

async function run() {
  console.log('\n──── A. 预约页静态契约 ────')
  const bkJs = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/booking/booking.js'), 'utf8')
  const bkXml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/booking/booking.wxml'), 'utf8')

  ok(/this\._boot\.settle\(2\)/.test(bkJs), '预约页数据门只用 settle(2) 释放独立 hold()')
  ok(!/this\._boot\.images\(/.test(bkJs), '预约页不再调用 images()（图片已解耦，多加一个计数会卡 6s）')
  ok(!/images\(Math\.min\(introN/.test(bkJs), '不再按介绍图张数声明图片门')
  ok(!/onBootImg\(\)/.test(bkJs), 'booking.js 已移除 onBootImg 回调')

  const introLines = bkXml.split('\n').filter(l => l.indexOf('class="intro-img"') >= 0 && l.indexOf('<image') >= 0)
  ok(introLines.length === 1, '介绍图 image 标签存在（1 处模板，wx:for 展开）')
  ok(introLines.every(l => /\blazy-load\b/.test(l)), '介绍图全部 lazy-load')
  ok(introLines.every(l => l.indexOf('onBootImg') < 0), '介绍图不再绑 onBootImg / bindload / binderror')
  ok(/bindtap="previewIntro"/.test(bkXml), '点击放大预览仍保留')

  console.log('\n──── B. getProject 静态契约 ────')
  const gp = fs.readFileSync(path.join(ROOT, 'cloudfunctions/getProject/index.js'), 'utf8')
  const urlCalls = (gp.match(/cloud\.getTempFileURL\s*\(/g) || []).length
  ok(urlCalls === 1, 'getProject 中只出现 1 处 getTempFileURL 调用点')
  ok(!/resolveIntroImages|resolveRelated\s*\(/.test(gp), '旧的分散解析函数已移除')
  ok(/introImagesWithUrls\(introSrc, urlMap\)/.test(gp), '介绍图用统一 urlMap 装配')
  ok(/relatedWithUrls\(relatedDocs, urlMap\)/.test(gp), '关联项目用统一 urlMap 装配')
  ok(/new Set\(\(fileIds \|\| \[\]\)\.filter\(Boolean\)\)/.test(gp), 'fileId 去重，避免重复解析')

  console.log('\n──── C. getProject 运行时（mock 云环境）────')
  process.env.NODE_PATH = path.join(__dirname, 'stubs')
  require('module').Module._initPaths()
  const FN_DIR = path.join(ROOT, 'cloudfunctions', 'getProject')
  process.chdir(FN_DIR)

  function ymdLocal(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  }
  const TODAY = ymdLocal(new Date())

  global.__MOCK_DB__ = {
    projects: [
      {
        _id: 'p1', name: '法兰绒手冲咖啡预约', published: true, advanceDays: 7,
        iconFileId: 'cloud://x/icon1.jpg', image: 'cloud://x/cover1.jpg',
        introImages: [
          { fileId: 'cloud://x/intro-b.jpg', sort: 2, caption: '第二张' },
          { fileId: 'cloud://x/intro-a.jpg', sort: 1, caption: '第一张' }
        ],
        relatedProjectIds: ['p2', 'p3'],
        openDays: [TODAY], fields: ['name', 'phone'], maxParty: 2,
        paused: false, showSeatInfo: true
      },
      { _id: 'p2', name: '清酒品鉴预约', published: true, iconFileId: 'cloud://x/icon2.jpg', intro: '来店喝一杯' },
      { _id: 'p3', name: '未发布项目', published: false, iconFileId: 'cloud://x/icon3.jpg' }
    ],
    schedules: [
      { projectId: 'p1', date: TODAY, closed: false, sessions: [{ id: 's1', start: '10:00', end: '11:00', capacity: 4, booked: 1, paused: false, desc: '' }] }
    ],
    config: [{ _id: 'smsnotify', enabled: true }]
  }

  const fn = require(path.join(FN_DIR, 'index.js'))
  global.__CALL_LOG__.length = 0
  const res = await fn.main({ projectId: 'p1' })
  const urlCallsLog = global.__CALL_LOG__.filter(c => c.getTempFileURL !== undefined)

  ok(res && res.code === 0, 'getProject 返回 code=0')
  ok(urlCallsLog.length === 1, '运行时只调用 1 次 getTempFileURL（原来 3 次）')
  if (urlCallsLog.length) {
    ok(urlCallsLog[0].getTempFileURL === 5, '一次解析 5 个 fileId：2 介绍图 + 1 关联图标 + 1 项目图标 + 1 封面')
  } else {
    ok(false, '未捕获 getTempFileURL 调用')
  }

  const d = (res && res.data) || {}
  const p = d.project || {}
  ok((p.introImages || []).length === 2, '介绍图数量与输入一致')
  ok(p.introImages[0].fileId === 'cloud://x/intro-a.jpg', '介绍图仍按 sort 升序返回')
  ok(/intro-a\.jpg/.test(p.introImages[0].url || ''), '介绍图 URL 正确装配')
  ok((p.relatedProjects || []).length === 1 && p.relatedProjects[0]._id === 'p2', '未发布关联项目仍被过滤')
  ok(/icon2\.jpg/.test((p.relatedProjects[0] || {}).iconUrl || ''), '关联项目图标 URL 正确装配')
  ok(/icon1\.jpg/.test(p.iconUrl || '') && /cover1\.jpg/.test(p.imageUrl || ''), '项目图标 / 封面 URL 正确装配')
  ok(((d.schedules || [])[0] || {}).date === TODAY, '场次列表不受图片解析改造影响')

  console.log('\n──── D. boot 计数平衡（防再次漏 release）────')
  const boot = require(path.join(ROOT, 'miniprogram/utils/boot.js'))
  const wait = ms => new Promise(r => setTimeout(r, ms))
  function fakeCtx() {
    const ctx = { data: { booting: true } }
    ctx.setData = (patch, cb) => { Object.assign(ctx.data, patch); if (cb) setTimeout(cb, 0) }
    return ctx
  }
  const c1 = fakeCtx()
  const b1 = boot(c1, { timeout: 3000 })
  b1.hold(); b1.settle(2)
  await wait(80)
  ok(c1.data.booting === false, 'hold()+settle(2) 可自行归零（修复后行为）')

  const c2 = fakeCtx()
  const b2 = boot(c2, { timeout: 3000 })
  b2.hold(); b2.images(1).settle(2)
  await wait(80)
  ok(c2.data.booting === true, 'hold()+images(1)+settle(2) 会漏一个 release（复现旧 bug）')
  b2.close()

  console.log('\n========== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==========')
  process.exit(fail ? 1 : 0)
}

run().catch(e => { console.error(e); process.exit(1) })
