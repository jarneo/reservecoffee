// 全局隐私授权弹窗组件：UI 壳，逻辑全部委托给 utils/privacy 单例。
// 在 app.json 全局注册 usingComponents，所有页面自动可用；页面 wxml 末尾放 <privacy-gate />。
const privacy = require('../../utils/privacy')

Component({
  // 让 app.wxss 的全局 .btn/.block 等类作用于组件内，保持与项目其他按钮视觉一致
  // （默认 isolated 模式下 app.wxss 的类选择器不会进入组件，按钮会退化成原生样式）
  options: { styleIsolation: 'apply-shared' },
  data: {
    show: false,
    privacyName: '《用户隐私保护指引》'
  },
  lifetimes: {
    attached() {
      this._off = privacy.subscribe(state => this.setData(state))
    },
    detached() {
      if (this._off) { this._off(); this._off = null }
    }
  },
  methods: {
    // 必须在 agreePrivacyAuthorization 的 bind 回调里调用 agree()，
    // 此时 buttonId='agree-btn' 已被点击，基础库的校验才会通过。
    onAgree() { privacy.agree('agree-btn') },
    onDisagree() { privacy.disagree() },
    openContract() { privacy.openContract() },
    noop() {}
  }
})
