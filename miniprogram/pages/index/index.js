const { call } = require('../../utils/cloud')
const boot = require('../../utils/boot')
const { splitMasonry } = require('../../utils/masonry')
const { resolveRatios } = require('../../utils/imgRatio')
const app = getApp()

// ── 首页数据本地缓存（SWR：先用缓存秒开，再后台静默更新）───────────────────
// 首页数据是低频变动的（首页文案 / 项目列表 / 在售菜单），把它缓存下来后，
// 二次进入可以立刻渲染、只等图片门，不必再等一次云函数往返。
// CACHE_VER 用于数据结构变更时作废旧缓存，避免读到旧结构。
const CACHE_KEY = 'homepageCacheV1'
// ⚠️ 数据结构变更必须自增，否则老缓存命中后走不到新逻辑：
// 4 = 修正瀑布流卡片高度公式（列宽×ratio，此前误写成列宽÷ratio）+ 存量菜品已回填真实 ratio。
//     老缓存里的菜品无 ratio，只会走默认兜底估算，底边必然偏差，故作废旧缓存。
const CACHE_VER = 4
const CACHE_TTL = 10 * 60 * 1000   // 10 分钟；超时后回退到「等网络」的正常流程

// ── 首页数据内容签名（2026-12-18：杜绝静默刷新造成的「二次重载」）──────────
// 云函数 getHomepage 每次都调 getTempFileURL 生成【带 sign 的新临时 URL】，
// 两次请求的图片 URL 字符串必然不同，但指向同一张图。缓存命中场景：
//   先用缓存 URL 渲染 → 遮罩淡出 → 静默刷新回包 → URL 全变 → <image src> 重写 → 整页图片重载，
//   用户肉眼看到「加载完成后又闪着重载一次」。
// 解法：比较数据时剥掉 URL 的查询串（?sign=...&t=...），只比稳定内容；
//       若内容未变（仅 sign 刷新）则跳过 setData，图片不重载。
function stripQuery(url) {
  if (typeof url !== 'string') return url
  const i = url.indexOf('?')
  return i >= 0 ? url.slice(0, i) : url
}
// 只取影响用户可见内容的字段，避免加/减无关字段导致误判为「有变化」
function contentSignature(d) {
  if (!d) return ''
  const hp = d.homepage || {}
  const projs = (d.projects || []).map(p => [
    p._id, p.name, p.bookStatus, p.intro, stripQuery(p.iconUrl), stripQuery(p.imageUrl),
    (p.availableDates || []).map(x => x.ymd || x.label).join(',')
  ].join('|')).join(';')
  const prods = (d.products || []).map(p => [
    p._id, p.name, p.price, stripQuery(p.imageUrl), p.ratio || ''
  ].join('|')).join(';')
  const cats = (d.categories || []).map(c => [c.id || c._id, c.name].join('|')).join(';')
  return JSON.stringify([
    hp.intro || '', stripQuery(hp.heroImageUrl), hp.logo || '',
    d.aiEnabled !== false, projs, prods, cats
  ])
}

// 双列瀑布流：按图片宽高比**贪心分列**（总是把卡片给当前较矮的一列），
// 两列底边偏差被压到「一张卡以内」且图片保持原始构图。
// ⚠️ 早期实现是「按索引奇偶拆两列」（0,2,4…进左列），不看卡片高度 ——
//    15 项时必然左 8 右 7，底边差一整张图，视觉上就是「序号 11 和 13 都在左边」。
//    现改为按高度贪心；高度预估逻辑与兜底见 utils/masonry.js。
// 保留旧名以免遗漏调用点：调用处直接改名 splitMasonry。

Page({
  data: {
    homepage: {}, projects: [], products: [], featured: null, role: 'none',
    // 首帧即需声明的字段：colA/colB/aiEnabled 原先未声明，首帧绑定 undefined 会先渲染 0 项
    // 再被数据替换，是一次真实重排；booting 未声明则遮罩第二帧才出现（白闪）。
    colA: [], colB: [], aiEnabled: true,
    booting: true,
    // 菜单分类切换：categories 来自 getHomepage，menuAll 为「全部」视图的排序前 15 份底稿
    categories: [], activeCat: 'all', menuAll: []
  },

  // 就绪门只在 onLoad 建一次：tabBar 切回走 onShow 不重走 onLoad，
  // 门已 closed → 后续 onShow 的 add/hold 全部空转，遮罩不再出现。
  // onShow 里原有的「每次全量刷新」行为一行未改。
  onLoad() {
    this._boot = boot(this, { timeout: 6000 })
  },

  onShow() {
    // 显式启用右上角「转发」菜单（不调用则菜单置灰不可用）
    // ⚠️ 这里**只开启 shareAppMessage（转发给好友）**，**不开启 shareTimeline（朋友圈）**。
    //   之前虽未在 menus 里启用 shareTimeline，但页面仍定义了 onShareTimeline，
    //   部分基础库版本会在「···」菜单里照常显示「分享到朋友圈」入口；点开进入单页模式
    //   （scene 1154）无登录态、云函数需开「允许未登录访问」、路由 API 全禁用、tabBar 不渲染，
    //   首页数据又全来自 getHomepage → 用户看到「加载失败」。现直接删除 onShareTimeline，
    //   从根上移除该入口，零风险规避单页模式。
    wx.showShareMenu({ menus: ['shareAppMessage'] })

    const cached = this.readCache()
    if (cached) {
      // ⚠️ 必须先 hold 一位：缓存路径没有网络请求可占位，若首屏恰好 0 张图
      // （images(0) 不计数），settle 的那次 release 会被「防负数」规则忽略，
      // 遮罩将一直等到 6s 硬超时才关。这个坑在 booking/product 页也踩过。
      this._boot.hold()
      // 缓存命中：立刻渲染缓存数据，遮罩只等图片门。
      // 图片 URL 与上次相同 → 微信 image 组件有本地缓存，二次加载几乎瞬时。
      this.renderHomepage(cached)
      // 角色同样先用 globalData 的现值，不阻塞遮罩
      this.setData({ role: app.globalData.role || 'none' })
      // 后台静默更新：不挂就绪门。此时若遮罩已关，boot 的所有方法都空转，不会二次弹出。
      this.refreshSilently()
      app.refreshRole().then(r => {
        this.setData({ role: (r && r.role) || 'none' })
      }).catch(() => {})
    } else {
      this._boot.add(this.load())
      // 重新拉取角色，避免 onLaunch 异步未返回时拿到过期的 'none' 导致按钮不显示
      this._boot.add(app.refreshRole().then(r => {
        this.setData({ role: (r && r.role) || 'none' })
      }))
    }
  },

  // ── 缓存读写 ──
  readCache() {
    try {
      const c = wx.getStorageSync(CACHE_KEY)
      if (!c || !c.data || c.ver !== CACHE_VER) return null
      if (Date.now() - (c.ts || 0) > CACHE_TTL) {
        wx.removeStorageSync(CACHE_KEY)
        return null
      }
      return c.data
    } catch (e) { return null }
  },

  writeCache(d) {
    try { wx.setStorageSync(CACHE_KEY, { ver: CACHE_VER, ts: Date.now(), data: d }) } catch (e) { /* 配额满则忽略 */ }
  },

  // 后台静默刷新：成功则静默覆盖，失败不打扰（缓存已经把内容显示出来了）
  // ⚠️ 2026-12-18：加内容签名判断——云函数每次返回带新 sign 的临时 URL，
  //    若内容没变却重新 setData，会让所有 <image> 重载＝用户看到「加载后又重载一次」。
  //    签名相同则只更新缓存（供下次冷启动），不碰当前 DOM。
  refreshSilently() {
    return call('getHomepage')
      .then(d => {
        this.writeCache(d)
        const sig = contentSignature(d)
        if (this._renderedSig && sig === this._renderedSig) return  // 内容未变，跳过渲染
        this.renderHomepage(d)
      })
      .catch(() => {})
  },

  load() {
    return call('getHomepage')
      .then(d => {
        this.writeCache(d)
        this.renderHomepage(d)
      })
      .catch(e => {
        wx.showToast({ title: e.message || '加载失败', icon: 'none' })
        this._boot.close('loadFail')
      })
  },

  // 渲染首页数据 + 声明图片门（缓存渲染与网络渲染共用同一条路径）
  renderHomepage(d) {
    // 只有首屏这一次渲染才声明图片门。静默刷新回来时遮罩通常已关（boot.closed 后
    // 所有方法空转），但若刷新比图片还快，重复声明会让计数虚高、遮罩迟迟不关。
    const first = !this._boot.closed
    const top = d.products || []
    const categories = d.categories || []
    // 关键：先用真实宽高比分列，避免「等高估算→奇偶交错→末尾堆左」的错位。
    // resolveRatios 内部走 wx.getImageInfo，单张图最多 3s 兜底，不会卡死整页。
    resolveRatios(top).then(items => {
      const cols = splitMasonry(items)
      // menuAll 始终保存「全部」视图的排序前 15 底稿；categories 同步缓存。
      // 仅当当前在「全部」视图时才同步展示（否则保留用户已选分类的列表，避免后台刷新被覆盖）。
      const patch = {
        homepage: d.homepage || {},
        projects: d.projects || [],
        featured: (d.projects && d.projects[0]) || null,
        aiEnabled: d.aiEnabled !== false,
        categories,
        menuAll: top
      }
      if (this.data.activeCat === 'all') {
        patch.products = items
        patch.colA = cols.colA
        patch.colB = cols.colB
      }
      this.setData(patch, () => {
        // 记录本次已渲染内容签名，供 refreshSilently 判断是否值得重渲染（剥掉 URL sign 后比较）
        this._renderedSig = contentSignature(d)
        // 非首屏渲染（缓存命中后的静默刷新）：不动图片门，并把预算清零
        if (!first) { this._imgBudget = 0; return }
        // 图片门：在渲染回调里统计首屏真实图片张数（此时图片尚未开始加载，
        // bindload 必然晚于声明，不会漏计）。与数据门共用同一个硬超时。
        const heroN = this.data.homepage.heroImageUrl ? 1 : 0
        // ⚡ 图片门只等「首屏真正需要的头图」：菜品图已改成 lazy-load（见 index.wxml），
        //    首屏外的菜品图不会触发 bindload —— 若仍把它们计入 budget，门永远凑不齐，
        //    遮罩会一路卡到 6000ms 硬超时（booking.wxml 早有同款注释记录过这个坑）。
        //    因此 budget 只算头图；菜品图的 load 由 _imgBudget 闸门挡掉（=0 时 onBootImg 直接 return），
        //    既不阻塞遮罩、也不会把计数打乱。头图缺失时 budget=0，靠 settle(1) 帧收敛关闭。
        const budget = heroN
        this._imgBudget = budget
        this._boot.images(budget).settle(1)
      })
    })
  },

  // 分类切换：'all' 直接回到底稿（零网络）；某分类走 listProducts 取该类目全量（跨项目）
  onCatChange(e) {
    const id = e.detail.id
    if (id === this.data.activeCat) return
    if (id === 'all') {
      const top = this.data.menuAll || []
      // 真实宽高比先解析（menuAll 存的是原始底稿，无 _ratio），再分列
      resolveRatios(top).then(items => {
        const cols = splitMasonry(items)
        this.setData({ activeCat: 'all', products: items, colA: cols.colA, colB: cols.colB })
      })
      return
    }
    // 先清空再拉取，避免旧列表残留
    this.setData({ activeCat: id, products: [], colA: [], colB: [] })
    call('listProducts', { categoryId: id })
      .then(d => {
        const list = d.products || []
        resolveRatios(list).then(items => {
          const cols = splitMasonry(items)
          this.setData({ products: items, colA: cols.colA, colB: cols.colB })
        })
      })
      .catch(err => wx.showToast({ title: err.message || '加载失败', icon: 'none' }))
  },

  // 头图 bindload / binderror 共用：单张图失败也算完成，不阻塞整页。
  // ⚠️ 菜品图已改用 lazy-load 且不再绑本回调（见 index.wxml）—— 图片门现在只认头图，
  //    严格 1:1 对应 budget=heroN，杜绝「懒加载图不触发 load → 门凑不齐 → 6s 超时」。
  //    _imgBudget 闸门保留作防御：万一将来有图误绑进来，多余 release 也会被挡掉。
  onBootImg() {
    if (!(this._imgBudget > 0)) return
    this._imgBudget -= 1
    this._boot.image()
  },

  goBooking(e) {
    wx.navigateTo({ url: '/pages/booking/booking?projectId=' + e.currentTarget.dataset.id })
  },

  goProduct(e) {
    wx.navigateTo({ url: '/pages/product/product?productId=' + e.currentTarget.dataset.id })
  },

  goAdmin() {
    wx.navigateTo({ url: '/pages/admin/hub/hub' })
  },

  // 转发给好友：分享店铺首页（朋友圈分享已整体移除，规避单页模式取数失败）
  onShareAppMessage() {
    const hp = this.data.homepage || {}
    return {
      title: hp.logo || '二曜路8号咖啡和清酒',
      path: '/pages/index/index'
    }
  }
})
