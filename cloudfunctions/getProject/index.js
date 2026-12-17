// getProject — 单项目详情 + 可约窗口内的日期场次（顾客端选日期/场次用）
//
// ⚠️ 性能改造（2026-11-24）：原来有 7~9 次**串行** await（project → schedules →
//    introImages → related → config → icon → image → aiSwitch），加上 schedules 的
//    `where({projectId})` **没有日期上界、也没有 limit**，云函数端默认只返回 100 条、
//    按 date 升序 → 老项目拿到的是「最早的 100 个日期」，既白传体积又可能缺近期场次。
//    现改为：project 拿到后其余全部 Promise.all 并行；schedules 收紧到
//    [今天, 今天+advanceDays] 且显式 limit；2026-12-17 起介绍图 / 关联项目图标 /
//    项目图标 / 封面全部共用**一次** getTempFileURL（原来 3 次）。
//
//    对前端语义零变化：booking/confirm/ai/result/menu 都只用到「今天之后的可约窗口」，
//    窗口外的历史场次本来就是死数据（前端 nearestOpenDate / buildDateChips 也会过滤掉）。
const { db, COL, ok, fail, cloud, _, ymd, addDays, notifyWindowCfg, loadAiSwitch, thumb } = require('./lib')

// 单项目一次最多带回的日期条数（防极端配置把返回体打爆）
const SCHED_LIMIT = 100

// 批量把 cloud fileID 解析为临时下载链接。
// ⚡ 2026-12-17：介绍图 / 关联项目图标 / 项目图标+封面原本各调一次 getTempFileURL（3 次），
//    现在统一收集 fileId 后只解析一次；超过单次上限时按 50 一批，避免一次塞太多。
const URL_BATCH = 50
async function resolveUrls(fileIds) {
  const ids = Array.from(new Set((fileIds || []).filter(Boolean)))
  const map = {}
  if (!ids.length) return map
  const batches = []
  for (let i = 0; i < ids.length; i += URL_BATCH) batches.push(ids.slice(i, i + URL_BATCH))
  const results = await Promise.all(batches.map(batch =>
    cloud.getTempFileURL({ fileList: batch }).catch(e => {
      console.warn('[getProject] getTempFileURL failed:', e.message)
      return null
    })
  ))
  results.forEach(res => {
    ;((res && res.fileList) || []).forEach(f => {
      if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
    })
  })
  return map
}

// 介绍图：用统一解析出的 urlMap 装配，按 sort 排序（前端语义不变）
function introImagesWithUrls(list, urlMap) {
  if (!Array.isArray(list) || !list.length) return []
  return list
    .map(it => ({ ...it, url: thumb(urlMap[it.fileId] || '', 'cover') }))
    .sort((a, b) => (a.sort || 0) - (b.sort || 0))
}

// 先并行读出关联项目文档；URL 留到统一解析那一步，避免每个模块各调一次
async function loadRelatedDocs(ids) {
  if (!Array.isArray(ids) || !ids.length) return []
  const docs = await Promise.all(
    ids.map(id => db.collection(COL.projects).doc(id).get().then(r => r.data).catch(() => null))
  )
  const map = {}
  docs.forEach(d => { if (d) map[d._id] = d })
  // 按原序返回精简字段所需文档；仅已发布的有效项目进入「关联项目」模块
  return ids.map(id => map[id]).filter(d => d && d.published)
}

// 用统一 urlMap 装配关联项目（输出字段与旧版完全一致）
function relatedWithUrls(docs, urlMap) {
  return (docs || []).map(d => ({
    _id: d._id,
    name: d.name,
    intro: (d.intro || '').slice(0, 60),
    iconUrl: thumb(urlMap[d.iconFileId] || '', 'icon')
  }))
}

exports.main = async (event) => {
  const { projectId } = event
  if (!projectId) return fail('缺少 projectId')

  // ── 第一跳：项目本体（后续所有查询都依赖它的 advanceDays / introImages 等配置）──
  const pRes = await db.collection(COL.projects).doc(projectId).get().catch(() => ({ data: null }))
  const p = pRes.data
  if (!p || !p.published) return fail('项目不存在或未发布')

  // ── 第二跳：其余全部并行（原来这里是 6~8 次串行 await）──
  const today = ymd(new Date())
  const maxWin = addDays(Number(p.advanceDays) || 7)

  const [sch, swRes2, aiEnabled, relatedDocs] = await Promise.all([
    db.collection(COL.schedules)
      .where({ projectId, date: _.gte(today).and(_.lte(maxWin)) })
      .orderBy('date', 'asc')
      .limit(SCHED_LIMIT)
      .get()
      .catch(() => ({ data: [] })),
    // 通知时间窗配置：顾客端据此按预约时间轴裁剪「本次该申请哪几个订阅模板」（≤3，一次弹窗）
    db.collection('config').doc('smsnotify').get().catch(() => ({ data: null })),
    loadAiSwitch(db).catch(() => true),
    // 关联项目文档先并行读出；它们的 iconFileId 与下面其他图片一起解析
    loadRelatedDocs(p.relatedProjectIds || [])
  ])

  // ⚡ 所有图片（介绍图 + 关联项目图标 + 项目图标/封面）共用这一次 getTempFileURL
  const introSrc = p.introImages || []
  const urlMap = await resolveUrls([
    ...introSrc.map(it => it.fileId),
    ...relatedDocs.map(d => d.iconFileId),
    p.iconFileId,
    p.image
  ])
  const introImages = introImagesWithUrls(introSrc, urlMap)
  const relatedProjects = relatedWithUrls(relatedDocs, urlMap)

  const schedules = (sch.data || []).map(s => ({
    date: s.date,
    closed: !!s.closed,
    sessions: (s.sessions || []).map(x => ({
      id: x.id,
      start: x.start,
      end: x.end,
      capacity: x.capacity,
      booked: x.booked,
      paused: !!x.paused,
      desc: x.desc || ''
    }))
  }))

  const project = {
    _id: p._id,
    name: p.name,
    paused: !!p.paused,
    icon: p.icon,
    iconUrl: thumb(urlMap[p.iconFileId] || '', 'icon'),
    image: p.image,
    imageUrl: thumb(urlMap[p.image] || '', 'cover'),
    intro: p.intro,
    introImages,                       // 已解析临时 URL 的介绍图集
    relatedProjects,                   // 关联项目（已展开精简字段，按原序）
    needReview: !!p.needReview,
    dailyLimit: p.dailyLimit || 1,
    advanceDays: p.advanceDays || 7,
    cutoff: p.cutoff || null,
    maxParty: p.maxParty || 2,
    subscribeNotify: !!p.subscribeNotify,
    smsEnabled: !!p.smsEnabled,
    showSeatInfo: p.showSeatInfo !== false,
    // 预约成功结果页的默认菜单分类（_id 字符串，空 = 全部）；结果页读到后仍会校验有效性
    resultCategoryId: p.resultCategoryId || '',
    fields: p.fields || ['name', 'phone'],
    openDays: p.openDays || [],
    useSlotTemplate: !!p.useSlotTemplate,
    slotTemplate: p.slotTemplate || []
  }

  console.log('[getProject]', projectId, 'schedules=', schedules.length, 'window=', today, '~', maxWin)
  return ok({ project, schedules, notifyCfg: notifyWindowCfg(swRes2 && swRes2.data), aiEnabled })
}
