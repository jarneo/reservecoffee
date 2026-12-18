// components/pageLoading/pageLoading.js — 全屏首屏加载遮罩
//
// 视觉（2026-09-28 定稿）：主书法「咖啡与清酒」竖排**静态常显、不做动画**；
//   落款「二曜路8号」竖排小字（主书法左侧偏下）**逐字落笔**，播完若仍未就绪 → 循环重播。
//   · 「静态大字」解决加载过快时大字没展示全就进小程序的问题（首帧即完整可见，不依赖时长）。
//   · 循环由纯 CSS（animation ... infinite）实现，JS 不持有任何循环定时器。
//   · 素材为「一图一落款」：hero-{l,d}.png（主书法）+ sig-{l,d}1..5.png（落款逐字切片）。
//
// 设计要点：
// 1) show 默认 **false**：漏接入的页面表现为「没有遮罩」而非「永久白屏」——安全降级。
// 2) 对外不暴露命令式方法（selectComponent 在 onLoad 阶段可能返回 null），全部由 show 属性驱动。
// 3) 支持最小展示时长 minShow，避免数据 50ms 返回时遮罩「闪一下」。
// 4) 素材缺失/损坏 → binderror → inkErr 降级为竖排文字，更换素材无需改任何代码。
// 5) **固定浅色 + 黑墨**（2026-12-18 修正）：底色 = 页面底色 var(--fill-2)，淡出摘除零色差、不闪。
//    此前跟随系统深浅色：深色手机上遮罩纯黑、页面却是浅色，淡出时「黑 → 白」强反差闪；
//    且纯白遮罩 vs #FAFAFA 页面也有轻微亮度跳变。项目页面本身无深色适配，故统一固定浅色。
//    墨色由素材决定：黑墨(*-l*)、白墨(*-d*)；现恒用黑墨。
//
// ⚠️ 关于微信启动页：扫码进入小程序时先出现的是微信自己的启动页（Splash），跟随系统外观且不可设置。
//    本组件不再试图跟随它切黑——跟随反而与浅色页面冲突造成闪烁，统一浅色整体更稳。
Component({
  properties: {
    show:    { type: Boolean, value: false },
    // 是否显示落款「二曜路8号」（管理端/调试可传 false 只留书法）
    sign:    { type: Boolean, value: true },
    minShow: { type: Number,  value: 300 },   // 最小展示时长(ms)，置 0 关闭
    fadeMs:  { type: Number,  value: 420 },   // 淡出时长(ms)：遮罩纯白、页面 #FAFAFA，拉长一点让色差过渡更柔和
    // 层级：默认 1050（> aiFab 999）。AI 页需传 1090（必须 < ai.wxss 的 .pmask 1100）
    zIndex:  { type: Number,  value: 1050 }
    // theme 不由外部传：组件自己探测系统外观（见 attached）
  },

  data: {
    visible: false,
    fading: false,
    inkErr: false,
    theme: 'light',    // 'light' | 'dark'
    inkTone: 'l',      // 'l' 黑墨(浅色) | 'd' 白墨(深色)
    heroSrc: '',       // 主书法整幅（静态）
    signSrcs: [],      // 落款逐字切片，数组顺序 = 落笔顺序
    signChars: ['二', '曜', '路', '8', '号']   // 素材缺失时的文字兜底
  },

  lifetimes: {
    attached() {
      this._timers = []
      this._shownAt = 0
      // 固定浅色 + 黑墨：项目页面无深色适配，遮罩跟随系统切黑会在淡出时造成「黑→白」强反差闪。
      // 不再注册 onThemeChange，主题恒为 light（_readTheme 亦固定返回 light）。
      this._setTheme('light')
    },
    detached() {
      (this._timers || []).forEach(clearTimeout)
      this._timers = []
    }
  },

  observers: {
    show(v) {
      if (v) {
        // 显示：立即上屏并复位状态，清掉上一轮残留（防复用实例时残留 pl-fade）
        this._shownAt = Date.now()
        this._clearTimers()
        // 每次上屏前重探一次：遮罩可能跨越了前后台切换（期间系统外观可能已变）
        this._setTheme(this._readTheme())
        // visible 由 false→true 会重建节点，逐字动画自然从 0 重新起跑，无需手动复位
        this.setData({ visible: true, fading: false, inkErr: false })
        return
      }
      // 隐藏：补足最小展示时长 → 下一帧加 .pl-fade 触发 opacity 过渡 →
      //       由 transitionend 【精确】在过渡真正结束时摘除节点，并配超时兜底防止该事件丢失。
      // 2026-12-18 第二层：原实现用 setTimeout(fade+20) 摘除，与 CSS transition 是两套独立计时，
      // 滴帧/后台切前台时二者错位 → 节点在 opacity 尚未到 0 时被 wx:if 拔掉 = 闪一下。
      if (!this.data.visible || this.data.fading) return
      const min = this.properties.minShow || 0
      const waited = Date.now() - (this._shownAt || 0)
      const wait = Math.max(0, min - waited)
      const fade = this.properties.fadeMs || 0
      this._timers.push(setTimeout(() => {
        // 下一帧再加 class，确保 opacity:1 → 0 的 transition 能生效
        this._timers.push(setTimeout(() => {
          this.setData({ fading: true })
          if (fade <= 0) return this._finishFade()  // 无过渡：transitionend 不会来，直接摘除
          // 兜底：transitionend 丢失/未触发时按 fadeMs 强制摘除，留 80ms 余量
          this._timers.push(setTimeout(() => this._finishFade(), fade + 80))
        }, 20))
      }, wait))
    }
  },

  methods: {
    _clearTimers() {
      (this._timers || []).forEach(clearTimeout)
      this._timers = []
    },
    // 固定返回 light：页面无深色适配，遮罩必须始终浅色+黑墨，避免淡出时「黑→白」跳变。
    // 保留此方法名仅为兼容 show observer 里的重探调用，不再读系统主题。
    _readTheme() {
      return 'light'
    },
    // 应用外观：theme + 墨色 + 素材路径（hero-l 浅色黑墨 / hero-d 深色白墨）
    _setTheme(t) {
      const tone = t === 'dark' ? 'd' : 'l'
      if (t === this.data.theme && tone === this.data.inkTone && this.data.heroSrc) return
      this.setData({
        theme: t,
        inkTone: tone,
        heroSrc: `/assets/logink/hero-${tone}.png`,
        signSrcs: [1, 2, 3, 4, 5].map((n) => `/assets/logink/sig-${tone}${n}.png`)
      })
    },
    // 淡出过渡真正结束才摘除节点：与 CSS transition 完全同步，消除时序错位造成的闪。
    // 只认遮罩自身(opacity)的 transitionend；落款子元素的 transform/opacity 动画冒泡上来要忽略。
    onFadeEnd(e) {
      if (!this.data.fading) return
      if (e && e.currentTarget && e.target !== e.currentTarget) return
      if (e && e.detail && e.detail.propertyName && e.detail.propertyName !== 'opacity') return
      this._finishFade()
    },
    // 摘除节点（幂等）：transitionend 与兜底定时器都可能调用，只执行第一次。
    _finishFade() {
      if (!this.data.fading) return
      this.setData({ visible: false, fading: false })
    },
    // 拦截穿透：遮罩期间不让底层列表滚动 / 元素被误触
    noop() {},
    // 素材缺失或损坏 → 降级到竖排文字占位（换素材时无需改代码）
    onInkErr() {
      if (!this.data.inkErr) this.setData({ inkErr: true })
    }
  }
})
