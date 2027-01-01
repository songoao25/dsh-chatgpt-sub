// dsh-chatgpt-sub — client half：插件详情页的订阅配置
// 文案全部收在内置多语言字典里，注册进 DSH 的 locale 服务后跟随界面语言。
// 铁律：取文案绝不能让渲染抛错——配置页整块消失过一次，根因就是未在 inject 里声明 locale 就访问
// ctx.locale（cordis 对未声明的服务属性直接抛 cannot get property "locale" without inject）。
const LOCALE_NAMESPACE = 'dsh-chatgpt-sub';
const LOCALES = /*__LOCALES__*/{};
/*__LANGUAGE_RUNTIME__*/
module.exports = {
  // slots：配置页槽位；locale：页面文案跟随宿主（不声明就用不了 ctx.locale）
  inject: ['slots', 'locale'],
  async apply(ctx) {
    // slots 服务等待就绪（最多 18s）
    let slots = ctx.slots || ctx.get('slots');
    for (let i = 0; slots === undefined && i < 60; i++) {
      await new Promise(function (resolve) { window.setTimeout(resolve, 300); });
      slots = ctx.slots || ctx.get('slots');
    }
    if (slots === undefined) {
      console.warn('[dsh-chatgpt-sub] slots 服务未就绪，插件配置页未注册');
      return;
    }

    // RPC 封装（webServer HTTP）
    const PREFIX = '/_dsh/dsh-chatgpt-sub';
    // DSH 0.1.7 desktop host enforces POST for state-changing RPCs, even
    // when the call has no JSON arguments. Keep read-only status polling GET.
    const MUTATING_RPC = { addCodexAccount: true, startCodexOAuth: true, unbindCodex: true, setDefaultAccount: true, renameAccount: true, setAccountDefaultModel: true, retryAccount: true, checkUpdate: true, enterUpdatePage: true, installUpdate: true, runUpdateCheck: true, setUpdateAuto: true, setUpdateSource: true, rollbackUpdate: true, setProxyConfig: true };
    function rpc(method, args) {
      const url = PREFIX + '/' + method;
      const controller = new AbortController();
      const timeout = window.setTimeout(function () { controller.abort(); }, 15000);
      const mutating = Object.hasOwn(MUTATING_RPC, method);
      return fetch(url, {
        method: mutating ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json' },
        body: mutating ? JSON.stringify(args || {}) : undefined,
        signal: controller.signal,
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
          return body;
        });
      }).finally(function () { window.clearTimeout(timeout); });
    }

    // React 由 bundle 的 require('react') 提供（seed 模块，与官方 client 包同机制）
    var React = require('react');
    // 宿主原生组件库（与 dsh-bottom-info-bar 同一来源）。取不到时全部退回插件内的等价实现，
    // 任何成员都不允许以 undefined 的身份进入 React.createElement（那会 React #130 白屏）。
    var PRIMITIVES = null;
    try {
      PRIMITIVES = require('@deepseek-ai/dsh-client-ui-primitives') || null;
    } catch (err) { PRIMITIVES = null; }
    function native(name) {
      if (!PRIMITIVES) return null;
      var member = PRIMITIVES[name];
      return typeof member === 'function' || (member && typeof member === 'object' && member.$$typeof) ? member : null;
    }
    var NativeButton = native('Button');
    // 自动/手动是「二选一」，宿主对应用 SegmentedControl（tablist + 滑动指示块 + 方向键走位）。
    var NativeSegmentedControl = native('SegmentedControl');
    // 下拉选择：浏览器原生 <select> 是操作系统自带的古老控件（灰色直角框 + 系统菜单），
    // 与 DSH 观感脱节，所以优先用宿主原生 Menu（锚点 = 原生 Button，列表 = 原生菜单卡片），
    // 取不到 Menu 才退回 <select>。同样取自兄弟插件（dsh-bottom-info-bar）时区选择的先例。
    var NativeMenu = native('Menu');
    // 破坏性操作确认走宿主原生 RiskConfirmation（勾选后才可点确认的弹窗），
    // 账号解绑取不到时仍用带勾选框的独立弹窗；更新卡保留原有 confirm 兼容路径。
    var NativeRiskConfirmation = native('RiskConfirmation');
    // 结果提示（绑定失败、解绑失败）走宿主原生 Toast，取不到退回 alert。
    var NativeToast = native('Toast');
    // 折叠/下拉箭头取自 primitives；导出名跟着宿主版本变过（Regular/Medium 档位 vs 旧的 14），
    // 都取不到时退回 CSS 画的箭头。绝不把 undefined 交给 React.createElement。
    var NativeChevron = native('IconChevronDownOutlineRegular') || native('IconChevronDownOutlineMedium');
    // h 必须支持多 children（React.createElement 接受可变参数；组件多处传多个子元素）
    function h(tag, props) {
      var args = [tag, props];
      for (var i = 2; i < arguments.length; i++) args.push(arguments[i]);
      return React.createElement.apply(React, args);
    }
    // 同 h，但 children 以数组给出——逐项展开成可变参数，
    // 避免把数组当唯一子节点（那会要求每个元素带 key，且会多套一层隐式 key 警告）。
    function hList(tag, props, children) {
      var args = [tag, props];
      for (var i = 0; i < children.length; i++) {
        if (children[i]) args.push(children[i]);
      }
      return React.createElement.apply(React, args);
    }

    // 文案取值：字典注册进 DSH 的 locale 服务（zh / en 各一份，与 locale/*.json 的 meta 同源），
    // 注册不上就按浏览器语言兜底。整段都包在 try/catch 里——文案取不到是小事，页面渲染挂掉是大事。
    var localeService = null;
    try { localeService = ctx.locale; } catch (err) { localeService = null; }
    if (!localeService && typeof ctx.get === 'function') {
      try { localeService = ctx.get('locale'); } catch (err) { localeService = null; }
    }
    if (localeService && typeof localeService.register === 'function') {
      try {
        var disposeDictionaries = localeService.register(LOCALE_NAMESPACE, LOCALES);
        if (typeof ctx.effect === 'function') ctx.effect(function () { return disposeDictionaries; }, 'dsh-chatgpt-sub: dictionaries');
      } catch (err) { /* 注册失败：退回浏览器语言 */ }
    }
    var languageRuntime = createLanguageRuntime(LOCALE_NAMESPACE, LOCALES, localeService);
    var t = languageRuntime.t;
    if (typeof ctx.effect === 'function') ctx.effect(function () { return function () { languageRuntime.dispose(); }; }, 'dsh-chatgpt-sub: language preference');
    // DSH Go 网页版 / 整页 WebView 岛留下的表面信号。与 dsh-bottom-info-bar 1.47.1 同口径：
    // 普通桌面 DSH 三者皆无 → Go 分支完全不生效，桌面保持原布局与登录路径。
    function dshGoSurfaceEnabled() {
      try {
        if (typeof document === 'undefined' || !document || !document.documentElement) return false;
        var root = document.documentElement;
        if (root.getAttribute('data-dsh-app-layout') !== null) return true;
        if (root.getAttribute('data-dsh-go-island') !== null) return true;
        var island = false;
        try { island = typeof window !== 'undefined' && window && typeof window.DshGoIsland !== 'undefined'; } catch (err) { island = false; }
        if (!island && typeof window !== 'undefined' && window && window.location) island = String(window.location.hash || '').indexOf('dsh-go-island=') !== -1;
        if (island) { try { root.setAttribute('data-dsh-go-island', '1'); } catch (err) {} return true; }
        return false;
      } catch (err) { return false; }
    }
    // 宿主错误：带 code 的按字典中英各一条，没有 code 的用宿主原文兜底。
    function errorText(error) {
      if (!error) return '';
      if (error.code) {
        var key = 'error.' + error.code;
        var localized = t(key, error.params);
        if (localized !== key) return localized;
      }
      return error.message || '';
    }

    // ---------- 样式 ----------
    // 2026-11-13 设计体系迁移：排版基线从「宿主插件详情页的扁平行列表」换成
    // DSH 0.2.2 settings-form 的卡片语法（与 dsh-bottom-info-bar 同步）：
    //   rowCard  { fill/stroke + radius-xl + 12px 14px 内衬 }  → .cgpt-card（每个区块一张卡）
    //   rows     { 列向 gap:8px，无分隔线 }                     → .cgpt-page 的卡间节奏
    //   卡内行   { 8px 圆角 + hover interactive-bg-hover + 120ms ease } → .cgpt-row
    //   折叠     { 右「展开/收起」+ 箭头，grid 0fr→1fr }        → .cgpt-cardDisclosure/.cgpt-collapse
    //   状态徽章 { 软底胶囊 16px/7px/999/currentColor 14%/600 } → .cgpt-pill
    //   字段     { 32px / r12 / bg-layer-1 }                    → .cgpt-language（下拉兜底）
    // 【横向对齐铁律】卡内行的 10px 横向内衬只用于 hover 填充外扩，文字一律用负 margin
    // 压回卡面 14px 内衬线——标题与行文字落在同一缩进线上，不再出现碎节奏。
    // 全部走 --dsw-alias-* 令牌，深色/浅色主题自动跟随。
    function installStyles() {
      var id = 'dsh-chatgpt-sub-page';
      if (document.querySelector('style[data-plugin-css="' + id + '"]') !== null) return;
      var style = document.createElement('style');
      style.dataset.plugin = 'dsh-chatgpt-sub';
      style.dataset.pluginCss = id;
      style.textContent = `
        /* ============================================================================
           2026-11-13 设计体系迁移（DSH 0.2.2 settings-form 卡片语法，与 dsh-bottom-info-bar 同步）：
           原生设置表单已卡片化 —— rowCard { .5px settings-card-stroke / settings-card-fill /
           radius-xl(20px) / 12px 14px 内衬 }，卡与卡之间 gap 8px；卡内行与行、节与节之间
           **没有任何分隔线**，分层只靠留白（节间距 24px）。本页整体迁移到该语法，
           废除全部 .5px 发丝线。度量抽成 --cgpt-* 变量，规则只引用变量。
           【行语法】行是可交互面：8px 圆角 + hover 浅填充（--dsw-alias-interactive-bg-hover，
           过渡 120ms ease）；行自带 10px 横向内衬并用负 margin 抵掉 —— 文字仍压在卡面
           14px 内衬线上，hover 填充层比文字宽出内衬量（文字贴线、填充外扩）。
           【宽度铁律】宿主 .X_2TxG_page > * 已把内容钉在 min(100%, 960px)，本页不得再写 px 级 max-width。 */
        .cgpt-page {
          --cgpt-card-fill: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.05)));
          --cgpt-card-stroke: var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.22)));
          --cgpt-card-radius: var(--dsw-radius-xl, 20px);
          --cgpt-card-pad-block: 12px; --cgpt-card-pad-inline: 14px;
          --cgpt-card-gap: 8px; --cgpt-section-gap: 24px; --cgpt-inner-gap: 12px;
          --cgpt-control-radius: 8px;
          --cgpt-row-pad-block: 8px; --cgpt-row-pad-inline: 10px;
          --cgpt-row-gap: 16px;
          --cgpt-title-size: 14px; --cgpt-title-weight: 500; --cgpt-title-line: 20px;
          --cgpt-desc-size: 13px; --cgpt-desc-line: 18px;
          --cgpt-row-label-size: 13.5px; --cgpt-row-label-weight: 500; --cgpt-row-label-line: 20px;
          --cgpt-row-hint-size: 11.5px; --cgpt-row-hint-line: 16px;
          --cgpt-input-height: 32px; --cgpt-input-radius: var(--dsw-radius-md, 12px); --cgpt-input-pad-inline: 10px;
          --cgpt-input-bg: var(--dsw-alias-bg-layer-1);
          box-sizing: border-box; display: flex; flex-direction: column; gap: var(--cgpt-card-gap);
          width: 100%; max-width: 100%; min-width: 0; color: var(--dsw-alias-label-primary);
        }
        .cgpt-page, .cgpt-page * { box-sizing: border-box; }
        /* 设置卡：表面/描边/圆角/内衬全部取宿主 rowCard 同款 token。卡内不画任何线。 */
        .cgpt-card { display: flex; flex-direction: column; gap: var(--cgpt-inner-gap); width: 100%; max-width: 100%; min-width: 0; border: 0.5px solid var(--cgpt-card-stroke); background: var(--cgpt-card-fill); border-radius: var(--cgpt-card-radius); padding: var(--cgpt-card-pad-block) var(--cgpt-card-pad-inline); }
        /* 一级卡头（静态）：标题 + 一句话说明（说明可以是动态摘要，如已连接账号）。 */
        .cgpt-cardHead { display: flex; flex-direction: column; gap: 0; width: 100%; min-width: 0; }
        .cgpt-cardTitle { margin: 0; font-size: var(--cgpt-title-size); font-weight: var(--cgpt-title-weight); line-height: var(--cgpt-title-line); color: var(--dsw-alias-label-primary); }
        .cgpt-cardDesc { margin: 0; padding-top: 2px; font-size: var(--cgpt-desc-size); line-height: var(--cgpt-desc-line); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
        /* 折叠卡头：左「标题 + 说明」文字块、右「展开/收起」+ 箭头；整块是一个可点击面。
           横向内衬只用于 hover 外扩 —— 文字用负 margin 压回卡面 14px 内衬线（与行同一条铁律）。 */
        .cgpt-cardDisclosure { appearance: none; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: var(--cgpt-row-gap); width: 100%; min-width: 0; margin: 0; margin-inline: calc(-1 * var(--cgpt-row-pad-inline)); padding: var(--cgpt-row-pad-block) var(--cgpt-row-pad-inline); border: 0; border-radius: var(--cgpt-control-radius); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color 120ms ease; }
        .cgpt-cardDisclosure:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.06)); }
        .cgpt-cardDisclosure:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
        .cgpt-cardDisclosureText { display: flex; flex-direction: column; gap: 0; min-width: 0; }
        .cgpt-cardAction { display: inline-flex; align-items: center; gap: 4px; flex: none; color: var(--dsw-alias-label-secondary); font-size: 13px; font-weight: 500; line-height: 20px; white-space: nowrap; }
        .cgpt-cardDisclosure:hover .cgpt-cardAction { color: var(--dsw-alias-label-primary); }
        /* 折叠体：grid-template-rows 0fr→1fr 参与过渡（高度本身在动），保持挂载不卸载；
           收合态三件套：0fr（无高度）+ opacity（淡出）+ visibility（不可见且不可聚焦）。 */
        .cgpt-collapse { display: grid; grid-template-rows: 0fr; width: 100%; min-width: 0; overflow: hidden; opacity: 0; visibility: hidden; contain: layout paint; transition: grid-template-rows 150ms cubic-bezier(0.4, 0, 0.2, 1), opacity 120ms ease, visibility 0s linear 150ms; }
        .cgpt-collapse--expanded { grid-template-rows: 1fr; opacity: 1; visibility: visible; transition: grid-template-rows 150ms cubic-bezier(0.4, 0, 0.2, 1), opacity 120ms ease 30ms, visibility 0s linear 0s; }
        .cgpt-collapseInner { min-width: 0; min-height: 0; overflow: visible; }
        /* 卡内正文：节与节之间只靠留白（24px），节内行组没有任何分隔线。 */
        .cgpt-body { display: flex; flex-direction: column; gap: var(--cgpt-section-gap); width: 100%; min-width: 0; }
        .cgpt-rows { display: flex; flex-direction: column; gap: 0; width: 100%; min-width: 0; }
        /* 行 = 设置卡内的标准行：左「标题 + 说明」两行堆叠（文字块 flex:1）、右控件垂直居中
           右对齐；行间只有行自带的 8px 纵向留白（相邻两行 = 16px 呼吸）。 */
        .cgpt-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cgpt-row-gap); width: 100%; min-width: 0; margin: 0; margin-inline: calc(-1 * var(--cgpt-row-pad-inline)); padding: var(--cgpt-row-pad-block) var(--cgpt-row-pad-inline); border: 0; border-radius: var(--cgpt-control-radius); transition: background-color 120ms ease; }
        .cgpt-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.06)); }
        .cgpt-rowText { display: flex; flex-direction: column; flex: 1; gap: 2px; min-width: 0; }
        .cgpt-rowTitle { display: flex; align-items: center; gap: 6px; font-size: var(--cgpt-row-label-size); font-weight: var(--cgpt-row-label-weight); line-height: var(--cgpt-row-label-line); color: var(--dsw-alias-label-primary); }
        .cgpt-rowDesc { margin: 0; font-size: var(--cgpt-row-hint-size); line-height: var(--cgpt-row-hint-line); color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
        .cgpt-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
        /* 状态徽章（已连接 / 需要注意 / 待重启 / 更新失败）：软底胶囊 —— 底色由文字色派生
           （color-mix currentColor 14%），换色只改 color 一处；16px 高与行文字基线对齐。
           禁止实色底与描边色块。 */
        .cgpt-pill { display: inline-flex; align-items: center; flex: none; height: 16px; padding: 0 7px; border: 0; border-radius: 999px; background: color-mix(in srgb, currentColor 14%, transparent); color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; }
        .cgpt-pill--success { color: var(--dsw-alias-state-success-primary, #087f5b); }
        .cgpt-pill--danger { color: var(--dsw-alias-state-error-primary, #d92d20); }
        /* 按钮兜底几何 = 宿主 primitives Button.module.css 的 .sm + .outline（原生路径不生效）。
           走原生时只额外加 .cgpt-btn--danger（宿主没有 danger 变体），绝不叠兜底几何。 */
        .cgpt-btn { appearance: none; font: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; border: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary); background: transparent; border-radius: var(--dsw-radius-sm, 8px); padding: 0 10px; font-size: 12px; font-weight: 400; line-height: 18px; transition: background-color 120ms ease, border-color 120ms ease; }
        .cgpt-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08)); }
        .cgpt-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        /* 危险按钮配色照原生 .X_2TxG_danger：错误色文字 + 30% 错误色描边 + 8% 错误色 hover 底。 */
        .cgpt-btn--danger { color: var(--dsw-alias-state-error-primary, #d92d20); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 30%, transparent); }
        .cgpt-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 8%, transparent); }
        /* 语言选择器：宿主原生 Menu 弹层（锚点 = 原生 outline 按钮）。下面这几条只做布局，
           外观（边框/圆角/hover/焦点/禁用）全部由宿主 Button 维护。 */
        .cgpt-selectTrigger { max-width: 100%; }
        .cgpt-selectTrigger--open { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08)); }
        .cgpt-selectLabel { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
        .cgpt-selectValue { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .cgpt-selectChevron { flex: none; color: var(--dsw-alias-label-tertiary); }
        .cgpt-selectChevronGlyph { flex: none; width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent; border-top: 5px solid currentColor; color: var(--dsw-alias-label-tertiary); }
        /* 兜底（宿主没有 Menu 时）：浏览器 <select>，度量照宿主 0.2.2 settings-form fields.module.css
           的 .input —— 32px / r12 / bg-layer-1；同一页所有下拉/输入框尺寸一致、右缘对齐。 */
        .cgpt-language { max-width: 100%; min-width: 0; height: var(--cgpt-input-height); padding: 0 var(--cgpt-input-pad-inline); font: inherit; font-size: 14px; line-height: 1.5; color: var(--dsw-alias-label-primary); background: var(--cgpt-input-bg); border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--cgpt-input-radius); }
        .cgpt-language:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
        .cgpt-input { min-width: 0; height: var(--cgpt-input-height); padding: 0 var(--cgpt-input-pad-inline); font: inherit; font-size: 14px; line-height: 1.5; color: var(--dsw-alias-label-primary); background: var(--cgpt-input-bg); border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--cgpt-input-radius); }
        .cgpt-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
        .cgpt-input::placeholder { color: var(--dsw-alias-label-tertiary); }
        .cgpt-input--host { width: 168px; max-width: 100%; }
        .cgpt-input--port { width: 96px; }
        /* disclosure 箭头：宿主图标展开态旋转 SVG 本身；两边都取不到时退回 CSS 画的箭头。
           绝不把 undefined 交给 React.createElement。 */
        .cgpt-chevron { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; color: currentColor; pointer-events: none; }
        .cgpt-chevronIcon { display: block; width: 14px; height: 14px; transform-box: fill-box; transform-origin: center; transition: transform 160ms cubic-bezier(0.32, 0.72, 0, 1); }
        .cgpt-chevronIcon--expanded { transform: rotate(180deg); }
        .cgpt-chevronGlyph { display: block; width: 6px; height: 6px; margin-top: -3px; border-right: 1.6px solid currentColor; border-bottom: 1.6px solid currentColor; transform: rotate(45deg); transition: transform 160ms cubic-bezier(0.32, 0.72, 0, 1); }
        .cgpt-chevron[data-expanded="true"] .cgpt-chevronGlyph { transform: rotate(225deg); }
        /* 错误/提示：错误照原生 failure/reason 形态（行内 flex + 错误色 + 可任意换行）。 */
        .cgpt-alert { width: 100%; min-width: 0; margin: 0; font-size: 12px; line-height: 18px; }
        .cgpt-alert--error { display: flex; align-items: center; gap: 10px; color: var(--dsw-alias-state-error-primary, #d92d20); overflow-wrap: anywhere; white-space: pre-wrap; }
        .cgpt-alertText { flex: 1 1 auto; min-width: 0; }
        /* 页面级事实（隐私说明）：以安静的小字跟随账号卡，不独立成区块。 */
        .cgpt-note { width: 100%; margin: 0; padding: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
        .cgpt-loading { margin: 0; padding: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
        /* 更新方式兜底（宿主没有 SegmentedControl 时退回两个 role=radio 按钮）。 */
        .cgpt-mode { display: flex; flex-wrap: wrap; gap: 4px; }
        .cgpt-mode .cgpt-btn[aria-checked="true"] { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08)); border-color: var(--dsw-alias-brand-primary); }
        .cgpt-accountToolbar { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 16px; min-width: 0; }
        .cgpt-accountToolbar > .cgpt-cardHead { flex: 1 1 180px; width: auto; }
        .cgpt-accountToolbar > button { flex: none; }
        .cgpt-overview { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0; }
        .cgpt-stat { min-width: 0; padding: 10px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,.08)); }
        .cgpt-stat dt { color: var(--dsw-alias-label-secondary, inherit); font-size: 12px; overflow-wrap: anywhere; }
        .cgpt-stat dd { margin: 4px 0 0; font-size: 22px; font-weight: 600; }
        .cgpt-accountGrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 310px), 1fr)); gap: 8px; min-width: 0; }
        .cgpt-account { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 14px; border: .5px solid var(--cgpt-card-stroke); border-radius: 14px; background: var(--dsw-alias-bg-layer-1, transparent); overflow-wrap: anywhere; }
        .cgpt-accountHead, .cgpt-accountBadges, .cgpt-accountActions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
        .cgpt-accountName { flex: 1; margin: 0; min-width: 0; font-size: 14px; font-weight: 600; }
        .cgpt-accountMeta { margin: 0; display: flex; flex-direction: column; gap: 6px; color: var(--dsw-alias-label-secondary, inherit); font-size: 12px; }
        .cgpt-accountMeta > div { display: flex; flex-wrap: wrap; gap: 4px 8px; }
        .cgpt-accountMeta dt { font-weight: 500; }
        .cgpt-accountMeta dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
        .cgpt-accountModel { display: flex; flex-direction: column; gap: 6px; margin-top: auto; min-width: 0; font-size: 12px; }
        .cgpt-accountModel select { width: 100%; }
        .cgpt-accountActions { margin-top: 2px; }
        .cgpt-modalBackdrop { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 16px; background: rgba(0,0,0,.48); }
        .cgpt-dialog { width: min(100%, 440px); max-height: 85dvh; overflow: auto; display: flex; flex-direction: column; gap: 16px; padding: 22px; border-radius: 18px; border: .5px solid var(--cgpt-card-stroke); color: var(--dsw-alias-label-primary, CanvasText); background: var(--dsw-alias-bg-layer-2, Canvas); box-shadow: 0 12px 50px rgba(0,0,0,.24); }
        .cgpt-dialog h3, .cgpt-dialog p { margin: 0; overflow-wrap: anywhere; }
        .cgpt-dialog label { display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
        .cgpt-dialog .cgpt-ack { flex-direction: row; align-items: flex-start; }
        .cgpt-ack input { flex: none; margin-top: 3px; accent-color: var(--dsw-alias-state-business-primary, Highlight); }
        .cgpt-dialogActions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
        .cgpt-page input, .cgpt-page select { color-scheme: light dark; }
        .cgpt-page :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, Highlight); outline-offset: 2px; }
        @media (max-width: 600px) { .cgpt-row { align-items: flex-start; } .cgpt-controls { justify-content: flex-start; margin-left: 0; } .cgpt-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 360px) { .cgpt-accountActions > * { flex: 1 1 auto; } .cgpt-dialog { padding: 16px; } }
        @media (prefers-reduced-motion: reduce) { .cgpt-btn, .cgpt-row, .cgpt-cardDisclosure, .cgpt-collapse, .cgpt-chevronIcon, .cgpt-chevronGlyph { transition: none; } }
        /* ---------- DSH Go 皮肤层：与 dsh-bottom-info-bar 1.47.1 同口径的 tokens 与安全区 ----------
           门控：:root[data-dsh-app-layout]（Go 网页版）或 :root[data-dsh-go-island]（整页岛）。
           普通桌面两个属性都不存在 → 下面所有规则不生效，桌面布局与登录路径保持不变。 */
        :root[data-dsh-app-layout], :root[data-dsh-go-island] {
          --dshgo-accent: #4B67B4; --dshgo-accent-soft: #DEE8FF; --dshgo-danger: #A54743; --dshgo-success: #1F7A5C;
          --dshgo-bg-1: #F1F4FB; --dshgo-bg-2: #FAFBFE; --dshgo-surface: #FBFCFF; --dshgo-surface-low: #F6F9FE;
          --dshgo-ink: #1E232E; --dshgo-label: #4F5562; --dshgo-muted: #646974; --dshgo-ghost: #A1A5AC;
          --dshgo-line: rgba(30, 35, 46, 0.07);
          --dshgo-card: rgba(255, 255, 255, 0.62); --dshgo-card-rim: rgba(255, 255, 255, 0.70);
          --dshgo-card-bg: #FFFFFF; --dshgo-card-shadow: 0 1px 2px rgba(16, 24, 40, 0.05), 0 10px 24px -16px rgba(16, 24, 40, 0.26);
          --dshgo-hairline: 0.5px; --dshgo-radius-card: 20px; --dshgo-radius-control: 14px;
          --dshgo-config-page-x: 20px; --dshgo-group-gap: 24px;
          --dshgo-control-h: 44px; --dshgo-row-h: 56px; --dshgo-safe-bottom: var(--dsh-app-inset-bottom, env(safe-area-inset-bottom, 0px));
        }
        :root[data-dsh-app-layout] body[data-ds-dark-theme], :root[data-dsh-go-island] body[data-ds-dark-theme] {
          --dshgo-accent: #97B1F0; --dshgo-accent-soft: #2E3C5F; --dshgo-danger: #E69089; --dshgo-success: #7CC4A0;
          --dshgo-bg-1: #1D222C; --dshgo-bg-2: #171920; --dshgo-surface: #232730; --dshgo-surface-low: #232730;
          --dshgo-ink: #E6E9F0; --dshgo-label: #B6BBC5; --dshgo-muted: #9A9EA9; --dshgo-ghost: #656971;
          --dshgo-line: rgba(230, 233, 240, 0.08);
          --dshgo-card: rgba(255, 255, 255, 0.05); --dshgo-card-rim: rgba(255, 255, 255, 0);
          --dshgo-card-bg: #232730; --dshgo-card-shadow: none;
        }
        :root[data-dsh-app-layout] .cgpt-page, :root[data-dsh-go-island] .cgpt-page {
          --cgpt-card-fill: var(--dshgo-card); --cgpt-card-stroke: var(--dshgo-line);
          --cgpt-card-radius: var(--dshgo-radius-card, 20px);
          --cgpt-card-pad-block: 16px; --cgpt-card-pad-inline: 16px;
          --cgpt-card-gap: 8px; --cgpt-section-gap: 20px; --cgpt-inner-gap: 10px;
          --cgpt-title-size: 17px; --cgpt-title-line: 24px; --cgpt-desc-size: 13px; --cgpt-desc-line: 19px;
          --cgpt-row-label-size: 15px; --cgpt-row-label-line: 22px; --cgpt-row-hint-size: 13px; --cgpt-row-hint-line: 19px;
          --cgpt-input-height: 44px;
          --dsw-alias-label-primary: var(--dshgo-ink); --dsw-alias-label-secondary: var(--dshgo-label); --dsw-alias-label-tertiary: var(--dshgo-muted);
          --dsw-alias-border-l3: var(--dshgo-line); --dsw-alias-border-l4: var(--dshgo-line);
          --dsw-alias-interactive-bg-hover: color-mix(in srgb, var(--dshgo-ink) 6%, transparent);
          --dsw-alias-settings-card-fill: var(--dshgo-card); --dsw-alias-settings-card-stroke: var(--dshgo-line);
          --dsw-alias-bg-layer-1: var(--dshgo-surface-low); --dsw-alias-bg-layer-2: var(--dshgo-card-bg);
          --dsw-alias-state-business-primary: var(--dshgo-accent); --dsw-alias-brand-primary: var(--dshgo-accent);
          --dsw-alias-state-error-primary: var(--dshgo-danger); --dsw-alias-state-success-primary: var(--dshgo-success);
          --dsw-radius-xl: var(--dshgo-radius-card, 20px); --dsw-radius-md: 12px; --dsw-radius-sm: 10px;
          box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; margin: 0 auto;
          padding: 16px var(--dshgo-config-page-x, 20px) calc(24px + var(--dshgo-safe-bottom, 0px));
          gap: var(--dshgo-group-gap, 24px); border-radius: 0; overflow-x: clip;
          background: linear-gradient(180deg, var(--dshgo-bg-1), var(--dshgo-bg-2)); color: var(--dshgo-ink);
        }
        :root[data-dsh-app-layout] .cgpt-card, :root[data-dsh-go-island] .cgpt-card { border: var(--dshgo-hairline, 0.5px) solid var(--dshgo-line); border-radius: var(--dshgo-radius-card, 20px); background: var(--dshgo-card); box-shadow: inset 0 0 0 0.5px var(--dshgo-card-rim); padding: 12px 16px; }
        :root[data-dsh-app-layout] .cgpt-btn, :root[data-dsh-go-island] .cgpt-btn { min-height: var(--dshgo-control-h, 44px); height: auto; padding: 0 14px; border-radius: var(--dshgo-radius-control, 14px); font-size: 14px; font-weight: 600; }
        :root[data-dsh-app-layout] .cgpt-cardDisclosure, :root[data-dsh-go-island] .cgpt-cardDisclosure { min-height: var(--dshgo-row-h, 56px); }
        :root[data-dsh-app-layout] .cgpt-row, :root[data-dsh-go-island] .cgpt-row { min-height: var(--dshgo-row-h, 56px); align-items: center; gap: 12px; padding: 10px; border-radius: 12px; }
        :root[data-dsh-app-layout] .cgpt-accountToolbar > button, :root[data-dsh-go-island] .cgpt-accountToolbar > button { flex: none; }
        :root[data-dsh-app-layout] .cgpt-overview, :root[data-dsh-go-island] .cgpt-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        :root[data-dsh-app-layout] .cgpt-accountGrid, :root[data-dsh-go-island] .cgpt-accountGrid { grid-template-columns: minmax(0, 1fr); }
        :root[data-dsh-app-layout] .cgpt-account, :root[data-dsh-go-island] .cgpt-account { padding: 16px; border-radius: 16px; background: var(--dshgo-card); }
        :root[data-dsh-app-layout] .cgpt-accountActions > *, :root[data-dsh-go-island] .cgpt-accountActions > * { min-height: var(--dshgo-control-h, 44px); flex: 1 1 auto; }
        :root[data-dsh-app-layout] .cgpt-language, :root[data-dsh-app-layout] .cgpt-input, :root[data-dsh-go-island] .cgpt-language, :root[data-dsh-go-island] .cgpt-input { min-height: 44px; height: auto; font-size: 15px; border-radius: 12px; }
        :root[data-dsh-app-layout] .cgpt-dialog, :root[data-dsh-go-island] .cgpt-dialog { width: 100%; max-width: 100%; max-height: calc(100dvh - 32px - var(--dshgo-safe-bottom, 0px)); border-radius: 24px; padding-bottom: calc(20px + var(--dshgo-safe-bottom, 0px)); }
        :root[data-dsh-app-layout] .cgpt-modalBackdrop, :root[data-dsh-go-island] .cgpt-modalBackdrop { align-items: end; padding: 16px 12px calc(16px + var(--dshgo-safe-bottom, 0px)); }
        :root[data-dsh-app-layout] .cgpt-alert--go, :root[data-dsh-go-island] .cgpt-alert--go { display: block; width: 100%; margin: 0; padding: 10px 12px; border-radius: 12px; background: var(--dshgo-accent-soft); color: var(--dshgo-ink); font-size: 13px; line-height: 19px; overflow-wrap: anywhere; }
        @media (max-width: 360px) {
          :root[data-dsh-app-layout] .cgpt-page, :root[data-dsh-go-island] .cgpt-page { padding-left: 12px; padding-right: 12px; }
          :root[data-dsh-app-layout] .cgpt-card, :root[data-dsh-go-island] .cgpt-card { padding-left: 12px; padding-right: 12px; }
          :root[data-dsh-app-layout] .cgpt-row, :root[data-dsh-go-island] .cgpt-row { gap: 8px; }
        }
        @media (min-width: 600px) {
          :root[data-dsh-app-layout] .cgpt-page, :root[data-dsh-go-island] .cgpt-page { max-width: 720px; padding-top: 24px; padding-bottom: calc(40px + var(--dshgo-safe-bottom, 0px)); }
        }
      `;
      document.head.appendChild(style);
    }
    installStyles();

    // 按钮：优先宿主原生 Button（.sm + .outline，与插件详情页的「卸载」同一套几何）。
    // 【不覆盖原生几何】走原生时只额外加 .cgpt-btn--danger（宿主没有 danger 变体），
    // 绝不把 .cgpt-btn 的兜底几何叠到原生按钮上——那会用 border-radius 14px 顶掉
    // Button.module.css .sm 的 var(--dsw-radius-sm) 8px，同一页里两种圆角。
    function cgptButton(props) {
      var danger = props.className ? props.className : '';
      if (NativeButton) {
        return h(NativeButton, {
          type: 'button',
          variant: props.variant || 'outline',
          size: 'sm',
          className: danger || undefined,
          role: props.role,
          'aria-checked': props.checked,
          'aria-label': props.ariaLabel,
          title: props.title,
          disabled: props.disabled,
          onClick: props.onClick,
          key: props.key,
        }, props.children);
      }
      return h('button', {
        type: 'button',
        className: ('cgpt-btn' + (danger ? ' ' + danger : '')),
        role: props.role,
        'aria-checked': props.checked,
        'aria-label': props.ariaLabel,
        title: props.title,
        disabled: props.disabled,
        onClick: props.onClick,
        key: props.key,
      }, props.children);
    }

    // 状态徽章：软底胶囊（DSH 0.2.2 状态徽章语法，2026-11-13 与 dsh-bottom-info-bar 同步）。
    // 底色由文字色派生（color-mix currentColor 14%）：tone 只改 color 一处，明暗主题
    // 都不引入新的前景/背景配对。不再走宿主 Tag —— 它的 500 字重 / 10% 底 / 非 16px 高
    // 与本页状态徽章规范不同（规范钦定 600 字重、16px 高、14% 底）。
    function cgptPill(props) {
      return h('span', {
        className: 'cgpt-pill cgpt-pill--' + props.tone,
        key: props.key,
      }, props.children);
    }

    // 折叠卡头的箭头：宿主原生下箭头优先（展开态旋转 SVG 本身，跨宿主版本仍是上下方向）；
    // 导出名跟着宿主版本变过（Regular/Medium 档位 vs 旧的 14），都取不到时退回 CSS 画的箭头。
    // 绝不把 undefined 交给 React.createElement（React #130 整块白屏的教训）。
    function cgptChevron(props) {
      var glyph = NativeChevron
        ? h(NativeChevron, { size: 14, className: 'cgpt-chevronIcon' + (props.expanded ? ' cgpt-chevronIcon--expanded' : '') })
        : h('span', { className: 'cgpt-chevronGlyph', 'aria-hidden': 'true' });
      return h('span', {
        className: 'cgpt-chevron',
        'data-expanded': props.expanded ? 'true' : 'false',
        'aria-hidden': 'true',
      }, glyph);
    }

    // 二选一控件：宿主原生 SegmentedControl；取不到就退回一组 role=radio 的按钮
    // （兜底路径同样受 .cgpt-mode 约束，交互语义保持「选中项 = aria-checked=true」）。
    function cgptMode(props) {
      if (NativeSegmentedControl) {
        return h(NativeSegmentedControl, {
          id: props.id,
          value: props.value,
          options: props.options,
          onChange: props.onChange,
          label: props.label,
          disabled: props.disabled,
          key: props.key,
        });
      }
      return hList('div', { className: 'cgpt-mode', role: 'radiogroup', 'aria-label': props.label, key: props.key }, props.options.map(function (option) {
          return cgptButton({
            key: option.value,
            role: 'radio',
            checked: option.value === props.value,
            disabled: props.disabled,
            onClick: function () { props.onChange(option.value); },
            children: option.label,
          });
        }));
    }

    // 下拉选择：宿主原生 Menu 弹层（锚点 = 原生 outline 按钮，列表 = 原生菜单卡片）。
    // 取不到 Menu 时才退回浏览器 <select>——那是操作系统自带控件，只是可用性兜底，不是设计目标。
    function cgptSelect(props) {
      var openPair = React.useState(false), open = openPair[0], setOpen = openPair[1];
      if (!NativeMenu) {
        return h('select', {
          id: props.id,
          className: 'cgpt-language',
          value: props.value,
          'aria-label': props.label,
          disabled: props.disabled,
          onChange: function (event) { if (!props.disabled) props.onChange(event.target.value); },
          key: props.key,
        }, props.options.map(function (option) {
          return h('option', { key: option.value, value: option.value }, option.label);
        }));
      }
      var current = null;
      for (var i = 0; i < props.options.length; i++) {
        if (props.options[i].value === props.value) current = props.options[i];
      }
      var trigger = cgptButton({
        variant: 'outline',
        className: 'cgpt-selectTrigger' + (open ? ' cgpt-selectTrigger--open' : ''),
        ariaLabel: props.label,
        title: props.label,
        disabled: props.disabled,
        onClick: function () { if (!props.disabled) setOpen(!open); },
        children: hList('span', { className: 'cgpt-selectLabel' }, [
          h('span', { className: 'cgpt-selectValue', key: 'v' }, current ? current.label : props.value),
          NativeChevron
            ? h(NativeChevron, { key: 'c', size: 14, className: 'cgpt-selectChevron' })
            : h('span', { key: 'c', className: 'cgpt-selectChevronGlyph', 'aria-hidden': 'true' }),
        ]),
      });
      return h(NativeMenu, {
        open: open,
        anchor: trigger,
        items: props.options.map(function (option) { return { id: option.value, label: option.label }; }),
        selectedId: props.value,
        onSelect: function (id) { setOpen(false); if (!props.disabled) props.onChange(id); },
        onClose: function () { setOpen(false); },
        align: 'start',
        portal: true,
        className: 'cgpt-select',
        key: props.key,
      });
    }

    function SubscriptionUpdates() {
      var statePair = React.useState(null), state = statePair[0], setState = statePair[1];
      var phasePair = React.useState(null), phase = phasePair[0], setPhase = phasePair[1];
      var errorPair = React.useState(null), error = errorPair[0], setError = errorPair[1];
      var active = React.useRef(false);
      var busy = React.useRef(false);
      var requestSequence = React.useRef(0);
      function load() {
        var sequence = ++requestSequence.current;
        return rpc('getUpdateState').then(function (result) {
          if (active.current && sequence === requestSequence.current) { setState(result); setError(null); }
          return result;
        }).catch(function () {
          if (active.current && sequence === requestSequence.current) setError('ui.updateHostOutdated');
          return null;
        });
      }
      React.useEffect(function () {
        active.current = true;
        rpc('enterUpdatePage').catch(function () {});
        load();
        var timer = setInterval(function () { if (!busy.current) load(); }, 15000);
        return function () { active.current = false; clearInterval(timer); };
      }, []);
      function action(method, args, nextPhase) {
        if (!active.current || busy.current) return Promise.resolve(null);
        requestSequence.current++;
        busy.current = true; setPhase(nextPhase); setError(null);
        return rpc(method, args).then(function (result) {
          if (active.current) {
            setState(result);
            if (result.rollback && result.rollback.restored !== true) setError('ui.updateRollbackFailed');
          }
          return result;
        }).catch(function () {
          if (active.current) setError('ui.updateFailed');
          return null;
        }).finally(function () { busy.current = false; if (active.current) setPhase(null); });
      }
      var pendingPair = React.useState(null), pendingInstall = pendingPair[0], setPendingInstall = pendingPair[1];
      var ackPair = React.useState(false), installAck = ackPair[0], setInstallAck = ackPair[1];
      function runInstall(version, force) {
        return action('installUpdate', force ? { force: true } : null, 'install');
      }
      // 安装前确认：宿主有原生 RiskConfirmation 就弹原生弹窗（勾选后才能点确认），
      // 取不到才退回 window.confirm——两条路径都保证「不确认不安装」。
      function confirmInstall(version, force) {
        if (typeof version !== 'string' || version.length === 0) return false;
        if (NativeRiskConfirmation) { setInstallAck(false); setPendingInstall({ version: version, force: !!force }); return false; }
        if (!confirm(t('ui.updateConfirm', { version: version }))) return false;
        runInstall(version, force);
        return true;
      }
      function check() {
        action('checkUpdate', null, 'check').then(function (result) {
          if (active.current && result && result.available && !result.pendingRestart && result.holdVersion !== result.latest) {
            confirmInstall(result.latest, false);
          }
        });
      }
      // 重启方向：优先认 host 给的三分类 restartKind（'update' / 'rollback' / 'downgrade'）。
      // 宿主还是旧版时（包文件已替换、DSH 没重启 —— 正是这块最常出问题的窗口）没有这个字段，
      // 就用回滚记录现场判一次：只做字符串相等，不做版本比较（版本比较的唯一出口在 host）。
      // 拿不到「用户点过回滚」的凭据就只能中性陈述，绝不替用户编一个他没做过的动作。
      function cgptRestartKind(state) {
        if (!state) return null;
        if (state.restartKind === 'update' || state.restartKind === 'rollback' || state.restartKind === 'downgrade') return state.restartKind;
        if (state.restartDirection === 'update') return 'update';
        if (state.restartDirection !== 'rollback') return null;
        return typeof state.holdVersion === 'string' && state.holdVersion.length > 0 && state.holdVersion === state.runningVersion
          ? 'rollback' : 'downgrade';
      }
      var content = [];
      // 行 = 宿主 .rowLine/.rowMain 的等价结构：左侧「标题 + 说明」文字列（flex:1）、右侧控件。
      // descriptionNodes 用于分段控件那种「说明就是 tabpanel」的行——说明仍留在文字列里，
      // 不另起一行，也不留悬空的 aria-controls。
      function row(key, title, description, controls, descriptionNodes) {
        return h('div', { className: 'cgpt-row', key: key },
          hList('div', { className: 'cgpt-rowText' }, [
            title ? h('div', { className: 'cgpt-rowTitle' }, title) : null,
            descriptionNodes || (description ? h('div', { className: 'cgpt-rowDesc' }, description) : null),
          ]),
          controls ? hList('div', { className: 'cgpt-controls' }, controls) : null);
      }
      var shown = function (version) { return version || t('ui.versionUnknown'); };
      // 折叠状态：更新卡是 disclosure —— 卡头右侧「展开/收起」+ 箭头，grid 动画过渡；默认展开。
      var openState = React.useState(true), open = openState[0], setOpen = openState[1];
      if (state) {
        var latest = state.latest;
        var held = state.holdVersion && state.holdVersion === latest;
        // 双通道 / 宿主托管状态（host 侧从 update-kit 的 route + install-owner 得出）：
        //   officialActive：用户显式切到 DSH 官方更新页 → 只读；
        //   hostAutoMode：默认来源，registry 安装由本插件调度宿主 updateBundle → 只读；
        //   hostGitMode：固定 commit Git 由 DSH 插件页手动更新 → 只读；
        //   其余才是本插件自更新（仍受 install-owner 闸门约束）。
        var managedByHost = state.managedByHost === true;
        // 「包管理器固定」只说明本插件自更新不能落盘。DSH 托管安装（managedByHost）的
        // profile 精确版本是 DSH 的正常写法，更新由 DSH 的 updateBundle 完成，不能拿它当
        // 不能自动更新的理由，否则页面会把全自动更新说成只提示不覆盖（互相矛盾）。
        var managed = !managedByHost && state.installOwner && state.installOwner.selfUpdateAllowed === false;
        var managedSpec = managed && state.installOwner.spec ? state.installOwner.spec : '';
        var officialAvailable = managedByHost;
        var officialActive = officialAvailable && state.updateSource === 'official';
        var hostAutoMode = officialAvailable && !officialActive && state.hostAuto === true;
        var hostGitMode = officialAvailable && !officialActive && state.hostManagedGit === true;
        var hostReadOnly = officialActive || hostAutoMode || hostGitMode;
        var sourceDesc = officialActive
          ? t('ui.updateSourceOfficialShort')
          : officialAvailable ? t('ui.updateSourceDesc')
            : managed ? t('ui.updateSourcePinned', { spec: managedSpec })
              : state.disabled ? t('ui.updateSourceLocal') : t('ui.updateSourceUnavailable');
        var sourceRow = h('div', { className: 'cgpt-row', key: 'source' },
          hList('div', { className: 'cgpt-rowText' }, [
            h('div', { className: 'cgpt-rowTitle' }, t('ui.updateSourceTitle')),
            h('div', { className: 'cgpt-rowDesc' }, sourceDesc),
          ]),
          officialAvailable ? hList('div', { className: 'cgpt-controls' }, [
            cgptMode({
              key: 'sources',
              id: 'cgpt-update-source',
              label: t('ui.updateSourceTitle'),
              value: officialActive ? 'official' : 'self',
              disabled: !!phase,
              options: [
                { value: 'self', label: t('ui.updateSourceSelf') },
                { value: 'official', label: t('ui.updateSourceOfficial') },
              ],
              onChange: function (source) {
                var next = source === 'official' ? 'official' : 'self';
                if ((next === 'official') === officialActive) return;
                action('setUpdateSource', { source: next }, 'source');
              },
            }),
          ]) : null);
        // 方向由 host 判定（见 updateStatePayload）：update = 磁盘已是新版待重启；rollback = 用户点过回滚、
        // 磁盘比运行版本旧；downgrade = 磁盘比运行版本旧，但不是用户回滚的（插件被外部装成了旧版）。
        // 三者都只有重启才生效，但说法必须分开：把外部降级说成「已回滚」既冤枉用户又让人看不懂。
        var restartKind = cgptRestartKind(state);
        // 卡头摘要 = 状态结论一句话（一级卡头的说明位），正文只补事实与动作，不再重复结论。
        var summary = t(latest ? 'ui.updateUpToDate' : 'ui.updateErrorCheckFailed');
        if (officialActive) summary = t('ui.updateSourceOfficialActive');
        else if (hostGitMode) summary = t('ui.updateHostGitTitle');
        else if (hostAutoMode) {
          if (state.disabled) summary = t('ui.updateDisabled');
          else if (phase === 'install') summary = t('ui.updateInstalling', { version: shown(latest) });
          else if (restartKind === 'update') summary = t('ui.updatePendingRestart', { version: shown(state.diskVersion) });
          else if (restartKind === 'rollback') summary = t('ui.updateRolledBack', { version: shown(state.diskVersion) });
          else if (restartKind === 'downgrade') summary = t('ui.updateDowngradePending', { version: shown(state.diskVersion), running: shown(state.runningVersion) });
          else if (state.lastError) summary = t('ui.updateFailed');
          else if (state.available && latest) summary = t('ui.updateAutoPending', { version: latest });
          else if (!latest) summary = t('ui.updateErrorCheckFailed');
          else summary = t('ui.updateUpToDate');
        } else if (state.disabled) summary = t('ui.updateDisabled');
        else if (phase === 'install') summary = t('ui.updateInstalling', { version: shown(latest) });
        else if (restartKind === 'update') summary = t('ui.updatePendingRestart', { version: shown(state.diskVersion) });
        else if (restartKind === 'rollback') summary = t('ui.updateRolledBack', { version: shown(state.diskVersion) });
        else if (restartKind === 'downgrade') summary = t('ui.updateDowngradePending', { version: shown(state.diskVersion), running: shown(state.runningVersion) });
        else if (state.lastError) summary = t('ui.updateFailed');
        else if (held) summary = t('ui.updateHeld', { version: state.holdVersion });
        else if (managed && latest) summary = t('ui.updateManagedByPackageManager', { spec: managedSpec });
        else if (state.available && latest) summary = t('ui.updateAvailableNow', { version: latest });
        var facts = [t('ui.versionRunning', { version: shown(state.runningVersion) }), t('ui.versionLatest', { version: shown(latest) })];
        if (state.lastCheckAt) {
          var minutes = Math.max(0, Math.floor((Date.now() - state.lastCheckAt) / 60000));
          var relative = minutes < 1 ? t('ui.timeJustNow') : minutes < 60 ? t('ui.timeMinutesAgo', { n: minutes }) : minutes < 1440 ? t('ui.timeHoursAgo', { n: Math.floor(minutes / 60) }) : t('ui.timeDaysAgo', { n: Math.floor(minutes / 1440) });
          facts.push(t('ui.versionLastCheck', { time: relative }));
        }
        // 提醒以胶囊形式展示在相关行内（不做独立提醒区块）：待重启是可预期流程（中性胶囊），
        // 更新失败才用危险胶囊。底色由文字色派生，tone 只换 color 一处。
        var badges = [];
        if (!state.disabled && state.lastError) badges.push(cgptPill({ key: 'pill-failed', tone: 'danger', children: t('ui.updateFailedBadge') }));
        else if (!state.disabled && state.pendingRestart) badges.push(cgptPill({ key: 'pill-restart', tone: 'neutral', children: t('ui.updateRestartBadge') }));
        // 官方页 / 宿主托管 registry / 固定 commit Git：只读状态，不摆本地安装与回滚按钮。
        // 只有本插件自更新模式保留原来的检查、确认安装、自动/手动、回滚/放行按钮。
        var buttons = state.disabled || hostReadOnly ? null : [cgptButton({ key: 'check', disabled: !!phase, onClick: check, children: t(phase === 'check' ? 'ui.updateChecking' : 'ui.updateCheckNow') })];
        if (buttons && state.available && latest && !held && !managed && !state.pendingRestart) buttons.push(cgptButton({ key: 'install', disabled: !!phase, onClick: function () { confirmInstall(latest, false); }, children: t('ui.updateInstallNow', { version: latest }) }));
        // 状态行说明 = 页面级事实（更新不动登录信息）+ 版本事实清单；上次动作失败时
        // 错误详情跟在事实后面（原生 failure/reason 形态），不再单独占一行。
        var stateDescNodes = [];
        if (!state.disabled) stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'intro' }, t('ui.versionAndUpdateDesc')));
        stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'facts' }, facts.join(' · ')));
        if (!state.disabled && managed) stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'managed' }, t('ui.updateManagedByPackageManagerWhy', { spec: managedSpec })));
        if (hostAutoMode) stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'auto-managed' }, t('ui.updateAutoManaged')));
        if (hostGitMode) stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'git-managed' }, t('ui.updateHostGitNotice')));
        if (state.disabled) stateDescNodes.push(h('div', { className: 'cgpt-rowDesc', key: 'why' }, t('ui.updateDisabledWhy')));
        if (!state.disabled && state.lastError) {
          var failureKeys = { 'incomplete-download': 'ui.updateErrorIncompleteDownload', 'integrity-mismatch': 'ui.updateErrorIntegrityMismatch', 'download-failed': 'ui.updateErrorDownloadFailed', 'too-large': 'ui.updateErrorTooLarge', 'payload-mismatch': 'ui.updateErrorPayloadMismatch', 'payload-unsafe': 'ui.updateErrorPayloadUnsafe', 'check-failed': 'ui.updateErrorCheckFailed' };
          stateDescNodes.push(h('div', { className: 'cgpt-alert cgpt-alert--error', role: 'alert', key: 'failure' }, h('span', { className: 'cgpt-alertText' }, t(failureKeys[state.lastErrorKind] || 'ui.updateErrorUnknown'))));
        }
        if (officialActive) {
          // 用户显式选了 DSH 官方更新：只留来源切换与说明，不再提供本插件检查/安装/回滚。
          content.push(sourceRow);
        } else {
          content.push(sourceRow);
          content.push(row('state', t('ui.updateStateTitle'), null, badges.concat(buttons), stateDescNodes));
        }
        if (!officialActive && !state.disabled && !hostAutoMode && !hostGitMode) {
          // 原生分段控件是 tablist：每个 tab 的 aria-controls 指向 <id>-<value>-panel。
          // 说明本身充当 panel（放在行的文字列里，非选中项 hidden），页面上不留悬空引用。
          var modeValue = state.autoUpdate === false ? 'manual' : 'auto';
          var modePanels = ['auto', 'manual'].map(function (value) {
            return h('div', {
              key: value,
              id: 'cgpt-update-mode-' + value + '-panel',
              role: 'tabpanel',
              'aria-labelledby': 'cgpt-update-mode-' + value,
              className: 'cgpt-rowDesc',
              hidden: value !== modeValue,
            }, t(value === 'manual' ? 'ui.updateModeManualDesc' : 'ui.updateModeAutoDesc'));
          });
          content.push(row('mode', t('ui.autoUpdateTitle'), null, [
            cgptMode({
              key: 'modes',
              id: 'cgpt-update-mode',
              label: t('ui.autoUpdateTitle'),
              value: modeValue,
              disabled: !!phase,
              options: [
                { value: 'auto', label: t('ui.updateModeAuto') },
                { value: 'manual', label: t('ui.updateModeManual') },
              ],
              onChange: function (mode) { action('setUpdateAuto', { enabled: mode === 'auto' }, 'mode'); },
            })
          ], modePanels));
          // 逃生门只在新版已装好但还没重启（restartKind === 'update'，此时退回最省事）或上次更新失败时出现。
          // 磁盘已经比运行中旧（'rollback' / 'downgrade'）时不再显示：回滚过的那次 pendingVersion 已清空，
          // 外部降级则根本没有可回滚的对象，点了也没意义。标题位放「为什么」，动作按钮在右。
          var rollback = restartKind === 'update' || !!state.lastError;
          if (rollback || held) content.push(row('fallback', t(rollback ? 'ui.updateFallbackWhy' : 'ui.updateHoldWhy'), null, [
            rollback ? cgptButton({ key: 'rollback', disabled: !!phase, onClick: function () { action('rollbackUpdate', null, 'rollback'); }, children: t('ui.updateRollback') }) : null,
            held ? cgptButton({ key: 'force', disabled: !!phase, onClick: function () { confirmInstall(state.holdVersion, true); }, children: t('ui.updateAllowHeld', { version: state.holdVersion }) }) : null,
          ]));
        }
      } else content.push(h('p', { className: 'cgpt-loading', key: 'loading' }, t(error ? 'ui.versionUnavailable' : 'ui.loading')));
      if (error) content.push(h('p', { className: 'cgpt-alert cgpt-alert--error', role: 'alert', key: 'error' }, t(error)));
      // 安装确认弹窗：宿主原生 RiskConfirmation（勾选前确认按钮为禁用态）。
      var installDialog = pendingInstall && NativeRiskConfirmation ? h(NativeRiskConfirmation, {
        open: true,
        title: t('ui.updateConfirmTitle'),
        description: t('ui.updateConfirm', { version: pendingInstall.version }),
        acknowledgeLabel: t('ui.acknowledgeLabel'),
        cancelLabel: t('ui.dialogCancel'),
        closeLabel: t('ui.dialogCancel'),
        confirmLabel: t('ui.dialogConfirm'),
        acknowledged: installAck,
        disabled: !!phase,
        onAcknowledgedChange: setInstallAck,
        onCancel: function () { setPendingInstall(null); },
        onConfirm: function () { var requested = pendingInstall; setPendingInstall(null); runInstall(requested.version, requested.force); },
      }) : null;
      // 更新卡 = 一张设置卡：可折叠一级卡头（标题 + 动态摘要）+ grid 动画折叠体。
      // 收合态三件套：0fr（无高度）+ visibility（不可见且不可聚焦）+ aria-hidden（读屏隐藏）。
      var headDesc = state ? summary : t(error ? 'ui.versionUnavailable' : 'ui.loading');
      return hList('section', { className: 'cgpt-card', 'aria-labelledby': 'cgpt-update-title' }, [
        hList('button', {
          type: 'button',
          className: 'cgpt-cardDisclosure',
          'aria-expanded': open,
          'aria-controls': 'cgpt-updates-content',
          onClick: function () { setOpen(!open); },
          key: 'head',
        }, [
          hList('span', { className: 'cgpt-cardDisclosureText' }, [
            h('span', { id: 'cgpt-update-title', className: 'cgpt-cardTitle', role: 'heading', 'aria-level': 2, key: 'title' }, t('ui.versionAndUpdateTitle')),
            h('span', { className: 'cgpt-cardDesc', key: 'desc' }, headDesc),
          ]),
          hList('span', { className: 'cgpt-cardAction', key: 'action' }, [
            open ? t('ui.collapse') : t('ui.expand'),
            cgptChevron({ expanded: open, key: 'chevron' }),
          ]),
        ]),
        h('div', {
          id: 'cgpt-updates-content',
          className: 'cgpt-collapse' + (open ? ' cgpt-collapse--expanded' : ''),
          'aria-hidden': open ? undefined : 'true',
          key: 'body',
        }, h('div', { className: 'cgpt-collapseInner' }, h('div', { className: 'cgpt-body' }, content))),
        installDialog,
      ]);
    }

    // ---------- 插件配置页组件 ----------
    // ---------- 网络代理卡 ----------
    function proxyWarningText(code) {
      var keys = {
        'pac-unsupported': 'proxy.warn.pac-unsupported',
        'socks-unsupported': 'proxy.warn.socks-unsupported',
        'wpad-unsupported': 'proxy.warn.wpad-unsupported',
        'detect-failed': 'proxy.warn.detect-failed',
        'env-invalid': 'proxy.warn.env-invalid',
      };
      return t(keys[code] || 'proxy.warn.unknown');
    }

    function ProxyCard() {
      var proxyStatePair = React.useState(null);
      var proxyState = proxyStatePair[0], setProxyState = proxyStatePair[1];
      var formPair = React.useState(null);
      var form = formPair[0], setForm = formPair[1];
      var errorPair = React.useState(null);
      var proxyError = errorPair[0], setProxyError = errorPair[1];
      var busyPair = React.useState(false);
      var busy = busyPair[0], setBusy = busyPair[1];
      var alive = React.useRef(true);
      function applyServerState(next) {
        setProxyState(next);
        if (next && next.config) {
          setForm({
            mode: next.config.mode,
            host: next.config.host || '127.0.0.1',
            port: next.config.port === null || next.config.port === undefined ? '' : String(next.config.port),
          });
        }
        return next;
      }
      function loadProxy() {
        rpc('getProxyState').then(function (result) {
          if (alive.current) applyServerState(result);
        }).catch(function () {
          if (alive.current) setProxyState({ loadFailed: true });
        });
      }
      React.useEffect(function () {
        alive.current = true;
        loadProxy();
        return function () { alive.current = false; };
      }, []);
      function saveProxy(nextForm, optimistic) {
        if (busy) return;
        if (optimistic) setForm(nextForm);
        setProxyError(null);
        setBusy(true);
        var payload = { mode: nextForm.mode };
        if (nextForm.mode === 'custom') {
          payload.host = String(nextForm.host || '').trim();
          payload.port = String(nextForm.port || '').trim();
        }
        rpc('setProxyConfig', payload).then(function (result) {
          if (!alive.current) return;
          if (result && result.ok) {
            applyServerState(result);
            setProxyError(null);
          } else {
            setProxyError(result && result.error ? result.error : { code: 'proxy.save-failed', message: t('error.proxy.save-failed') });
          }
        }).catch(function () {
          if (alive.current) setProxyError({ code: 'proxy.save-failed', message: t('error.proxy.save-failed') });
        }).finally(function () {
          if (alive.current) setBusy(false);
        });
      }
      var cfg = form || { mode: 'system', host: '127.0.0.1', port: '' };
      var status = proxyState && proxyState.status ? proxyState.status : null;
      var statusText = null;
      if (status) {
        if (status.kind === 'proxy' && status.url) {
          var statusKey = status.source === 'system' ? 'proxy.statusSystem' : status.source === 'environment' ? 'proxy.statusEnvironment' : 'proxy.statusCustom';
          statusText = t(statusKey, { url: status.url });
        } else if (status.kind === 'direct') {
          statusText = t('proxy.statusDirect');
        }
      }
      var loaded = !!(proxyState && !proxyState.loadFailed);
      var headDesc = !proxyState
        ? t('ui.loading')
        : proxyState.loadFailed
          ? t('ui.loadFailed')
          : (busy ? t('proxy.saving') : (statusText || t('proxy.description')));
      var warnings = status && Array.isArray(status.warnings) ? status.warnings : [];
      var modeRowText = [
        h('div', { className: 'cgpt-rowTitle' }, t('proxy.modeTitle')),
        h('div', { className: 'cgpt-rowDesc', key: 'desc' }, t('proxy.modeDesc')),
      ];
      if (warnings.length > 0) {
        modeRowText.push(h('div', { className: 'cgpt-alert cgpt-alert--error', role: 'alert', key: 'warn' },
          h('span', { className: 'cgpt-alertText' }, warnings.map(function (code) { return proxyWarningText(code); }).join(' '))));
      }
      var rows = [
        hList('div', { className: 'cgpt-row', key: 'proxy-mode' }, [
          hList('div', { className: 'cgpt-rowText' }, modeRowText),
          h('div', { className: 'cgpt-controls' }, cgptMode({
            id: 'cgpt-proxy-mode',
            value: cfg.mode,
            label: t('proxy.modeTitle'),
            disabled: busy,
            options: [
              { value: 'direct', label: t('proxy.modeDirect') },
              { value: 'system', label: t('proxy.modeSystem') },
              { value: 'custom', label: t('proxy.modeCustom') },
            ],
            onChange: function (value) {
              var next = { mode: value, host: cfg.host, port: cfg.port };
              if (value === 'custom') { setForm(next); setProxyError(null); }
              else saveProxy(next, true);
            },
          })),
        ]),
      ];
      if (cfg.mode === 'custom') {
        rows.push(hList('div', { className: 'cgpt-row', key: 'proxy-custom' }, [
          hList('div', { className: 'cgpt-rowText' }, [
            h('div', { className: 'cgpt-rowTitle' }, t('proxy.customTitle')),
            h('div', { className: 'cgpt-rowDesc' }, t('proxy.customDesc')),
          ]),
          hList('div', { className: 'cgpt-controls' }, [
            h('input', {
              key: 'host',
              type: 'text',
              className: 'cgpt-input cgpt-input--host',
              value: cfg.host,
              placeholder: '127.0.0.1',
              'aria-label': t('proxy.hostLabel'),
              disabled: busy,
              onChange: function (event) { setForm({ mode: 'custom', host: event.target.value, port: cfg.port }); },
            }),
            h('input', {
              key: 'port',
              type: 'text',
              inputMode: 'numeric',
              className: 'cgpt-input cgpt-input--port',
              value: cfg.port,
              placeholder: '7890',
              'aria-label': t('proxy.portLabel'),
              disabled: busy,
              onChange: function (event) { setForm({ mode: 'custom', host: cfg.host, port: event.target.value }); },
              onKeyDown: function (event) { if (event.key === 'Enter' && !busy) saveProxy(cfg, false); },
            }),
            cgptButton({
              key: 'save',
              disabled: busy,
              onClick: function () { saveProxy(cfg, false); },
              children: busy ? t('proxy.saving') : t('proxy.save'),
            }),
          ]),
        ]));
      }
      if (proxyError) {
        rows.push(hList('div', { className: 'cgpt-row', key: 'proxy-error' }, [
          h('div', { className: 'cgpt-alert cgpt-alert--error', role: 'alert' }, h('span', { className: 'cgpt-alertText' }, errorText(proxyError))),
        ]));
      }
      return hList('section', { className: 'cgpt-card', 'aria-labelledby': 'cgpt-proxy-title', key: 'proxy-card' }, [
        hList('div', { className: 'cgpt-cardHead' }, [
          h('span', { id: 'cgpt-proxy-title', className: 'cgpt-cardTitle', role: 'heading', 'aria-level': 2 }, t('proxy.title')),
          h('div', { className: 'cgpt-cardDesc' }, headDesc),
        ]),
        loaded ? hList('div', { className: 'cgpt-body' }, [
          hList('div', { className: 'cgpt-rows' }, rows),
        ]) : (proxyState && proxyState.loadFailed ? hList('div', { className: 'cgpt-body' }, [
          hList('div', { className: 'cgpt-rows' }, [
            hList('div', { className: 'cgpt-row', key: 'proxy-retry' }, [
              hList('div', { className: 'cgpt-rowText' }, [
                h('div', { className: 'cgpt-rowDesc' }, t('ui.loadFailed')),
              ]),
              h('div', { className: 'cgpt-controls' }, cgptButton({
                key: 'retry',
                onClick: function () { setProxyState(null); loadProxy(); },
                children: t('ui.retry'),
              })),
            ]),
          ]),
        ]) : null),
      ]);
    }

    function SubscriptionPage(props) {
      // DSH Go 不启动本插件的本机回调 + 打开外部浏览器登录；检测到 Go 表面时禁用所有登录入口，
      // 保留已有账号的查看、默认账号切换、模型选择、改名/详情/解绑等操作。
      var goSurface = dshGoSurfaceEnabled();
      var statusPair = React.useState(null), status = statusPair[0], setStatus = statusPair[1];
      var languageState = React.useState(0);
      var languageErrorState = React.useState(null);
      var toastPair = React.useState(null), toast = toastPair[0], setToast = toastPair[1];
      var failurePair = React.useState(null), failure = failurePair[0], setFailure = failurePair[1];
      var noticePair = React.useState(null), notice = noticePair[0], setNotice = noticePair[1];
      var pendingPair = React.useState({}), pending = pendingPair[0], setPending = pendingPair[1];
      var oauthPair = React.useState(null), oauthAccount = oauthPair[0], setOauthAccount = oauthPair[1];
      var dialogPair = React.useState(null), dialog = dialogPair[0], setDialog = dialogPair[1];
      var namePair = React.useState(''), name = namePair[0], setName = namePair[1];
      var unbindPair = React.useState(null), unbindAccount = unbindPair[0], setUnbindAccount = unbindPair[1];
      var unbindAckPair = React.useState(false), unbindAck = unbindAckPair[0], setUnbindAck = unbindAckPair[1];
      var active = React.useRef(false), sequence = React.useRef(0), locks = React.useRef({});
      var oauthLock = React.useRef(null), oauthStarting = React.useRef(false);
      var notify = React.useCallback(function (text) {
        if (NativeToast) setToast({ id: Date.now(), text: text });
        else alert(text);
      }, []);
      React.useEffect(function () {
        return languageRuntime.subscribe(function () { languageState[1](function (value) { return value + 1; }); });
      }, []);
      function entries(state) {
        if (!state) return [];
        if (Array.isArray(state.accounts)) return state.accounts;
        // 旧版单账号状态没有账号列表：用已翻译的通用称呼当展示名，
        // 免得把内部 id（"default"）当英文文案露在中文页面上。
        return state.bound || state.oauthInFlight ? [Object.assign({ id: state.defaultAccountId || 'default', displayName: t('ui.account') }, state)] : [];
      }
      // The request sequence prevents an older poll replacing a newer mutation.
      function load() {
        var request = ++sequence.current;
        return rpc('getCodexBridgeStatus').then(function (result) {
          if (!active.current || request !== sequence.current) return null;
          setStatus(result); setFailure(null);
          var list = entries(result);
          if (oauthLock.current && !oauthStarting.current && !result.oauthInFlight && !list.some(function (account) { return account.oauthInFlight; })) {
            oauthLock.current = null; setOauthAccount(null);
          }
          return result;
        }).catch(function () {
          if (active.current && request === sequence.current) setFailure(t('ui.loadFailed'));
          return null;
        });
      }
      React.useEffect(function () {
        active.current = true; load();
        var timer = window.setInterval(function () { if (!Object.keys(locks.current).length) load(); }, 2000);
        return function () { active.current = false; sequence.current++; window.clearInterval(timer); };
      }, []);
      function action(method, args, key) {
        if (!active.current || locks.current[key]) return Promise.resolve(null);
        locks.current[key] = true; sequence.current++;
        setPending(Object.assign({}, locks.current)); setFailure(null); setNotice(null);
        return rpc(method, args).then(function (result) {
          if (!active.current) return null;
          if (result && result.ok === false) throw new Error(errorText(result.error) || t('ui.unknownReason'));
          return result;
        }).catch(function (error) {
          if (active.current) setFailure(error.message || t('ui.unknownReason'));
          return null;
        }).finally(function () {
          delete locks.current[key];
          if (active.current) setPending(Object.assign({}, locks.current));
        });
      }
      function change(method, args, key) {
        return action(method, args, key).then(function (result) { if (result && active.current) return load(); return null; });
      }
      function authorize(accountId) {
        if (goSurface) return Promise.resolve(null);
        if (oauthLock.current || entries(status).some(function (account) { return account.oauthInFlight; })) return Promise.resolve(null);
        oauthLock.current = accountId; oauthStarting.current = true; setOauthAccount(accountId);
        var oauthArgs = { accountId: accountId, language: languageRuntime.locale() };
        if (goSurface) oauthArgs.surface = 'go';
        return action('startCodexOAuth', oauthArgs, accountId).then(function (result) {
          oauthStarting.current = false;
          if (!active.current) return;
          if (!result) { oauthLock.current = null; setOauthAccount(null); return; }
          if (result.authorizeUrl) window.open(result.authorizeUrl, '_blank', 'noopener,noreferrer');
          load();
        });
      }
      function saveName() {
        var value = name.trim();
        if (!dialog || !value) return;
        if (dialog.kind === 'rename') {
          change('renameAccount', { accountId: dialog.account.id, displayName: value }, dialog.account.id).then(function (result) {
            if (result && active.current) setDialog(null);
          });
        } else {
          if (goSurface) return;
          if (oauthLock.current) return;
          var addArgs = { displayName: value, language: languageRuntime.locale() };
          if (goSurface) addArgs.surface = 'go';
          action('addCodexAccount', addArgs, '__add').then(function (result) {
            if (!result || !active.current) return;
            var accountId = result.accountId || (result.account && result.account.id) || result.id;
            setDialog(null);
            if (accountId) authorize(accountId);
            else { setFailure(t('error.account.unknown')); load(); }
          });
        }
      }
      function runUnbind() {
        if (!unbindAccount || !unbindAck || locks.current[unbindAccount.id]) return;
        action('unbindCodex', { accountId: unbindAccount.id }, unbindAccount.id).then(function (result) {
          if (!result || !active.current) return;
          setUnbindAccount(null); setUnbindAck(false);
          if (result.revokeFailed) setNotice(t('accounts.revokeFailed'));
          load();
        });
      }
      function handleUnbind(account) { setUnbindAck(false); setUnbindAccount(account); }
      function openName(kind, account) {
        setName(account ? account.displayName || '' : ''); setDialog({ kind: kind, account: account });
      }

      // 格式化时间戳
      function fmtTime(ms) {
        if (!ms) return '—';
        var d = new Date(ms);
        if (!Number.isFinite(d.getTime())) return '—';
        return new Intl.DateTimeFormat(languageRuntime.locale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
      }
      function fmtCountdown(ms) {
        if (!ms || ms <= 0) return t('ui.expired');
        var totalSec = Math.floor(ms / 1000);
        var h = Math.floor(totalSec / 3600);
        var m = Math.floor((totalSec % 3600) / 60);
        var s = totalSec % 60;
        var p = function (x) { return String(x).padStart(2, '0'); };
        return h > 0 ? h + 'h' + p(m) + 'm' : p(m) + ':' + p(s);
      }

      // 页面内不再放标题：详情页顶部已经写了插件名与描述，复述一遍纯属重复。
      // 页面 = 三张设置卡（账号与绑定 / 语言 / 版本与更新），卡间 8px；卡内分层只靠留白。
      // 页面级事实（隐私）以安静小字跟随账号卡，不独立成区块。
      var note = h('p', { className: 'cgpt-note' }, t('ui.privacyNote'));
      var languageChoices = [{ value: 'auto', label: t('language.auto') }].concat(languageRuntime.options().map(function (language) {
        return { value: language.id, label: language.label };
      }));
      // 卡 2「语言」：卡头讲清楚跟随策略，行内左「界面语言」、右下拉；保存失败红字
      // 以行内说明展示，不做独立提醒区块。
      var languageCard = hList('section', { className: 'cgpt-card', 'aria-labelledby': 'cgpt-language-title', key: 'language-card' }, [
        hList('div', { className: 'cgpt-cardHead' }, [
          h('span', { id: 'cgpt-language-title', className: 'cgpt-cardTitle', role: 'heading', 'aria-level': 2 }, t('language.title')),
          h('div', { className: 'cgpt-cardDesc' }, t('language.description')),
        ]),
        hList('div', { className: 'cgpt-body' }, [
          hList('div', { className: 'cgpt-rows' }, [
            hList('div', { className: 'cgpt-row' }, [
              hList('div', { className: 'cgpt-rowText' }, [
                h('div', { className: 'cgpt-rowTitle' }, t('ui.interfaceLanguage')),
                languageErrorState[0] ? h('div', { className: 'cgpt-alert cgpt-alert--error', role: 'alert' }, languageErrorState[0]) : null,
              ]),
              h('div', { className: 'cgpt-controls' },
                cgptSelect({
                  id: 'cgpt-language',
                  value: languageRuntime.preference(),
                  label: t('language.title'),
                  options: languageChoices,
                  onChange: function (value) {
                    try { languageRuntime.setPreference(value); languageErrorState[1](null); }
                    catch { languageErrorState[1](t('language.saveFailed')); }
                  },
                })),
            ]),
          ]),
        ]),
      ]);

      var accounts = entries(status);
      var oauthBusy = !!oauthAccount || accounts.some(function (account) { return account.oauthInFlight; });
      function accountName(account) { return account.displayName || account.routeLabel || account.id; }
      function isDefault(account) { return status && status.defaultAccountId ? account.id === status.defaultAccountId : !!account.isDefault; }
      function maskedEmail(email) {
        if (!email) return t('ui.accountUnavailable');
        var value = String(email), at = value.lastIndexOf('@');
        return at > 0 && !/[＊*•…]/.test(value.slice(0, at)) ? value.slice(0, 1) + '***' + value.slice(at) : value;
      }
      function metadata(key, label, value) { return h('div', { key: key }, h('dt', null, label), h('dd', null, value)); }
      function details(account) {
        return hList('dl', { className: 'cgpt-accountMeta' }, [
          metadata('id', t('accounts.accountId'), account.id),
          metadata('route', t('accounts.route'), account.routeLabel || account.providerId || '—'),
          metadata('provider', t('accounts.provider'), account.providerId || '—'),
          metadata('configured', t('accounts.routeStatus'), t(account.routeConfigured ? 'accounts.configured' : 'accounts.notConfigured')),
          metadata('sync', t('accounts.lastSync'), fmtTime(account.lastSyncAt)),
        ]);
      }
      function renewal(account) {
        var value = account.renew;
        var state = typeof value === 'string' ? value : value && (value.state || value.status);
        if (!account.bound) return t('accounts.renewUnbound');
        if (account.oauthInFlight) return t('accounts.authorizing');
        if (state === 'failed' || state === 'terminal' || value && value.error) return t('accounts.renewFailed');
        if (state === 'pending' || state === 'refreshing' || value && value.inFlight) return t('accounts.renewing');
        var next = value && (value.nextAttemptAt || value.nextAt);
        if (next) return t('accounts.renewNext', { time: fmtTime(next) });
        return t('accounts.renewAutomatic');
      }
      function accountCard(account) {
        var label = accountName(account), busy = !!pending[account.id];
        var problem = errorText(account.error);
        var canRetry = account.bound && (account.paused || account.error && account.error.kind === 'upstream');
        var stateText = account.oauthInFlight || oauthAccount === account.id ? t('accounts.authorizing')
          : !account.bound ? t('ui.statusUnbound') : account.paused ? t('accounts.paused') : (!account.ok || problem) ? t('ui.needsAttention') : t('ui.connected');
        var models = (Array.isArray(account.models) ? account.models : []).map(function (model) {
          return typeof model === 'string' ? { value: model, label: model } : { value: model.id || model.model, label: model.name || model.displayName || model.id || model.model };
        }).filter(function (model) { return typeof model.value === 'string' && model.value; });
        var selected = account.defaultModel || account.selectedModel || '';
        if (selected && typeof selected === 'object') selected = selected.id || selected.model || '';
        if (selected && !models.some(function (model) { return model.value === selected; })) models.unshift({ value: selected, label: selected });
        var options = [{ value: '', label: t('accounts.chooseModel') }].concat(models);
        return hList('article', { className: 'cgpt-account', 'data-account-id': account.id, 'aria-label': label, key: account.id }, [
          hList('div', { className: 'cgpt-accountHead' }, [
            h('h3', { className: 'cgpt-accountName' }, label),
            isDefault(account) ? cgptPill({ tone: 'success', children: t('accounts.defaultBadge') }) : null,
          ]),
          h('p', { className: 'cgpt-cardDesc' }, maskedEmail(account.account && account.account.email)),
          hList('div', { className: 'cgpt-accountBadges' }, [
            cgptPill({ tone: account.ok && account.bound && !account.paused ? 'success' : problem || account.bound ? 'danger' : 'neutral', children: stateText }),
            account.account && account.account.plan ? h('span', { className: 'cgpt-note' }, t('ui.accountPlan', { plan: account.account.plan })) : null,
            h('span', { className: 'cgpt-note' }, t('accounts.modelCount', { n: Number.isFinite(account.modelCount) ? account.modelCount : models.length })),
          ]),
          hList('dl', { className: 'cgpt-accountMeta' }, [
            metadata('expiry', t('accounts.expires'), fmtTime(account.expiresAt)),
            metadata('renewal', t('accounts.renewal'), renewal(account)),
          ]),
          problem ? h('p', { className: 'cgpt-alert cgpt-alert--error', role: 'alert' }, problem) : null,
          account.paused ? h('p', { className: 'cgpt-note' }, t('accounts.pauseHint')) : null,
          hList('div', { className: 'cgpt-accountModel' }, [
            h('label', { htmlFor: 'cgpt-model-' + account.id }, t('accounts.defaultModel')),
            h(cgptSelect, { id: 'cgpt-model-' + account.id, label: t('accounts.defaultModel') + ' · ' + label,
              value: selected, options: options, disabled: busy || !account.bound || !models.length,
              onChange: function (model) { if (model) change('setAccountDefaultModel', { accountId: account.id, model: model }, account.id); } }),
          ]),
          hList('div', { className: 'cgpt-accountActions' }, [
            canRetry ? cgptButton({ key: 'retry:' + account.id, ariaLabel: t('accounts.retryAccount') + ' · ' + label, disabled: busy || account.oauthInFlight || oauthAccount === account.id,
              onClick: function () { change('retryAccount', { accountId: account.id }, account.id); }, children: t('accounts.retryAccount') }) : null,
            !isDefault(account) ? cgptButton({ key: 'default:' + account.id, ariaLabel: t('accounts.makeDefault') + ' · ' + label, disabled: busy || !account.bound,
              onClick: function () { change('setDefaultAccount', { accountId: account.id }, account.id); }, children: t('accounts.makeDefault') }) : null,
            cgptButton({ key: 'reauth:' + account.id, ariaLabel: t('ui.rebind') + ' · ' + label, disabled: busy || oauthBusy || goSurface,
              title: goSurface ? t('ui.goLoginDisabled') : undefined,
              onClick: function () { authorize(account.id); }, children: t('ui.rebind') }),
            cgptButton({ key: 'rename:' + account.id, ariaLabel: t('accounts.rename') + ' · ' + label, disabled: busy,
              onClick: function () { openName('rename', account); }, children: t('accounts.rename') }),
            cgptButton({ key: 'details:' + account.id, ariaLabel: t('accounts.details') + ' · ' + label,
              onClick: function () { setDialog({ kind: 'details', account: account }); }, children: t('accounts.details') }),
            cgptButton({ key: 'unbind:' + account.id, ariaLabel: t('ui.unbind') + ' · ' + label, className: 'cgpt-btn--danger', disabled: busy || account.oauthInFlight || oauthAccount === account.id,
              onClick: function () { handleUnbind(account); }, children: t('ui.unbind') }),
          ]),
        ]);
      }
      var defaultAccount = accounts.find(isDefault);
      var bindingHeadDesc = !status ? (failure || t('ui.loading')) : t('accounts.defaultSummary', { name: defaultAccount ? accountName(defaultAccount) : t('accounts.none') });
      var counts = status && status.counts || {
        total: accounts.length,
        connected: accounts.filter(function (account) { return account.bound; }).length,
        healthy: accounts.filter(function (account) { return account.bound && account.ok; }).length,
        attention: accounts.filter(function (account) { return account.error || account.bound && !account.ok; }).length,
      };
      var bindingCard = hList('section', { className: 'cgpt-card', 'aria-labelledby': 'cgpt-binding-title', key: 'binding-card', 'aria-busy': !status && !failure }, [
        hList('div', { className: 'cgpt-accountToolbar' }, [
          hList('div', { className: 'cgpt-cardHead' }, [
            h('span', { id: 'cgpt-binding-title', className: 'cgpt-cardTitle', role: 'heading', 'aria-level': 2 }, t('ui.bindingCardTitle')),
            h('div', { className: 'cgpt-cardDesc' }, bindingHeadDesc),
          ]),
          status ? cgptButton({ key: 'add-account', ariaLabel: t('accounts.add'), disabled: oauthBusy || !!pending.__add || goSurface,
            title: goSurface ? t('ui.goLoginDisabled') : undefined,
            onClick: function () { if (!goSurface) openName('add'); }, children: t('accounts.add') }) : null,
        ]),
        goSurface ? h('div', { className: 'cgpt-alert cgpt-alert--go', role: 'status', key: 'go-login-notice' }, t('ui.goLoginNotice')) : null,
        status ? hList('dl', { className: 'cgpt-overview', 'aria-label': t('accounts.overview') }, ['total', 'connected', 'healthy', 'attention'].map(function (key) {
          return h('div', { className: 'cgpt-stat', key: key }, h('dt', null, t('accounts.' + key)), h('dd', null, counts[key] || 0));
        })) : null,
        failure ? h('div', { className: 'cgpt-alert cgpt-alert--error', role: 'alert' }, failure,
          cgptButton({ key: 'retry-accounts', onClick: load, children: t('accounts.retry') })) : null,
        notice ? h('p', { className: 'cgpt-note', role: 'status' }, notice) : null,
        status && !accounts.length ? h('p', { className: 'cgpt-cardDesc' }, t('accounts.empty')) : null,
        status ? hList('div', { className: 'cgpt-accountGrid' }, accounts.map(accountCard)) : null,
        h('p', { className: 'cgpt-note' }, t('accounts.modelHint')),
        note,
      ]);
      function modal(title, body, controls, onClose) {
        return h('div', { className: 'cgpt-modalBackdrop', onClick: function (event) { if (event.target === event.currentTarget) onClose(); } },
          hList('div', { className: 'cgpt-dialog', role: 'dialog', 'aria-modal': true, 'aria-label': title, onKeyDown: function (event) { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } } }, [
            h('h3', null, title), body, hList('div', { className: 'cgpt-dialogActions' }, controls),
          ]));
      }
      var nameDialog = dialog && dialog.kind !== 'details' ? modal(t(dialog.kind === 'add' ? 'accounts.add' : 'accounts.rename'),
        h('label', null, t('accounts.name'), h('input', { className: 'cgpt-language', 'aria-label': t('accounts.name'), value: name, maxLength: 80, autoFocus: true,
          onChange: function (event) { setName(event.target.value); }, onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); saveName(); } } })), [
          cgptButton({ key: 'cancel-name', onClick: function () { setDialog(null); }, children: t('ui.dialogCancel') }),
          cgptButton({ key: 'save-name', disabled: !name.trim() || !!pending[dialog.account ? dialog.account.id : '__add'], onClick: saveName, children: t('accounts.save') }),
        ], function () { setDialog(null); }) : null;
      var detailsDialog = dialog && dialog.kind === 'details' ? modal(t('accounts.details') + ' · ' + accountName(dialog.account), details(dialog.account), [
        cgptButton({ key: 'close-details', onClick: function () { setDialog(null); }, children: t('accounts.close') }),
      ], function () { setDialog(null); }) : null;
      var unbindDescription = unbindAccount ? t('accounts.unbindConfirm', { name: accountName(unbindAccount) }) : '';
      var unbindDialog = !unbindAccount ? null : NativeRiskConfirmation ? h(NativeRiskConfirmation, {
        open: true, title: t('ui.unbindConfirmTitle'), description: unbindDescription,
        acknowledgeLabel: t('ui.acknowledgeLabel'), cancelLabel: t('ui.dialogCancel'), closeLabel: t('ui.dialogCancel'), confirmLabel: t('ui.dialogConfirm'),
        acknowledged: unbindAck, onAcknowledgedChange: setUnbindAck, disabled: !!pending[unbindAccount.id],
        onCancel: function () { if (!pending[unbindAccount.id]) setUnbindAccount(null); }, onConfirm: runUnbind,
      }) : modal(t('ui.unbindConfirmTitle'), hList('div', { className: 'cgpt-body' }, [
        h('p', null, unbindDescription),
        h('label', { className: 'cgpt-ack' }, h('input', { type: 'checkbox', autoFocus: true, checked: unbindAck, 'aria-label': t('ui.acknowledgeLabel'),
          onChange: function (event) { setUnbindAck(event.target.checked); } }), t('ui.acknowledgeLabel')),
      ]), [
        cgptButton({ key: 'cancel-unbind', disabled: !!pending[unbindAccount.id], onClick: function () { setUnbindAccount(null); }, children: t('ui.dialogCancel') }),
        cgptButton({ key: 'confirm-unbind', className: 'cgpt-btn--danger', disabled: !unbindAck || !!pending[unbindAccount.id], onClick: runUnbind, children: t('ui.dialogConfirm') }),
      ], function () { if (!pending[unbindAccount.id]) setUnbindAccount(null); });
      var toastNode = toast && NativeToast ? h(NativeToast, {
        key: toast.id,
        text: toast.text,
        onDone: function () { setToast(null); },
      }) : null;

      return hList('div', { className: 'cgpt-page' }, [
        bindingCard,
        h(ProxyCard, { key: 'proxy-card' }),
        languageCard,
        h(SubscriptionUpdates),
        unbindDialog,
        nameDialog,
        detailsDialog,
        toastNode,
      ]);
    }

    // 详情页顶部与插件列表用的描述就是这里的 summary 视图，随 DSH 语言取中/英。
    function SubscriptionBundleConfig(props) {
      if (props && props.view === 'summary') {
        return h('span', { className: 'dshChatGPTBundleSummary' }, t('meta.description'));
      }
      return h(SubscriptionPage, props);
    }

    // 当前 DSH 的插件页是外部 bundle 的唯一配置入口；key 必须等于 bundle 包名。
    var dispose = slots.inject('plugins.bundle.config', function () {
      return slots.register(
        {
          name: 'plugins.bundle.config',
          key: 'dsh-chatgpt-sub',
          label: function () { return t('meta.title'); },
        },
        SubscriptionBundleConfig
      );
    });

    return function () { if (dispose) dispose(); };
  },
};
