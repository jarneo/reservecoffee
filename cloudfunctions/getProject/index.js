// getProject — 单项目详情 + 可约窗口内的日期场次（顾客端选日期/场次用）
//
// ⚠️ 性能改造（2026-11-24）：原来有 7~9 次**串行** await（project → schedules →
//    introImages → related → config → icon → image → aiSwitch），加上 schedules 的
//    `where({projectId})` **没有日期上界、也没有 limit**，云函数端默认只返回 100 条、
//    按 date 升序 → 老项目拿到的是「最早的 100 个日期」，既白传体积又可能缺近期场次。
//    现改为：project 拿到后其余全部 Promise.all 并行；schedules 收紧到
//    [今天, 今天+advanceDays] 且显式 limit；图标与封面合并成一次 getTempFileURL。
//
//    对前端语义零变化：booking/confirm/ai/result/menu 都只用到「今天之后的可约窗口」，
//    窗口外的历史场次本来就是死数据（前端 nearestOpenDate / buildDateChips 也会过滤掉）。
const { db, COL, ok, fail, cloud, _, ymd, addDays, notifyWindowCfg, loadAiSwitch, thumb } = require('./lib')

// 单项目一次最多带回的日期条数（防极端配置把返回体打爆）
const SCHED_LIMIT = 100

// 批量把 cloud fileID 解析为临时下载链接（一次调用换回全部，避免 N 次网络往返）
async function resolveUrls(fileIds) {
  const ids = (fileIds || []).filter(Boolean)
  const map = {}
  if (!ids.length) return map
  try {
    const res = await cloud.getTempFileURL({ fileList: ids })
    ;(res.fileList || []).forEach(f => { if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL })
  } catch (e) { console.warn('[getProject] getTempFileURL failed:', e.message) }
  return map
}

// 解析介绍图片临时 URL：输入 [{fileId,...}]，返回带 url 的数组（按 sort 排序）
async function resolveIntroImages(list) {
  if (!Array.isArray(list) || !list.length) return []
  const urlMap = await resolveUrls(list.map(it => it.fileId))
  // 介绍图在 booking 页全宽展示（.intro-img width:100%），750x 足够
  return list
    .map(it => ({ ...it, url: thumb(urlMap[it.fileId] || '', 'cover') }))
    .sort((a, b) => (a.sort || 0) - (b.sort || 0))
}

// 展开关联项目：按 relatedProjectIds 原序返回精简字段（仅已发布），用于顾客端「关联项目」模块
// 无效 / 未发布 / 自引用的 ID 自动跳过，保证展示稳定
async function resolveRelated(ids) {
  if (!Array.isArray(ids) || !ids.length) return []
  const docs = await Promise.all(
    ids.map(id => db.collection(COL.projects).doc(id).get().then(r => r.data).catch(() => null))
  )
  const map = {}
  docs.forEach(d => { if (d) map[d._id] = d })
  const valid = ids.map(id => map[id]).filter(d => d && d.published)
  // 与介绍图/封面共用同一个 resolveUrls，少一次 getTempFileURL 往返
  const urlMap = await resolveUrls(valid.map(d => d.iconFileId))
  return valid.map(d => ({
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

  const [sch, swRes2, aiEnabled, introImages, relatedProjects, urlMap] = await Promise.all([
    db.collection(COL.schedules)
      .where({ projectId, date: _.gte(today).and(_.lte(maxWin)) })
      .orderBy('date', 'asc')
      .limit(SCHED_LIMIT)
      .get()
      .catch(() => ({ data: [] })),
    // 通知时间窗配置：顾客端据此按预约时间轴裁剪「本次该申请哪几个订阅模板」（≤3，一次弹窗）
    db.collection('config').doc('smsnotify').get().catch(() => ({ data: null })),
    loadAiSwitch(db).catch(() => true),
    resolveIntroImages(p.introImages || []),
    resolveRelated(p.relatedProjectIds || []),
    // 图标 + 封面合并成一次 getTempFileURL（原来是两次串行调用）
    resolveUrls([p.iconFileId, p.image])
  ])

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
