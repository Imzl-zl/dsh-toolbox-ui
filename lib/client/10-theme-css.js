/* 主题令牌别名层。DSH 的 ui-theme 拥有全部颜色、几何与字体：插件只消费语义令牌，
   不写死色值、不写局部圆角数值（docs/web-styling.md：「Use --dsw-alias-* semantic
   tokens in feature components. Do not copy static palette values or write literal
   colors there.」）。要用的令牌在这里一次性收成 --mcp-* 别名，后面的规则只引用别名——
   换主题、调刻度都只改这一处。

   挂在 body 而不是 .dsh-mcp-wrap 上：本插件有三个互不相邻的 slot 子树
   （shell.overlay 的悬浮按钮、sidebar.footer.action 的侧栏入口、面板自己），它们
   没有公共祖先，别名必须定义在共同祖先上。

   也不能挂在 :root：ui-theme 把全部 --dsw-alias-* 定义在 **body** 上
   （design-platform.css 的 `body{}` 与 `body[data-ds-dark-theme]{}`），而 :root 是 body
   的祖先——自定义属性在声明处就完成替换，在 :root 上写 `var(--dsw-alias-*)` 会取到空值，
   整片别名失效（实测卡片与面板背景变透明）。

   两点容易踩：
   - 几何走 --dsw-radius-*（docs/ui-radius.md 的分级），不写字面数值。官方 spec 把
     「>4px 且 <99px 的字面圆角」判为违规，≤4px 才算绘图细节。
   - 等宽字体是 --ds-font-family-code（ui-theme/src/styles/base.css 的 :root 里定义的就是
     它，官方 51 处用它）。别用 --dsw-font-mono：那个名字全仓没有定义，只是个约定俗成的
     引用目标，用上它等于永远命中 fallback，等宽字形跟宿主代码块对不上。 */
const MCP_CSS = `body{--tb-rail:#EFF2F7;--tb-canvas:#F7F8FB;--tb-surface:#FFFFFF;--tb-surface-2:#F1F4F9;--tb-surface-hover:#E8EDF5;--tb-ink:#0F172A;--tb-ink-2:#475569;--tb-ink-3:#5B6B80;--tb-border:#DCE2EC;--tb-border-strong:#C2CDE0;--tb-border-soft:#E9EEF5;--tb-accent:#2563EB;--tb-accent-hover:#1D4ED8;--tb-accent-fg:#FFFFFF;--tb-accent-soft:rgba(37,99,235,.10);--tb-accent-ring:rgba(37,99,235,.22);--tb-ok:#16A34A;--tb-ok-soft:rgba(22,163,74,.11);--tb-warn:#d97706;--tb-warn-soft:rgba(217,119,6,.12);--tb-err:#DC2626;--tb-err-soft:rgba(220,38,38,.10);--tb-violet:#7C3AED;--tb-violet-soft:rgba(124,58,237,.11);--tb-shadow-card:0 1px 2px rgba(15,23,42,.04),0 4px 14px -4px rgba(15,23,42,.06);--tb-shadow-card-hover:0 6px 20px -6px rgba(15,23,42,.12),0 1px 3px rgba(15,23,42,.06);--tb-shadow-btn:0 1px 2px rgba(15,23,42,.05);--tb-specular:inset 0 1px 0 rgba(255,255,255,.9);--tb-brand-bg:linear-gradient(135deg,#2563EB,#4F46E5);--tb-rail-glow:radial-gradient(240px 180px at 0% 0%,rgba(37,99,235,.08),transparent 72%);--mcp-accent:var(--dsw-alias-brand-primary);--mcp-ok:var(--tb-ok);--mcp-err:var(--tb-err);--mcp-warn:var(--tb-warn);--mcp-info:var(--tb-accent);--mcp-violet:var(--tb-violet);--mcp-mut:var(--tb-ink-2);--mcp-rail:var(--tb-rail);--mcp-surface:var(--tb-surface);--mcp-surface-hover:var(--tb-surface-hover);--mcp-well:var(--tb-surface-2);--mcp-bg-1:var(--tb-surface);--mcp-bg-2:var(--tb-surface-2);--mcp-bg-3:var(--tb-surface-hover);--mcp-line:var(--tb-border);--mcp-line-soft:var(--tb-border-soft);--mcp-mono:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);--mcp-r-xs:var(--dsw-radius-xs);--mcp-r-sm:var(--dsw-radius-sm);--mcp-r-md:var(--dsw-radius-md);--mcp-r-lg:var(--dsw-radius-lg);--mcp-r-xl:var(--dsw-radius-xl);--mcp-r-panel:var(--dsw-radius-panel);--mcp-kind-system:var(--tb-ink-2);--mcp-kind-attachment:color-mix(in srgb,var(--tb-violet) 68%,var(--tb-err))}
body[data-ds-dark-theme]{--tb-rail:#0B0E14;--tb-canvas:#10141D;--tb-surface:#161C28;--tb-surface-2:#1D2434;--tb-surface-hover:#242D40;--tb-ink:#F1F5F9;--tb-ink-2:#AFBDD0;--tb-ink-3:#9AAAC2;--tb-border:rgba(148,163,184,.16);--tb-border-strong:rgba(148,163,184,.30);--tb-border-soft:rgba(148,163,184,.09);--tb-accent:#5B8DEF;--tb-accent-hover:#74A1F7;--tb-accent-fg:#081120;--tb-accent-soft:rgba(91,141,239,.16);--tb-accent-ring:rgba(91,141,239,.30);--tb-ok:#34D399;--tb-ok-soft:rgba(52,211,153,.14);--tb-warn:#FBBF24;--tb-warn-soft:rgba(251,191,36,.14);--tb-err:#F87171;--tb-err-soft:rgba(248,113,113,.15);--tb-violet:#A78BFA;--tb-violet-soft:rgba(167,139,250,.15);--tb-shadow-card:inset 0 1px 0 rgba(255,255,255,.05),0 8px 24px -12px rgba(0,0,0,.72);--tb-shadow-card-hover:inset 0 1px 0 rgba(255,255,255,.09),0 12px 30px -10px rgba(0,0,0,.85);--tb-shadow-btn:inset 0 1px 0 rgba(255,255,255,.07),0 1px 2px rgba(0,0,0,.40);--tb-specular:inset 0 1px 0 rgba(255,255,255,.06);--tb-brand-bg:linear-gradient(135deg,#3B82F6,#6366F1);--tb-rail-glow:radial-gradient(260px 200px at 0% 0%,rgba(91,141,239,.16),transparent 72%)}
.dsh-mcp-wrap,.dsh-mcp-panel-overlay,.dsh-mcp-overlay,.dsh-mcp-fab,.dsh-mcp-footer-action,.dsh-mcp-toast{color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,inherit)}
.dsh-mcp-wrap{box-sizing:border-box;display:flex;flex-direction:row;height:100%;min-height:0;gap:0;padding:0;font-size:13px;color:var(--tb-ink);background:var(--tb-canvas);-webkit-font-smoothing:antialiased}
.dsh-mcp-wrap ::-webkit-scrollbar{width:8px;height:8px}
.dsh-mcp-wrap ::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2);border-radius:999px;corner-shape:round;border:2px solid transparent;background-clip:padding-box}
.dsh-mcp-wrap ::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2);border:2px solid transparent;background-clip:padding-box}
.dsh-mcp-wrap ::-webkit-scrollbar-track{background:transparent}
/* ── 左侧工作室导航导轨（App-Shell Rail）与右侧主画布（Stage）─────────────── */
.dsh-mcp-rail{flex:none;width:216px;box-sizing:border-box;display:flex;flex-direction:column;gap:16px;padding:20px 12px 14px;background-color:var(--tb-rail);background-image:var(--tb-rail-glow);border-right:1px solid var(--tb-border);min-height:0}
.dsh-mcp-brand{display:flex;align-items:center;gap:11px;padding:2px 8px 6px}
.dsh-mcp-brand-mark{width:30px;height:30px;flex:none;border-radius:var(--mcp-r-sm);background:var(--tb-brand-bg);color:var(--tb-accent-fg);display:inline-flex;align-items:center;justify-content:center;box-shadow:var(--tb-shadow-btn)}
.dsh-mcp-rail-nav{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column}
.dsh-mcp-rail-nav .dsh-mcp-seg{display:flex;flex-direction:column;gap:4px;padding:0;background:transparent;border:0;border-radius:0;width:100%}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn{position:relative;box-sizing:border-box;width:100%;height:38px;padding:0 12px;justify-content:flex-start;gap:10px;border:1px solid transparent;border-radius:var(--mcp-r-md);background:transparent;box-shadow:none;color:var(--tb-ink-2);font-size:13px;font-weight:500;transition:background .15s,color .15s,border-color .15s,box-shadow .15s}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn:hover{background:var(--tb-surface-2);color:var(--tb-ink)}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn.sel{background:var(--tb-surface);color:var(--tb-ink);font-weight:600;border-color:var(--tb-border);box-shadow:var(--tb-shadow-btn)}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn.sel::before{content:"";position:absolute;left:-1px;top:9px;bottom:9px;width:3px;border-radius:2px;background:var(--tb-accent)}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn.sel .dsh-mcp-nav-ico{color:var(--tb-accent)}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-seg-count{margin-left:auto;padding:1px 7px;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;background:var(--tb-surface-2);color:var(--tb-ink-2);border:1px solid var(--tb-border-soft)}
.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn.sel .dsh-mcp-seg-count{background:var(--tb-accent-soft);color:var(--tb-accent);border-color:transparent}
.dsh-mcp-nav-ico{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--tb-ink-3);transition:color .15s}
.dsh-mcp-rail-foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:12px;border-top:1px solid var(--tb-border-soft)}
.dsh-mcp-rail-foot .dsh-mcp-entry{width:100%}
.dsh-mcp-rail-foot .dsh-mcp-entry>.dsh-mcp-btn{width:100%;height:34px;justify-content:flex-start;background:transparent;border-color:transparent;box-shadow:none;color:var(--tb-ink-2)}
.dsh-mcp-rail-foot .dsh-mcp-entry>.dsh-mcp-btn:hover{background:var(--tb-surface-2);color:var(--tb-ink)}
.dsh-mcp-rail-foot .dsh-mcp-entry-pop{top:auto;bottom:calc(100% + 6px);left:0;right:auto}
.dsh-mcp-stage{flex:1;min-width:0;min-height:0;box-sizing:border-box;display:flex;flex-direction:column;gap:14px;padding:16px 24px 20px;background:var(--tb-canvas);overflow:hidden}
/* 标题栏三列钉死：当前能力标题 | 操作区（右对齐）| 关闭按钮（固定最右）。 */
.dsh-mcp-head{flex:none;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;margin:-16px -24px 0;padding:14px 24px;background:var(--tb-surface);border-bottom:1px solid var(--tb-border);box-shadow:var(--tb-specular)}
.dsh-mcp-title{flex:none;white-space:nowrap;font-size:15px;font-weight:700;line-height:1.25;letter-spacing:-.015em;color:var(--tb-ink)}
.dsh-mcp-stage-title{display:inline-flex;align-items:center;gap:10px;min-width:0}
.dsh-mcp-stage-ico{width:30px;height:30px;flex:none;border-radius:var(--mcp-r-sm);background:var(--tb-accent-soft);border:1px solid var(--tb-accent-ring);color:var(--tb-accent);display:inline-flex;align-items:center;justify-content:center}
.dsh-mcp-stage-name{font-size:17px;font-weight:700;line-height:1.25;letter-spacing:-.02em;color:var(--tb-ink);white-space:nowrap}
.dsh-mcp-head-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;min-width:0}
/* 按钮体系：32px 主规格、28px 紧凑规格，带微高光与清晰轮廓，彻底告别塑料平块。 */
.dsh-mcp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-sm);padding:0 12px;height:32px;background:var(--tb-surface);color:var(--tb-ink);font-size:12.5px;font-weight:500;white-space:nowrap;cursor:pointer;box-shadow:var(--tb-shadow-btn);transition:background .13s,border-color .13s,color .13s,box-shadow .13s}
.dsh-mcp-btn:hover{background:var(--tb-surface-2);border-color:var(--tb-border-strong)}
.dsh-mcp-btn:active{background:var(--tb-surface-hover)}
.dsh-mcp-btn:disabled{opacity:.42;cursor:not-allowed;transform:none;box-shadow:none}
.dsh-mcp-btn.primary{background:var(--tb-accent);border-color:transparent;color:var(--tb-accent-fg);font-weight:600;box-shadow:var(--tb-specular),0 1px 2px var(--tb-accent-ring)}
.dsh-mcp-btn.primary:hover{background:var(--tb-accent-hover)}
.dsh-mcp-btn.icon{width:28px;height:28px;padding:0}
.dsh-mcp-btn.sm{padding:0 10px;height:28px;font-size:12px}
.dsh-mcp-btn.ghost{border-color:transparent;background:transparent;box-shadow:none;color:var(--tb-ink-2)}
.dsh-mcp-btn.ghost:hover{background:var(--tb-surface-2);border-color:transparent;color:var(--tb-ink)}
.dsh-mcp-btn.sel{background:var(--tb-accent-soft);border-color:var(--tb-accent);color:var(--tb-ink)}
.dsh-mcp-btn:focus-visible,
.dsh-mcp-toggle:focus-visible,
.dsh-mcp-eye:focus-visible,
.dsh-mcp-foot-btn:focus-visible,
.dsh-mcp-defer-all:focus-visible,
.dsh-mcp-ctx-back:focus-visible,
.dsh-mcp-ctx-allrow:focus-visible,
.dsh-mcp-ctx-viewswitch button:focus-visible,
.dsh-mcp-ctx-filter button:focus-visible,
.dsh-mcp-tool-filter button:focus-visible,
.dsh-mcp-tool-section-toggle:focus-visible,
.dsh-mcp-tool-group-toggle:focus-visible,
.dsh-mcp-source-tabs button:focus-visible,
.dsh-mcp-compactor-mode:focus-visible{outline:2px solid var(--tb-accent);outline-offset:2px}

/* 分段控件：精密切槽 + 抬升滑块卡片（iOS / Linear 分段手感）。 */
.dsh-mcp-seg{display:inline-flex;gap:2px;padding:3px;flex:none;border-radius:var(--mcp-r-md);background:var(--tb-surface-2);border:1px solid var(--tb-border)}
.dsh-mcp-seg .dsh-mcp-btn{border-color:transparent;background:transparent;box-shadow:none;padding:0 12px;height:26px;font-size:12.5px;border-radius:var(--mcp-r-sm);color:var(--tb-ink-2)}
.dsh-mcp-seg .dsh-mcp-btn:hover{background:var(--tb-surface-hover);color:var(--tb-ink)}
.dsh-mcp-seg .dsh-mcp-btn.sel{background:var(--tb-surface);color:var(--tb-ink);font-weight:600;border-color:var(--tb-border);box-shadow:var(--tb-shadow-btn)}
.dsh-mcp-seg-count{font-size:12px;font-weight:600;padding:0 5px;border-radius:999px;corner-shape:round;background:var(--tb-surface-hover);color:var(--tb-ink-2);line-height:18px}
.dsh-mcp-seg .dsh-mcp-btn.sel .dsh-mcp-seg-count{background:var(--tb-accent-soft);color:var(--tb-accent)}

/* ── 第二行：模式分段 | 作用域药丸 | 连接状态 ─────────────────────────────
   两个能力面共用这一条、共用这个三列节奏（与标题栏同款 grid）。
   三列钉死还有一个理由：右侧那句状态的长短会变（「宿主已连接」↔「skills 服务未就绪」），
   不钉死它就会推着中间的药丸左右晃——这正是标题栏关闭按钮当初漂移的同一个成因。 */
/* 第二行统一 32px 高：模式分段、作用域药丸、连接状态在同一水平线上。 */
.dsh-mcp-sub{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;flex:none;height:32px}
.dsh-mcp-sub-scope{min-width:0;display:flex;align-items:center}
/* ⚠️ 作用域条必须**吃掉中间那一列的剩余宽度**。
   .dsh-mcp-tabs-wrap 自己是 flex:none（它原来是 .dsh-mcp-wrap 这个**列**容器的直接子元素，
   靠 stretch 拿满宽度）。搬进第二行的 grid 之后，中间那列是 minmax(0,1fr)、而它在这个
   flex 行里 flex:none → 收缩到内容宽度，里面的 .dsh-mcp-tabs 的 clientWidth 于是只剩 47px，
   真机上整条只剩一个「…8」按钮（点得到、但作用域一个都看不见）。
   这条是位置与归属变更带来的回归，只有真机 getComputedStyle/clientWidth 看得见。
   （本注释里原本用反引号包了类名——那直接把 MCP_CSS 这个模板字符串**提前截断**了，
     后面的 CSS 全被当成 JS 解析，真机表现是「插件加载失败：mcp is not defined」。
     有 test/panel-css-invariants 的用例守着：样式常量正文里不得出现反引号。） */
.dsh-mcp-sub-scope .dsh-mcp-tabs-wrap{flex:1 1 auto;min-width:0}
.dsh-mcp-runtime{display:inline-flex;align-items:center;gap:5px;flex:none;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-runtime svg{color:var(--mcp-ok)}
.dsh-mcp-runtime.err{color:var(--mcp-err)}
.dsh-mcp-runtime.err svg{color:var(--mcp-err)}

/* ── 列表底栏：统计文本 + 排序/刷新图标组 ────────────────────────────────
   原型的「批量」要一个多选启停的 Host RPC，这一版不做——画一个点了没反应的按钮更糟。 */
.dsh-mcp-side-foot{flex:none;display:flex;align-items:center;gap:6px;border-top:1px solid var(--mcp-line);padding-top:8px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-foot-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.dsh-mcp-foot-spacer{flex:1}
.dsh-mcp-foot-btn{box-sizing:border-box;width:24px;height:24px;flex:none;padding:0;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;border-radius:var(--mcp-r-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .12s,color .12s}
.dsh-mcp-foot-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-mcp-foot-btn:disabled{opacity:.5;cursor:not-allowed}

/* 下拉菜单：「⋯ 更多」与底栏排序共用一个原语。 */
.dsh-mcp-dd{position:relative;display:inline-flex}
.dsh-mcp-dd-pop{position:absolute;top:calc(100% + 5px);right:0;z-index:60;display:flex;flex-direction:column;gap:2px;min-width:136px;width:max-content;max-width:240px;padding:5px;border-radius:var(--mcp-r-lg);background:var(--tb-surface);border:1px solid var(--tb-border);box-shadow:var(--tb-shadow-card-hover);animation:mcpFade .12s ease-out}
.dsh-mcp-dd-item{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--tb-ink);font:inherit;font-size:12px;font-weight:500;line-height:1.35;text-align:left;white-space:nowrap;cursor:pointer;transition:background .12s,color .12s}
.dsh-mcp-dd-item:hover:not(:disabled),.dsh-mcp-dd-item:focus-visible{background:var(--tb-surface-2);outline:none}
.dsh-mcp-dd-item.sel{color:var(--tb-accent);font-weight:600}
.dsh-mcp-dd-item.danger{color:var(--tb-err)}
.dsh-mcp-dd-item.danger:hover:not(:disabled),.dsh-mcp-dd-item.danger:focus-visible{background:var(--tb-err-soft);color:var(--tb-err)}
.dsh-mcp-dd-item:disabled{opacity:.42;cursor:not-allowed}
.dsh-mcp-dd-item svg{flex:none}
.dsh-mcp-dd-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dsh-mcp-dd-sep{height:1px;margin:3px 2px;background:var(--tb-border-soft)}
/* 自定义下拉选择器：替代原生 select，消除系统默认箭头与白底蓝高亮弹层。 */
.dsh-mcp-select{position:relative;display:inline-flex;min-width:0;max-width:100%}
.dsh-mcp-select-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:0;height:32px;padding:0 9px 0 11px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-sm);background:var(--tb-surface);color:var(--tb-ink);font:inherit;font-size:12px;line-height:1.2;text-align:left;cursor:pointer;box-shadow:var(--tb-shadow-btn);transition:border-color .12s,background .12s,box-shadow .12s}
.dsh-mcp-select-btn:hover:not(:disabled){border-color:var(--tb-border-strong);background:var(--tb-surface-2)}
.dsh-mcp-select.open .dsh-mcp-select-btn,.dsh-mcp-select-btn:focus-visible{border-color:var(--tb-accent);box-shadow:0 0 0 2px var(--tb-accent-ring);outline:none}
.dsh-mcp-select-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-mcp-select-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-select-label.is-placeholder{color:var(--tb-ink-3)}
.dsh-mcp-select-chev{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--tb-ink-3);transition:transform .14s}
.dsh-mcp-select.open .dsh-mcp-select-chev{transform:rotate(180deg);color:var(--tb-accent)}
.dsh-mcp-select-pop{position:absolute;top:calc(100% + 4px);left:0;z-index:70;display:flex;flex-direction:column;gap:2px;min-width:100%;width:max-content;max-width:320px;max-height:260px;overflow-y:auto;padding:4px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-md);background:var(--tb-surface);box-shadow:var(--tb-shadow-card-hover);animation:mcpFade .12s ease-out}
.dsh-mcp-select-pop.align-right{left:auto;right:0}
.dsh-mcp-select-opt{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:7px 10px;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--tb-ink-2);font:inherit;font-size:12px;line-height:1.35;text-align:left;white-space:nowrap;cursor:pointer;transition:background .1s,color .1s}
.dsh-mcp-select-opt:hover,.dsh-mcp-select-opt.active{background:var(--tb-surface-2);color:var(--tb-ink)}
.dsh-mcp-select-opt.sel{background:var(--tb-accent-soft);color:var(--tb-ink);font-weight:600}
.dsh-mcp-select-opt-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dsh-mcp-select-check{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--tb-accent)}
/* 底栏的排序按钮在最左，弹层右对齐会跑出卡片外。 */
.dsh-mcp-foot-dd .dsh-mcp-btn.icon{width:24px;height:24px;border-color:transparent;background:transparent;color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-foot-dd .dsh-mcp-btn.icon:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-mcp-foot-dd .dsh-mcp-dd-pop{top:auto;bottom:calc(100% + 8px);right:0;left:auto}
/* 详情操作栏的「⋯」：靠右，与主/次行为同高。 */
.dsh-mcp-d-more{flex:none}
.dsh-mcp-body{display:flex;gap:16px;flex:1;min-height:0}
.dsh-mcp-side{width:316px;min-width:264px;min-height:0;display:flex;flex-direction:column;gap:10px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card);padding:14px;overflow:hidden}
.dsh-mcp-side.embedded{width:auto;min-width:0;flex:1 1 auto;border:0;border-radius:0;background:transparent;box-shadow:none;padding:0;overflow:visible}
.dsh-mcp-search{position:relative;flex:none;min-width:0}
.dsh-mcp-search svg{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--tb-ink-3)}
.dsh-mcp-search input{width:100%;box-sizing:border-box;padding:0 11px 0 34px;height:34px;border-radius:var(--mcp-r-md);border:1px solid var(--tb-border);background:var(--tb-surface-2);color:var(--tb-ink);font-size:12.5px;outline:none;transition:border-color .14s,box-shadow .14s,background .14s}
.dsh-mcp-search input::placeholder{color:var(--tb-ink-3)}
.dsh-mcp-search input:focus{background:var(--tb-surface);border-color:var(--tb-accent);box-shadow:0 0 0 3px var(--tb-accent-ring)}
.dsh-mcp-list{flex:1 1 auto;min-height:52px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin:0 -4px;padding:0 4px}
.dsh-mcp-item{position:relative;flex:none;display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:var(--mcp-r-md);cursor:pointer;border:1px solid transparent;transition:background .13s,border-color .13s,box-shadow .13s}
.dsh-mcp-item:hover{background:var(--tb-surface-2);border-color:var(--tb-border-soft)}
.dsh-mcp-item.sel{background:var(--tb-accent-soft);border-color:var(--tb-accent-ring)}
.dsh-mcp-item.sel::before{content:"";position:absolute;left:0;top:18%;bottom:18%;width:3px;border-radius:2px;background:var(--tb-accent)}
.dsh-mcp-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--mcp-mut);box-shadow:none;corner-shape:round}
.dsh-mcp-dot.connected{background:var(--mcp-ok);box-shadow:0 0 4px color-mix(in srgb,var(--mcp-ok) 55%,transparent)}
.dsh-mcp-dot.failed{background:var(--mcp-err);box-shadow:0 0 6px color-mix(in srgb,var(--mcp-err) 55%,transparent)}
.dsh-mcp-dot.loading{background:var(--mcp-warn);animation:mcpBlink 1.1s infinite}
@keyframes mcpBlink{50%{opacity:.35}}
.dsh-mcp-item-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dsh-mcp-item-name-row{display:flex;align-items:center;gap:7px;min-width:0}
.dsh-mcp-item-name{font-size:12.5px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.1px}
button.dsh-mcp-item-name{align-self:flex-start;max-width:100%;padding:0;border:0;background:transparent;color:inherit;font-family:inherit;line-height:inherit;text-align:start;cursor:pointer}
button.dsh-mcp-item-name:focus-visible,.dsh-mcp-tab:focus-visible,.dsh-skills-local-import:focus-within{outline:2px solid var(--mcp-accent);outline-offset:1px}
.dsh-skills-local-import{position:relative}
.dsh-skills-local-import>input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
/* 状态文本是这一行里唯一会变长的东西：让它自己省略，别去挤芯片。 */
.dsh-mcp-item-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-item-sub{font-size:12px;color:var(--mcp-mut);display:flex;gap:6px;align-items:center;min-width:0;overflow:hidden;white-space:nowrap;flex-wrap:wrap;row-gap:4px}
/* 状态芯片**不收缩**：窄面板下让它自己换行，而不是把 "HTTP" 挤成半截、被后一个芯片盖住。 */
.dsh-mcp-item-sub>.dsh-mcp-chip{flex:none}
/* ⚠️ 子行必须有 min-width:0 + overflow:hidden：它在 flex 列里（.dsh-mcp-item-main 是
   flex:1;min-width:0），只要里面放进任何**不收缩**的长文本（真机踩过：一整条根路径），
   它就会撑破 185px 的单元格并**没有省略号地**硬裁——显示成半截字，看起来像渲染坏了。
   .dsh-mcp-item-name 早就有 ellipsis，子行此前漏了。 */
.dsh-mcp-item-sub>*{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis}
.dsh-mcp-badge{display:inline-flex;align-items:center;padding:1.5px 7px;border-radius:999px;font-size:12px;font-weight:500;line-height:18px;border:1px solid var(--mcp-line);color:var(--mcp-mut);background:var(--mcp-bg-1);corner-shape:round}
.dsh-mcp-badge.dot::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;margin-right:5px;opacity:.85;corner-shape:round}
.dsh-mcp-badge.t-http{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.dsh-mcp-badge.t-stdio{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary)}
.dsh-mcp-badge.s-on{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
.dsh-mcp-badge.s-on.dot::before{background:var(--dsw-alias-state-success-primary)}
.dsh-mcp-badge.s-err.dot::before{background:var(--dsw-alias-state-error-primary)}
.dsh-mcp-badge.s-off{color:var(--mcp-mut);border-color:var(--mcp-line)}
.dsh-mcp-badge.s-err{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
.dsh-mcp-badge.scope-ws{color:var(--mcp-accent);border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent)}
.dsh-mcp-badge.t-defer{color:var(--mcp-accent);border-color:var(--mcp-accent);border-style:dashed;background:transparent}
/* 延迟开关芯片：直接复用「可点的药丸」原语（.dsh-mcp-chip，市场分类就是它）——用户在这块
   UI 里已经学会"药丸 = 可点"，所以它必须长得像药丸，而不是像状态徽标（.dsh-mcp-badge）。
   .sel = 已延迟（accent 边框 + accent 底），与市场里"选中的筛选项"同一套视觉。
   ⚠️ 这段是模板字符串：注释里**不能出现反引号**，否则会提前终止字符串（踩过，整份 CSS 变
   TypeError）。 */
.dsh-mcp-chip.sm{padding:2px 8px;font-size:12px;line-height:18px;gap:4px}
.dsh-mcp-chip.ro{cursor:default}
.dsh-mcp-chip.ro:hover{background:var(--mcp-bg-1);border-color:var(--mcp-line)}
.dsh-mcp-chip.ro.sel:hover{background:var(--dsw-alias-interactive-bg-hover-accent);border-color:var(--mcp-accent)}
.dsh-mcp-chip:focus-visible{outline:1px solid var(--mcp-accent);outline-offset:1px}
.dsh-mcp-detail{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:14px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card);padding:20px 24px;overflow:hidden}
/* 只有正文滚：头与 Tab 行 flex:none，操作栏不再随内容滑走。
   之前 .dsh-mcp-detail 自己 overflow-y:auto，头、操作按钮、Tab 与正文一起滚，
   卡片一多就「滚动一下按钮就没了」。 */
.dsh-mcp-d-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding-right:2px}
/* 非当前页签的卡片直接不参与布局——用 visibility/height 会让正文区留下空洞。
   ⚠️ 选择器**必须**带 .dsh-mcp-detail 前缀。样式表里有两条 .dsh-mcp-card：后面那条
   （市场样式所在的长行）把它定义成 display:flex。单类选择器 .dsh-mcp-pane-off 与它
   同特异性、位置更靠前 → 被压掉，三个页签会同时显示。真机实测就是这样：
   computed display 是 flex，而类名明明挂着。
   这里用 (0,2,0) 压过任何单类规则，位置就不必再依赖先后。 */
.dsh-mcp-detail .dsh-mcp-pane-off{display:none}
.dsh-mcp-d-body>.dsh-mcp-card{flex:none}
.dsh-mcp-item-sub>.dsh-mcp-badge{border-color:transparent;background:transparent;padding-inline:0;color:var(--mcp-mut)}
.dsh-mcp-d-diag{display:flex;flex-direction:column;gap:8px}
.dsh-mcp-d-note{font-size:12px;line-height:18px;color:var(--mcp-mut)}
/* 空状态：图标方块 + 标题 + 一句说明，居中成块（原先是单行灰字，看不出「这里没有东西」
   和「这里加载失败」的区别）。 */
.dsh-mcp-d-empty{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:var(--mcp-mut);font-size:13px;gap:4px;padding:24px 16px}
.dsh-mcp-d-empty>.dsh-mcp-d-actions{margin-top:14px;justify-content:center}
.dsh-mcp-d-empty b{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-mcp-d-empty span{font-size:12px;line-height:18px;color:var(--mcp-mut);max-width:320px}
.dsh-mcp-d-empty::before{content:"";width:26px;height:26px;border-radius:var(--mcp-r-md);background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-d-head{flex:none;display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
/* 详情里的 Tab 行复用作用域那套 .dsh-mcp-tab 原语，但**必须换行而不是横滚**。
   作用域条用「横滚 + ⋯ 弹层」是因为它的条目数不可控；详情页签固定三项、且窄屏下
   横滚条的滚动条是隐藏的——实测 390px 视口下 scrollWidth 431 > clientWidth 309，
   「诊断」会静默跑到屏幕外且没有任何提示。换行则三项永远都在。 */
.dsh-mcp-detail>.dsh-mcp-tabs{flex:none;gap:20px;flex-wrap:wrap;overflow:visible;border-bottom:1px solid var(--mcp-line);padding:0}
.dsh-mcp-detail>.dsh-mcp-tabs>.dsh-mcp-tab{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:8px 0 10px}
.dsh-mcp-detail>.dsh-mcp-tabs>.dsh-mcp-tab.sel{border-bottom-color:var(--mcp-info);background:transparent}
.dsh-mcp-d-name{font-size:19px;font-weight:700;line-height:1.28;letter-spacing:-.02em;color:var(--tb-ink);display:flex;align-items:center;gap:8px;min-width:0;overflow-wrap:anywhere}
.dsh-mcp-d-meta{display:flex;gap:6px;align-items:center;margin-top:8px;flex-wrap:wrap}
.dsh-mcp-d-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dsh-mcp-d-scope-hint{font-size:12px;color:var(--tb-ink-2)}
.dsh-mcp-d-desc{margin:6px 0 0;font-size:12.5px;line-height:1.6;color:var(--tb-ink-2);max-width:72ch;max-height:3.2em;overflow:hidden}
.dsh-mcp-d-description{font-size:12.5px;line-height:1.65;color:var(--tb-ink-2);white-space:pre-wrap;overflow-wrap:anywhere}
.dsh-mcp-d-title{flex:1;min-width:0}
/* 详情内部分区不再套第二层重边框卡片：用干净的区块排版 + 细分割线，消除「框套框」玩具感。 */
.dsh-mcp-card{border:1px solid var(--tb-border-soft);border-radius:var(--mcp-r-md);padding:16px 18px;background:var(--tb-surface-2)}
.dsh-mcp-card h4{margin:0 0 12px;font-size:12px;font-weight:700;color:var(--tb-ink-3);letter-spacing:.05em;text-transform:uppercase;display:flex;align-items:center;gap:8px}
.dsh-mcp-card h4::after{content:"";flex:1;height:1px;background:var(--tb-border);margin-left:2px}
.dsh-mcp-kv{display:grid;grid-template-columns:minmax(104px,auto) minmax(0,1fr);gap:10px 18px;font-size:12.5px;line-height:1.55;word-break:break-all}
.dsh-mcp-kv>*{min-width:0}
.dsh-mcp-kv b{color:var(--mcp-mut);font-weight:500;white-space:normal;overflow-wrap:anywhere}
.dsh-mcp-tools{display:flex;flex-direction:column;gap:5px}
.dsh-mcp-tool{display:flex;gap:9px;padding:7px 9px;border-radius:var(--mcp-r-sm);background:var(--mcp-bg-1);border:1px solid transparent;transition:background .12s,border-color .12s}
.dsh-mcp-tool:hover{border-color:var(--mcp-line);background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-tool-name{font-family:var(--mcp-mono);font-size:12px;color:var(--dsw-alias-brand-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46%}
.dsh-mcp-tool-desc{font-size:12px;color:var(--mcp-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-empty-list{display:flex;align-items:center;justify-content:center;min-height:120px;padding:24px 16px;text-align:center;color:var(--mcp-mut);font-size:12px;line-height:1.65}
/* 遮罩与 DSH 原生弹窗对齐用 --dsw-alias-bg-mask-1（浅色 / 深色主题各自定义透明度），
   --dsw-alias-bg-overlay 在 DSH 里是无透明度的实色，直接拿来铺满全屏会变成不透明蒙版。
   这里只换遮罩背景，面板/对话框本身仍用各自的 --mcp-bg-*，不受影响。 */
.dsh-mcp-overlay{position:fixed;inset:0;background:var(--dsw-alias-bg-mask-1);display:flex;align-items:center;justify-content:center;z-index:200;padding:12px;animation:mcpFade .15s ease-out}
.dsh-mcp-whatsnew{box-sizing:border-box;width:min(500px,92vw);background:var(--tb-surface);color:var(--tb-ink);border:0;border-radius:var(--mcp-r-panel);padding:24px;box-shadow:var(--dsw-elevation-prominent);animation:mcpPop .2s cubic-bezier(.2,0,0,1)}
.dsh-mcp-whatsnew-head{display:flex;flex-direction:column;gap:4px;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid var(--tb-border-soft)}
.dsh-mcp-whatsnew-head b{font-size:16.5px;font-weight:700;letter-spacing:-.015em;color:var(--tb-ink)}
.dsh-mcp-whatsnew-head span{font-size:12.5px;color:var(--tb-ink-2)}
.dsh-mcp-whatsnew-body{display:flex;flex-direction:column;gap:12px;max-height:52vh;overflow-y:auto}
.dsh-mcp-whatsnew-entry{display:flex;flex-direction:column;gap:8px}
.dsh-mcp-whatsnew-ver{font-size:12px;font-weight:700;color:var(--tb-accent);letter-spacing:.03em}
.dsh-mcp-whatsnew-item{display:flex;gap:10px;font-size:13px;line-height:1.65;color:var(--tb-ink)}
.dsh-mcp-whatsnew-code{padding:1px 6px;border-radius:var(--mcp-r-xs);background:var(--tb-surface-2);border:1px solid var(--tb-border);font-family:var(--mcp-mono);font-size:12px;color:var(--tb-ink)}
.dsh-mcp-whatsnew-dot{flex:none;color:var(--tb-accent);font-weight:700}
.dsh-mcp-whatsnew-where{display:block;margin-top:4px;width:fit-content;padding:1px 8px;border-radius:999px;background:var(--tb-surface-2);border:1px solid var(--tb-border-soft);color:var(--tb-ink-2);font-size:12px;line-height:18px;white-space:nowrap;corner-shape:round}
.dsh-mcp-whatsnew-foot{display:flex;justify-content:flex-end;margin-top:18px;padding-top:14px;border-top:1px solid var(--tb-border-soft)}
.dsh-mcp-modal{box-sizing:border-box;display:flex;flex-direction:column;width:580px;max-width:92vw;max-height:88dvh;overflow:hidden;background:var(--tb-surface);color:var(--tb-ink);border:0;border-radius:var(--mcp-r-panel);padding:0;box-shadow:var(--dsw-elevation-prominent);animation:mcpPop .2s cubic-bezier(.2,0,0,1)}
.dsh-mcp-modal-head{display:flex;align-items:center;gap:12px;flex:none;padding:18px 22px 14px;border-bottom:1px solid var(--tb-border-soft);background:var(--tb-surface-2)}
.dsh-mcp-modal h3{flex:1;min-width:0;margin:0;font-size:15.5px;line-height:1.4;font-weight:700;letter-spacing:-.015em;color:var(--tb-ink);overflow-wrap:anywhere}
.dsh-mcp-modal-body{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:18px 22px 20px}
.dsh-mcp-field{margin-bottom:14px}
.dsh-mcp-field>label{display:block;font-size:12px;color:var(--mcp-mut);margin-bottom:6px;font-weight:500}
/* Note: 布局与滚动边界见 .agents/notes/implemented/2026-11-05-extension-center-workbench.md；控制边界见 2026-11-04-compact-tool-preview.md
   -- 工具加载工作区 -----------------------------------------------------------
   这是一个工作台，不是设置卡片堆：顶部给上下文，正文给决策，底部给提交。
   颜色、几何和层级全部从 DSH 主题令牌来；平面分隔用发丝线，抬升表面才用阴影。 */
.dsh-mcp-tool-loading-page{display:flex;flex:1;min-height:0;flex-direction:column;overflow:hidden}
.dsh-mcp-tool-scroll{flex:1 1 auto;min-height:128px;overflow-y:auto;overflow-x:hidden;padding:0 2px 2px 0}
/* 固定区域：参数、概览、工具条不滚；只有工具列表滚。
   ⚠️ 它必须**可压缩**（flex-shrink:1）且自带滚动条：真机上它曾经是 flex:none，一有内容
   长高就把下面那个 flex:1 的滚动区挤成 0 高——工具列表从此滚不到（用户原话："挤压的下面
   都滚动不了"）。修"把长内容搬走"只解决了这一次，把不可压缩改成可压缩才解决这一类。 */
.dsh-mcp-tool-fixed{flex:0 0 auto;max-height:64%;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain}
.dsh-mcp-tool-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:0 0 10px}
.dsh-mcp-tool-hero-copy{min-width:0}
.dsh-mcp-tool-title{margin:0;font-size:16px;font-weight:650;line-height:1.3;letter-spacing:0}
/* 概览条：一排小胶囊。第一版是四张大卡，占掉首屏却只回答四个数；页面真正要回答的是
   “哪台服务器的哪些工具该常驻”，所以数字压成一行，把高度还给列表。 */
.dsh-mcp-tool-overview{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 2px}
.dsh-mcp-tool-stat{display:inline-flex;align-items:center;gap:6px;min-width:0;padding:4px 11px;border:1px solid var(--mcp-line);border-radius:999px;corner-shape:round;background:var(--mcp-well)}
.dsh-mcp-tool-stat-mark{width:7px;height:7px;flex:none;border-radius:50%;corner-shape:round;background:var(--mcp-mut)}
.dsh-mcp-tool-stat-mark.resident{background:var(--mcp-ok)}
.dsh-mcp-tool-stat-mark.deferred{background:var(--mcp-accent)}
.dsh-mcp-tool-stat-mark.protected{background:var(--mcp-warn)}
.dsh-mcp-tool-stat-value{font-size:13px;font-weight:680;line-height:1.1;font-variant-numeric:tabular-nums}
.dsh-mcp-tool-stat-copy{min-width:0;display:inline-flex;align-items:center;gap:5px}
.dsh-mcp-tool-stat-label{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:1.3;white-space:nowrap}
.dsh-mcp-tool-stat-note{display:none}
/* 搜索参数固定在顶部：它是 ToolSearch 的核心配置（一次返回几条、目录多大、已发现集能留多久），
   默认可见、不折叠。它管的是 tool_search 本身，不是“这个工具要不要常驻”。 */
.dsh-mcp-tool-params{padding:14px 16px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card);margin-bottom:4px}
.dsh-mcp-tool-params-title{margin:0 0 10px;font-size:13px;font-weight:650;line-height:1.35}
.dsh-mcp-tool-params-note{color:var(--mcp-mut);font-size:12px;line-height:1.4}
.dsh-mcp-tool-params-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
/* 体检是一段要读的文字，不跟控件挤一格：单独占一行，用一条细分隔线跟控件区开。 */
.dsh-mcp-tool-facts{margin-top:14px;padding-top:10px;border-top:.5px solid var(--mcp-line);display:grid;gap:3px}
/* 参数一格：**标签在上、控件在下**（竖排保证标签永远单行不挤压）；
   三个参数平铺三列，保证卡片高度紧凑。 */
.dsh-mcp-tool-param{display:flex;flex-direction:column;align-items:stretch;gap:6px;min-width:0}
.dsh-mcp-tool-param-label{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%;white-space:nowrap;color:var(--tb-ink);font-size:12px;font-weight:600;line-height:1.35;overflow:hidden;text-overflow:ellipsis}
.dsh-mcp-tool-param-inline{display:flex;align-items:center;gap:8px;width:100%;min-width:0}
.dsh-mcp-tool-param-inline input{flex:1 1 0;min-width:64px}
.dsh-mcp-tool-param input[type='number']{width:100%;min-width:0;box-sizing:border-box;padding:0 10px;height:32px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-md);background:var(--tb-surface-2);color:var(--tb-ink);font:inherit;font-size:12px;line-height:1.35;outline:none;font-variant-numeric:tabular-nums;transition:border-color .12s,box-shadow .12s,background .12s}
.dsh-mcp-tool-param input[type='number']:hover:not(:disabled){border-color:var(--tb-border-strong)}
.dsh-mcp-tool-param input[type='number']:focus{background:var(--tb-surface);border-color:var(--tb-accent);box-shadow:0 0 0 2px var(--tb-accent-ring)}
.dsh-mcp-tool-param input:disabled{opacity:.5;cursor:not-allowed}
.dsh-mcp-tool-param-saved{margin:8px 0 0;color:var(--mcp-ok);font-size:12px;line-height:1.4}
/* 工具条：搜索 + 分段筛选。筛选用与顶栏能力层同一形态的浅槽分段控件——
   「看到哪一面」在面板里已经长这样，工具页不再发明第二种筛选长相。 */
.dsh-mcp-tool-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 0 10px}
.dsh-mcp-tool-toolbar .dsh-mcp-search{flex:1;min-width:180px}
.dsh-mcp-tool-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none}
.dsh-mcp-tool-filter-label{color:var(--mcp-mut);font-size:12px;font-weight:600}
.dsh-mcp-tool-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:16px 2px 6px;border-bottom:.5px solid var(--mcp-line);margin-bottom:8px}
.dsh-mcp-tool-section-toggle{display:flex;align-items:center;gap:6px;min-width:0;border:0;background:transparent;color:inherit;font:inherit;padding:0;cursor:pointer}
.dsh-mcp-tool-section-toggle:hover h4{color:var(--mcp-accent)}
.dsh-mcp-tool-section-toggle h4{pointer-events:none}
.dsh-mcp-tool-section-head:first-child{padding-top:2px}
.dsh-mcp-tool-section-head h4{margin:0;font-size:12px;font-weight:650;line-height:1.35;letter-spacing:.1px}
.dsh-mcp-tool-banner{margin:8px 0 0;padding:7px 10px;border:.5px solid var(--dsw-alias-state-warn-primary);border-radius:var(--mcp-r-md);background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.5}
.dsh-mcp-tool-hint{color:var(--mcp-mut);font-size:12px;line-height:1.4;padding:0 0 6px}
.dsh-mcp-tool-filter{display:inline-flex;gap:2px;flex:none;padding:3px;border-radius:var(--mcp-r-lg);background:var(--mcp-well);border:.5px solid var(--mcp-line)}
.dsh-mcp-tool-filter button{display:inline-flex;align-items:center;gap:5px;border:0;border-radius:var(--mcp-r-md);background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.3;padding:5px 11px;cursor:pointer;white-space:nowrap}
.dsh-mcp-tool-filter button[aria-pressed='true']{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font-weight:650}
/* 卡片网格：每张卡自带边框与底色，行间不再用发丝线分隔——线上排名字曾是
   「密密麻麻一整片」观感的来源；卡片之间的 8px 空隙就是分组。 */
.dsh-mcp-tool-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
/* 组：一台服务器一张卡包住它的工具。组头常驻在滚动区顶部（sticky），滚到 700 行时
   仍能看见“这是哪台服务器 + 整台默认是什么”。 */
.dsh-mcp-tool-groups{display:flex;flex-direction:column;gap:10px}
.dsh-mcp-tool-group{border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card);overflow:clip}
.dsh-mcp-tool-group-head{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;padding:10px 14px;background:var(--tb-surface-2)}
.dsh-mcp-tool-group.open .dsh-mcp-tool-group-head{border-bottom:.5px solid var(--mcp-line)}
.dsh-mcp-tool-group-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;padding:0}
.dsh-mcp-tool-group-name{overflow:hidden;font-size:12px;font-weight:650;line-height:1.4;white-space:nowrap;text-overflow:ellipsis}
.dsh-mcp-tool-group-count{flex:none;padding:0 7px;border-radius:999px;corner-shape:round;background:var(--mcp-line);color:var(--mcp-mut);font-size:12px;font-weight:650;line-height:18px;font-variant-numeric:tabular-nums}
.dsh-mcp-tool-group-summary{min-width:0;overflow:hidden;color:var(--mcp-mut);font-size:12px;white-space:nowrap;text-overflow:ellipsis}
.dsh-mcp-tool-group-only{flex:none;border:0;background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.4;padding:2px 4px;cursor:pointer;white-space:nowrap}
.dsh-mcp-tool-group-default{flex:none;color:var(--mcp-mut);font-size:12px;line-height:1.4;white-space:nowrap}
.dsh-mcp-tool-group-only:hover{color:var(--mcp-accent)}
.dsh-mcp-tool-group .dsh-mcp-tool-list{padding:8px 10px 10px}
.dsh-mcp-tool-group .dsh-mcp-tool-row{content-visibility:auto;contain-intrinsic-size:auto 92px}
/* ── 自定义分组与批量（DESIGN §16/§18）──────────────────────────────── */
/* 复选框放进已有的一行（行头 / 组头），不新增行高；窄屏由组头的 flex-wrap 接手。 */
.dsh-mcp-tool-check{flex:none;width:14px;height:14px;margin:0;accent-color:var(--mcp-accent);cursor:pointer}
.dsh-mcp-tool-row.is-selected{border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent)}
/* 动作条固定在滚动区上方：长列表里选完半屏看不到动作条等于没有。 */
.dsh-mcp-tool-batch{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-2)}
.dsh-mcp-tool-batch-count{flex:none;color:var(--mcp-mut);font-size:12px;line-height:1.4;white-space:nowrap;font-variant-numeric:tabular-nums}
.dsh-mcp-tool-batch-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.dsh-mcp-tool-join .dsh-mcp-select-btn{height:28px;padding:0 8px 0 10px;font-size:12px;border-radius:var(--mcp-r-md)}
/* "N 个在自定义分组里"：少了的工具要有去处，不能凭空消失。 */
.dsh-mcp-tool-group-moved{flex:none;color:var(--mcp-mut);font-size:12px;line-height:1.4;white-space:nowrap;border-bottom:1px dotted var(--mcp-line)}
.dsh-mcp-tool-empty{padding:8px 2px;color:var(--mcp-mut);font-size:12px;line-height:1.5}
.dsh-mcp-tool-section-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
@media (max-width:480px){
  .dsh-mcp-tool-batch-count{white-space:normal}
  .dsh-mcp-tool-batch-actions{margin-left:0;width:100%}
}
.dsh-mcp-tool-scope{display:flex;align-items:center;gap:8px;min-width:0;padding:0 0 8px}
.dsh-mcp-tool-scope-label{flex:none;color:var(--mcp-mut);font-size:12px;font-weight:600}
.dsh-mcp-tool-scope .dsh-mcp-tabs-wrap{flex:1;min-width:0}
.dsh-mcp-tool-focus{display:flex;align-items:center;gap:8px;margin:0 0 8px;padding:6px 10px;border:.5px solid var(--mcp-accent);border-radius:var(--mcp-r-md);background:var(--dsw-alias-interactive-bg-hover-accent);font-size:12px;line-height:1.4}
.dsh-mcp-tool-focus span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-tools-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
/* 行 = 卡片：第 1 行 名称+中文短名+ⓘ | 常驻/按需分段；第 2 行 说明（截断，全文在 title）。
   说明截断是有意的：这页的决定是「加载方式」，说明只是辨认工具用的线索，
   整段铺开会让 34 张卡高低不一、网格错位。 */
.dsh-mcp-tool-row{position:relative;display:flex;flex-direction:column;gap:5px;margin:0;padding:10px 12px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-1);transition:border-color .12s,background .12s}
.dsh-mcp-tool-row.is-changed{border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent)}
.dsh-mcp-tool-row.is-overridden{border-color:var(--dsw-alias-border-l3)}
.dsh-mcp-tool-head{display:flex;align-items:center;gap:8px;justify-content:space-between}
.dsh-mcp-tool-override{flex:none;padding:1px 6px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--mcp-accent);font-size:12px;font-weight:650;line-height:18px}
.dsh-mcp-tool-info{display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.dsh-mcp-tool-row .dsh-mcp-tool-name{flex:0 1 auto;max-width:100%;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font-family:var(--mcp-mono);font-size:12px;font-weight:650;line-height:1.4;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-tool-alias{min-width:0;overflow:hidden;color:var(--mcp-mut);font-size:12px;line-height:1.4;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-tool-desc{display:-webkit-box;overflow:hidden;color:var(--mcp-mut);font-size:12px;line-height:1.45;-webkit-box-orient:vertical;-webkit-line-clamp:2}
/* 常驻/按需：行内的选择控件与工具条的筛选分段同形同尺寸，差别只在选中色——
   常驻读语义绿、按需读 accent，与概览条的两个圆点一一对应。 */
.dsh-mcp-tool-pick{display:inline-flex;gap:2px;flex:none;padding:2px;border-radius:var(--mcp-r-md);background:var(--mcp-well);border:.5px solid var(--mcp-line-soft)}
.dsh-mcp-tool-pick button{border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.3;padding:4px 10px;cursor:pointer;white-space:nowrap}
.dsh-mcp-tool-pick button:disabled{opacity:.55;cursor:not-allowed}
.dsh-mcp-tool-pick button[aria-pressed='true']{font-weight:650}
.dsh-mcp-tool-pick button[aria-pressed='true'].is-resident{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}
.dsh-mcp-tool-pick button[aria-pressed='true'].is-deferred{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--mcp-accent)}
.dsh-mcp-tool-pick button[aria-pressed='true'].is-inherit{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-mcp-tool-pick button:focus-visible{outline:1px solid var(--mcp-accent);outline-offset:1px}
/* 保存栏常驻底栏：左边一句话说清「改了几个/改完何时生效」，右边放弃+保存。
   改动徽标与脏行卡片同色同圆点——底部 promised 的改动数与列表里高亮的卡互相对得上。 */
.dsh-mcp-tool-save{display:flex;align-items:center;gap:10px;flex:none;margin-top:2px;padding:10px 12px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-2)}
.dsh-mcp-tool-save-hint{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;font-size:12px;line-height:1.4;color:var(--mcp-mut)}
.dsh-mcp-tool-save-dirty{display:inline-flex;align-items:center;gap:5px;flex:none;padding:1.5px 8px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--mcp-accent);font-size:12px;font-weight:650;line-height:18px;font-variant-numeric:tabular-nums}
.dsh-mcp-tool-save-spacer{flex:1}
.dsh-mcp-tool-save-actions{display:flex;align-items:center;gap:8px;flex:none}
.dsh-mcp-tool-loading-page .dsh-mcp-d-err{margin:12px 0 0}
@media (hover:hover){
  .dsh-mcp-tool-filter button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .dsh-mcp-tool-row:hover{border-color:var(--dsw-alias-border-l3)}
  .dsh-mcp-tool-row.is-changed:hover{border-color:var(--mcp-accent)}
  .dsh-mcp-tool-pick button:not([aria-pressed='true']):hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
}
/* 761–980px：两列会把 MCP 工具名压到只剩几个字（实测 800px 下 mcp__jsh...），
   而名字是找工具的唯一线索。这一档改成单列；真正的窄屏规则在 760px 下。 */
@media (max-width:980px){
  .dsh-mcp-tool-list{grid-template-columns:minmax(0,1fr)}
}
@media (max-width:760px){
  .dsh-mcp-tool-hero{display:block;padding-bottom:8px}
  /* 窄屏：组头与工具行都改成“名字一行、控件下一行”。
     共享一行时 430px 下面包屑只剩 4 个字（实测 "chro..." / "mcp__js..."）——
     名字是找工具的唯一线索，宁可多一行也不能截。 */
  .dsh-mcp-tool-group-head{flex-wrap:wrap;row-gap:6px}
  .dsh-mcp-tool-group-toggle{flex:1 1 100%;flex-wrap:wrap;row-gap:4px}
  .dsh-mcp-tool-group-summary{flex-basis:100%;order:3}
  .dsh-mcp-tool-group-only{display:none}
  .dsh-mcp-tool-head{flex-wrap:wrap;row-gap:6px}
  .dsh-mcp-tool-info{flex-basis:100%}
  .dsh-mcp-tool-stat-value{font-size:12px}
  .dsh-mcp-tool-params-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .dsh-mcp-tool-param-label{font-size:12px}
  .dsh-mcp-tool-param:last-child{grid-column:1 / -1}
  .dsh-mcp-tool-toolbar{align-items:stretch;flex-direction:column}
  .dsh-mcp-tool-toolbar .dsh-mcp-search{width:100%}
  .dsh-mcp-tool-filter{width:100%;justify-content:space-between}
  .dsh-mcp-tool-filter button{flex:1;padding-inline:6px}
  .dsh-mcp-tool-list{grid-template-columns:minmax(0,1fr)}
  .dsh-mcp-tool-save{align-items:stretch;flex-direction:column;gap:8px}
  .dsh-mcp-tool-save-spacer{display:none}
  .dsh-mcp-tool-save-actions{justify-content:flex-end}
}
/* 参数说明标记（C2）：短标签旁挂一个「?」，悬停/聚焦展示完整说明。 */
.dsh-mcp-hint{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;padding:0;margin-left:5px;flex:none;color:var(--tb-ink-3);vertical-align:middle;cursor:help;border-radius:50%;corner-shape:round;background:var(--tb-surface-2);border:1px solid var(--tb-border-soft);font:inherit;appearance:none;transition:color .12s,background .12s,border-color .12s}
.dsh-mcp-hint:hover,.dsh-mcp-hint:focus-visible{color:var(--tb-accent);background:var(--tb-accent-soft);border-color:var(--tb-accent-ring)}
.dsh-mcp-hint:focus-visible{outline:1px solid var(--tb-accent);outline-offset:1px}
.dsh-mcp-hint-popover{position:fixed;z-index:1200;box-sizing:border-box;max-width:min(280px,calc(100vw - 24px));padding:7px 9px;border:1px solid var(--tb-border-strong);border-radius:var(--mcp-r-md);background:var(--tb-surface);color:var(--tb-ink);box-shadow:var(--tb-shadow-card);font-size:12px;font-weight:400;line-height:1.45;white-space:normal;pointer-events:none}
/* 开关关掉时输入框置灰（disabled）：可见、不可改、不生效——不卸载，避免表单跳动。 */
.dsh-mcp-field input:disabled{opacity:.45;cursor:not-allowed}
.dsh-mcp-field input,.dsh-mcp-field textarea{width:100%;box-sizing:border-box;padding:0 11px;height:32px;border-radius:var(--mcp-r-md);border:1px solid var(--mcp-line);background:var(--mcp-bg-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none;transition:border-color .1s,box-shadow .1s}
.dsh-mcp-field .dsh-mcp-select{width:100%}
.dsh-mcp-field .dsh-mcp-select-btn{width:100%;height:32px;font-size:12.5px}
.dsh-mcp-field textarea{padding:8px 11px;height:auto;min-height:72px}
.dsh-mcp-field input::placeholder{color:var(--mcp-mut)}
.dsh-mcp-field input:focus,.dsh-mcp-field textarea:focus{border-color:var(--mcp-accent);box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-hover-accent)}
.dsh-mcp-radio-row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.dsh-mcp-radio-row label{display:flex;align-items:center;gap:8px;margin:0;border:1px solid var(--tb-border);border-radius:var(--mcp-r-md);padding:9px 12px;background:var(--tb-surface);color:var(--tb-ink);cursor:pointer;font-size:12.5px;transition:border-color .12s,background .12s,box-shadow .12s}
.dsh-mcp-radio-row label:hover{border-color:var(--tb-border-strong);background:var(--tb-surface-2)}
.dsh-mcp-radio-row label.sel{border-color:var(--tb-accent);background:var(--tb-accent-soft);box-shadow:0 0 0 1px var(--tb-accent-ring)}
.dsh-mcp-radio-row input[type='radio']{width:15px;height:15px;flex:none;margin:0;padding:0;appearance:none;-webkit-appearance:none;border:1.5px solid var(--tb-border-strong);border-radius:50%;background:var(--tb-surface);position:relative;cursor:pointer;transition:border-color .12s,background .12s,box-shadow .12s;corner-shape:round}
.dsh-mcp-radio-row input[type='radio']:checked{border-color:var(--tb-accent);background:var(--tb-accent);box-shadow:inset 0 0 0 3px var(--tb-surface)}
.dsh-mcp-radio-row input[type='radio']:hover{border-color:var(--tb-accent)}
.dsh-mcp-radio-row input[type='radio']:focus-visible{outline:2px solid var(--tb-accent-ring);outline-offset:2px}
.dsh-mcp-kv-edit{display:grid;grid-template-columns:38% 1fr auto;gap:8px;margin-bottom:8px;align-items:center}
.dsh-mcp-kv-edit input{width:100%;min-width:0;box-sizing:border-box}
.dsh-mcp-input-action{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:start}.dsh-mcp-input-action textarea{min-width:0}.dsh-mcp-kv-row-actions{display:flex;gap:5px;align-items:center;height:34px}.dsh-mcp-inline-icon{box-sizing:border-box;width:34px!important;height:34px!important;padding:0!important;flex:none}
.dsh-mcp-kv-del{box-sizing:border-box;width:34px;height:34px;padding:0!important;display:inline-flex;align-items:center;justify-content:center;flex:none}
.dsh-mcp-secret{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%}.dsh-mcp-secret-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre-wrap;word-break:break-all}.dsh-mcp-secret-btn{width:24px;height:24px;flex:none;padding:0;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-sm);background:var(--dsw-alias-button-elevated-fill);color:var(--mcp-mut);cursor:pointer}.dsh-mcp-secret-btn:hover{color:var(--dsw-alias-label-primary);border-color:var(--mcp-accent)}.dsh-mcp-secret-list{display:flex;flex-direction:column;gap:5px;min-width:0}.dsh-mcp-secret-row{display:grid;grid-template-columns:minmax(0,40%) minmax(0,1fr);gap:8px;align-items:center;min-width:0}.dsh-mcp-secret-row b{min-width:0;overflow-wrap:anywhere}.dsh-mcp-log{margin-top:10px;padding:9px 11px;border-left:3px solid var(--mcp-err);background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--mcp-err);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word}.dsh-mcp-log.warn{border-left-color:var(--mcp-warn);color:var(--mcp-warn);background:var(--dsw-alias-state-warn-tertiary)}
.dsh-mcp-kv-add{display:flex;justify-content:flex-end;margin-top:2px}
.dsh-mcp-kv-del{border:1px solid var(--mcp-line);background:var(--dsw-alias-button-elevated-fill);color:var(--mcp-mut);cursor:pointer;font-size:14px;padding:3px 9px;border-radius:var(--mcp-r-sm);line-height:18px;transition:color .12s,background .12s,border-color .12s}
.dsh-mcp-kv-del:hover{color:var(--mcp-err);background:var(--dsw-alias-interactive-bg-hover-danger);border-color:var(--dsw-alias-state-error-primary)}
.dsh-mcp-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:14px 20px;flex:none;border-top:1px solid var(--mcp-line);background:var(--mcp-bg-2);flex-wrap:wrap}
.dsh-mcp-advanced{margin-top:14px}.dsh-mcp-check{display:flex!important;align-items:center;gap:8px;margin:9px 0!important;color:var(--dsw-alias-label-primary)!important}.dsh-mcp-check input{width:auto!important}.dsh-mcp-number-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.dsh-mcp-number-grid .dsh-mcp-field{margin-bottom:0}.dsh-mcp-import-preview{font-size:12px;line-height:1.6;color:var(--mcp-mut);white-space:pre-wrap}.dsh-mcp-import-json{min-height:220px;resize:vertical;font-family:var(--mcp-mono)!important}
.dsh-mcp-check-list{display:flex;flex-direction:column;gap:3px;max-height:180px;overflow-y:auto;padding:3px;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-1)}
.dsh-mcp-check-row{display:flex;align-items:center;gap:8px;padding:5px 7px;border-radius:var(--mcp-r-sm);font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dsh-mcp-check-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-check-row input{width:auto;flex:none;margin:0}
.dsh-mcp-check-name{font-weight:600;overflow-wrap:anywhere}
.dsh-mcp-check-meta{margin-left:auto;flex:none;font-size:12px;color:var(--mcp-mut)}
.dsh-mcp-check-toolbar{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:12px;color:var(--mcp-mut)}
.dsh-mcp-copy-target{width:100%}
.dsh-mcp-copy-target .dsh-mcp-select-btn{width:100%;height:34px;font-size:12.5px}
.dsh-mcp-source-box{margin:0 0 14px;flex:none}.dsh-mcp-source-list{display:flex;flex-direction:column;gap:6px;max-height:186px;overflow-y:auto;margin-top:7px}.dsh-mcp-source-row{box-sizing:border-box;display:flex;flex-direction:column;gap:3px;width:100%;padding:8px 10px;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:1.45;text-align:left;cursor:pointer;transition:border-color .12s,background .12s}.dsh-mcp-source-row:hover:not(:disabled){border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}.dsh-mcp-source-row.sel{border-color:var(--mcp-accent);background:var(--mcp-bg-2)}.dsh-mcp-source-row:disabled{cursor:default;opacity:.7}.dsh-mcp-source-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}.dsh-mcp-source-name{font-weight:600}.dsh-mcp-source-path{font-family:var(--mcp-mono);font-size:12px;color:var(--dsw-alias-brand-text);overflow-wrap:anywhere}.dsh-mcp-source-detail{font-size:12px;color:var(--mcp-mut);overflow-wrap:anywhere}.dsh-mcp-source-note{font-size:12px;color:var(--mcp-mut)}.dsh-mcp-source-warn{font-size:12px;color:var(--mcp-warn)}
.dsh-mcp-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:var(--dsw-alias-toast-bg);backdrop-filter:blur(10px);border:0;color:var(--dsw-alias-label-primary);padding:10px 18px;border-radius:var(--mcp-r-lg);font-size:12.5px;z-index:300;box-shadow:var(--dsw-shadow-lv3);max-width:70vw;animation:mcpPop .16s ease-out}
.dsh-mcp-toast.err{border:1px solid var(--dsw-alias-state-error-primary)}
.dsh-mcp-toast.ok{border:1px solid var(--dsw-alias-state-success-primary)}
.dsh-mcp-toggle{position:relative;width:34px;height:19px;box-sizing:border-box;border-radius:999px;border:0;cursor:pointer;background:var(--dsw-alias-border-l3);transition:background .18s,border-color .18s;flex:none;box-shadow:none;corner-shape:round}
.dsh-mcp-toggle[aria-checked='true']{background:var(--mcp-accent);border-color:transparent}
.dsh-mcp-toggle:disabled{opacity:.65;cursor:not-allowed}
.dsh-mcp-toggle::after{content:"";position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:left .18s,background .18s;box-shadow:none;corner-shape:round}
.dsh-mcp-toggle[aria-checked='true']::after{left:17px;background:var(--dsw-alias-label-primary-foreground)}
.dsh-mcp-d-err{font-size:12.5px;color:var(--mcp-err);margin-top:8px;white-space:pre-wrap}
/* 悬浮按钮：外框尺寸必须恰好是 JS 里 FAB_SIZE 的值（拖拽边界与默认位置按它算，
   client.js 的 clampFabPos/defaultFabPos）。border-box 让这个等式不受边框影响——
   之前是 1px 边框 + content-box，渲染出 52px 而 JS 按 50px 夹取，右/下边缘会差 2px；
   现在去掉边框（抬升表面改成 elevation 阴影）+ border-box，两边一致且不会再漂。 */
/* 浮动按钮：48px 圆角矩形，圆角跟随主题，hover 用 translateY(-2px) + elevation 加深，
   不再 scale(1.05)。原 50px 正圆 + scale 放大像「游戏按钮」，与面板气质不符。 */
.dsh-mcp-fab{position:fixed;right:22px;bottom:22px;box-sizing:border-box;width:48px;height:48px;border-radius:var(--mcp-r-lg);border:0;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);cursor:grab;user-select:none;display:flex;align-items:center;justify-content:center;box-shadow:var(--dsw-elevation-panel);z-index:190;touch-action:none;transition:transform .15s cubic-bezier(.2,0,0,1),background .15s,box-shadow .15s;pointer-events:auto}
.dsh-mcp-fab:hover{transform:translateY(-2px);background:var(--dsw-alias-button-primary-hover);box-shadow:var(--dsw-elevation-prominent)}
.dsh-mcp-fab:active{transform:translateY(0)}
.dsh-mcp-fab svg{width:20px;height:20px}
.dsh-mcp-panel-overlay{position:fixed;inset:0;background:var(--dsw-alias-bg-mask-1);display:flex;align-items:center;justify-content:center;z-index:180;padding:20px;pointer-events:auto;animation:mcpFade .14s ease-out}
.dsh-mcp-panel{box-sizing:border-box;width:min(1340px,95vw);height:min(900px,91vh);background:var(--tb-canvas);border:0;border-radius:var(--mcp-r-panel);box-shadow:var(--dsw-elevation-prominent);display:flex;flex-direction:column;overflow:hidden;animation:mcpPop .2s cubic-bezier(.2,0,0,1)}
.dsh-mcp-panel:focus{outline:none}
.dsh-mcp-modal:focus{outline:none}
.dsh-mcp-panel .dsh-mcp-wrap{height:100%;min-height:0;padding:0}
.dsh-mcp-filters{flex:none;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;align-items:center}
/* 控件收起、只剩一键动作时（项目作用域条目 ≤6）：单列 + 靠右，与有 select 时按钮的位置一致。 */
.dsh-mcp-filters.bare{grid-template-columns:auto;justify-content:end}
/* 「全部延迟」主按钮：放在过滤器行右侧（原本大片空白），必须是列表第一屏就可见的——
   曾经它在底栏，服务器一多就滚出视野，用户根本找不到这个功能。 */
.dsh-mcp-filters>.dsh-mcp-defer-all{grid-column:1 / -1;justify-self:end}
/* 「全部延迟」：**强调描边**而不是实心填色。
   它原来是实心品牌色，与顶栏「新增 MCP」、详情页「启用/停用」抢同一个主视觉权重——
   一屏里三个实心主按钮，读者反而不知道哪个是这一步该做的。操作没变，只是不再抢焦点；
   悬停时才填一层浅品牌底，点击反馈仍然明确。 */
.dsh-mcp-defer-all{display:inline-flex;align-items:center;gap:5px;padding:0 11px;height:32px;border-radius:var(--mcp-r-sm);border:1px solid var(--mcp-accent);background:transparent;color:var(--mcp-accent);font:inherit;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .12s,opacity .1s}
.dsh-mcp-defer-all:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-accent)}
.dsh-mcp-defer-all:disabled{opacity:.45;cursor:not-allowed}
.dsh-mcp-defer-all svg{width:12px;height:12px;flex:none}
.dsh-mcp-filters .dsh-mcp-select{width:100%}
.dsh-mcp-filters .dsh-mcp-select-btn{height:32px;padding:0 8px 0 10px;font-size:12px;border-radius:var(--mcp-r-md);background:var(--tb-surface-2);box-shadow:none}
.dsh-mcp-filters .dsh-mcp-select-btn:hover:not(:disabled){background:var(--tb-surface)}
.dsh-mcp-tool{flex-direction:column;padding:0;gap:0}
.dsh-mcp-tool-head{display:flex;align-items:center;gap:9px;padding:7px 9px;border-radius:var(--mcp-r-sm)}
.dsh-mcp-tool-head.interactive{cursor:pointer}
.dsh-mcp-tool-head.interactive:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-tool-head.interactive:focus-visible{outline:1px solid var(--mcp-accent);outline-offset:-1px}
.dsh-mcp-tool-body{padding:2px 9px 10px;display:flex;flex-direction:column;gap:8px}
.dsh-mcp-params{display:flex;flex-direction:column;gap:6px}
.dsh-mcp-param{border:1px solid var(--mcp-line);border-radius:var(--mcp-r-md);padding:7px 9px;background:var(--mcp-bg-1)}
.dsh-mcp-param-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dsh-mcp-param-name{font-family:var(--mcp-mono);font-size:12px;color:var(--dsw-alias-brand-text);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.dsh-mcp-param-type{font-size:12px;color:var(--mcp-mut);border:1px solid var(--mcp-line);border-radius:var(--mcp-r-xs);padding:1px 5px;font-family:var(--mcp-mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60%}
.dsh-mcp-req{font-size:12px;color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary);border-radius:var(--mcp-r-xs);padding:1px 5px}
.dsh-mcp-opt{font-size:12px;color:var(--mcp-mut);border:1px solid var(--mcp-line);border-radius:var(--mcp-r-xs);padding:1px 5px}
.dsh-mcp-param-desc{font-size:12px;color:var(--mcp-mut);margin-top:4px;line-height:1.5;white-space:normal;word-break:break-word}
.dsh-mcp-param-enum{font-size:12px;color:var(--mcp-mut);margin-top:3px;font-family:var(--mcp-mono);word-break:break-all}
.dsh-mcp-tool-rawbtn{align-self:flex-start;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-sm);background:var(--dsw-alias-button-elevated-fill);color:var(--mcp-mut);font-size:12px;padding:4px 9px;cursor:pointer;transition:color .12s,border-color .12s}
.dsh-mcp-tool-rawbtn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3)}
.dsh-mcp-json{font-family:var(--mcp-mono);font-size:12px;line-height:1.5;background:var(--mcp-bg-1);border:1px solid var(--mcp-line);border-radius:var(--mcp-r-lg);padding:9px;overflow:auto;white-space:pre;max-height:260px;color:var(--dsw-alias-label-primary);margin:0}
/* ── 发现市场（两个能力面共用的**内联**视图）─────────────────────────────
   曾经它是 .dsh-mcp-modal.dsh-mcp-market——一个 1080×820 的浮层；而技能面的市场是内联的。
   于是同一个「发现市场」在两个能力面里是两种形态：MCP 面按「市场」弹窗、技能面按「市场」换页。
   现在两边都是内联视图，共用下面这批原语（.dsh-mcp-chips / .dsh-mcp-grid / .dsh-mcp-mcard）。
   卡片类名故意**不叫** .dsh-mcp-card：那个名字已经被详情里的内容卡占了，而这里的一条
   display:flex 曾经把 .dsh-mcp-pane-off 压掉（三个页签同时显示，真机事故）。 */
.dsh-mcp-market-view{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:2px}
/* 工具栏（来源切换 + 搜索 + 分类药丸）钉在滚动区顶部。
   为什么需要它：滚动盒是 .dsh-mcp-market-view 本身，而工具栏是它的子节点，所以默认会跟着滚走
   （纯 MCP 那版把滚动放在 .dsh-mcp-market-grid 上、工具栏留在外面，因此天然固定；改成内联市场
   视图 + 多 section 之后滚动盒上提了一层，工具栏就掉进了滚动区）。
   三个要点缺一不可：① 必须把「head + 两个来源各自的分类药丸行」**包成一个容器**再 sticky——
   分类药丸是 .dsh-mcp-market-head 的兄弟节点，只钉 head 的话药丸仍会从下面滑过去；
   ② 必须给不透明背景，否则卡片会从工具栏下面透出来；③ top:0 相对滚动容器的 padding 盒，
   本容器的 padding 只有右侧 2px，所以 0 就对。 */
.dsh-mcp-market-toolbar{position:sticky;top:0;z-index:2;flex:none;display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card)}
.dsh-mcp-market-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:none}
/* 右侧一组：搜索 + 「安装到」。原型是同一条横排（药丸 | 搜索 | 安装到），这里靠
   flex-wrap 实现——分类药丸会先占满一行，工具组整块换到下一行，窄屏也不会把选择器压扁。 */
.dsh-mcp-market-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex:1 1 260px;min-width:0}
.dsh-mcp-market-tools .dsh-mcp-search{flex:1 1 auto;min-width:160px}
/* 「安装到」：市场模式下唯一的作用域入口。刻意做成带文字的标签 + 原生 select
   （而不是又一个图标按钮）——「装到哪」是**有后果**的选择，不能只用一个图标暗示。 */
.dsh-mcp-market-scope{display:inline-flex;align-items:center;gap:6px;flex:none;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-market-scope .dsh-mcp-select{max-width:220px}
.dsh-mcp-market-scope .dsh-mcp-select-btn{height:30px;padding:0 8px 0 10px;font-size:12px}
.dsh-mcp-market-head .dsh-mcp-search{flex:1 1 180px;min-width:0}
.dsh-mcp-market-section{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;flex:none}
.dsh-mcp-market-section b{font-size:13px;font-weight:650}
.dsh-mcp-market-section span{font-size:12px;color:var(--dsw-alias-label-tertiary)}
/* 分类药丸：**换行**，不横滚。
   横滚 + 隐藏滚动条 = 最后一个药丸被裁掉一半，而且没有任何线索说明它还能滚
   （真机上就是「文件与…」被切在右边缘，用户第一反应是「没处理好」——对）。
   三条药丸行各有各的出口，但都必须有一个可见的出口：详情页签换行、作用域条
   「横滚 + ⋯N 弹层」、分类药丸条目数固定且有限（十来个）所以直接换行。
   ⚠️ 别在这条上加 overflow-x:auto——那正是把出口藏起来的写法。 */
.dsh-mcp-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-width:0;padding:1px 0}
/* 药丸行吃掉搜索框剩下的宽度；搜索框自身有 min-width，窄屏下会整块换到下一行。 */
.dsh-mcp-market-head .dsh-mcp-chips{flex:1 1 auto}
.dsh-mcp-chip{display:inline-flex;align-items:center;gap:5px;flex:none;padding:5px 11px;border-radius:999px;corner-shape:round;border:1px solid var(--mcp-line);background:var(--mcp-bg-1);color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.5;white-space:nowrap;cursor:pointer;transition:background .13s,border-color .13s,color .13s}
.dsh-mcp-chip:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l3)}
/* 不可用的来源（宿主没提供那个接口）：明确变灰且不接受点击，而不是给一个点开就报错的入口。 */
.dsh-mcp-chip:disabled{opacity:.45;cursor:not-allowed;text-decoration:line-through}
.dsh-mcp-chip:disabled:hover{background:var(--mcp-bg-1);border-color:var(--mcp-line)}
.dsh-mcp-chip.sel{color:var(--dsw-alias-label-primary);border-color:var(--mcp-info);background:color-mix(in srgb,var(--mcp-info) 12%,transparent);font-weight:600}
.dsh-mcp-chip-count{font-size:12px;padding:0 5px;border-radius:999px;corner-shape:round;background:var(--mcp-line-soft);color:var(--mcp-mut);line-height:18px}
.dsh-mcp-chip.sel .dsh-mcp-chip-count{background:var(--dsw-alias-state-business-tertiary);color:var(--mcp-info)}
.dsh-mcp-market-filters{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:none;font-size:12px;color:var(--mcp-mut)}
.dsh-mcp-market-filters .dsh-mcp-select-btn{height:28px;padding:0 8px 0 10px;font-size:12px}
.dsh-mcp-market-filters label{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.dsh-mcp-market-sort{display:inline-flex;align-items:center;gap:6px;color:var(--tb-ink-2);font-size:12px}
.dsh-mcp-market-filters input[type='checkbox']{width:14px;height:14px;margin:0;accent-color:var(--mcp-accent);cursor:pointer}
/* grid-auto-rows:1fr 让所有隐式行等高，否则行高 = 该行最高那张卡，跨行看就是「大小不一」。
   必须与 .dsh-mcp-mcard-desc 的截断一起用：不截断时最矮的卡会留出大片空白。 */
.dsh-mcp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr));gap:14px;align-content:start}
.dsh-mcp-mcard{min-width:0;flex:none;box-sizing:border-box;display:flex;flex-direction:column;gap:9px;padding:15px 16px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card);transition:border-color .16s,box-shadow .16s,transform .16s}
.dsh-mcp-mcard:hover{border-color:var(--tb-border-strong);box-shadow:var(--tb-shadow-card-hover);transform:translateY(-1px)}
.dsh-mcp-mcard.installed{border-color:color-mix(in srgb,var(--tb-ok) 55%,var(--tb-border))}
.dsh-mcp-mcard-top{display:flex;align-items:flex-start;gap:11px}
.dsh-mcp-mcard-icon{width:36px;height:36px;flex:none;border-radius:var(--mcp-r-md);background:var(--tb-surface-2);color:var(--tb-ink-2);display:flex;align-items:center;justify-content:center;border:1px solid var(--tb-border-soft);box-shadow:var(--tb-specular)}
.dsh-mcp-mcard-icon.tone-info{background:var(--tb-accent-soft);color:var(--tb-accent);border-color:var(--tb-accent-ring)}
.dsh-mcp-mcard-icon.tone-ok{background:var(--tb-ok-soft);color:var(--tb-ok);border-color:color-mix(in srgb,var(--tb-ok) 32%,transparent)}
.dsh-mcp-mcard-icon.tone-warn{background:var(--tb-warn-soft);color:var(--tb-warn);border-color:color-mix(in srgb,var(--tb-warn) 32%,transparent)}
.dsh-mcp-mcard-icon.tone-accent{background:var(--tb-accent-soft);color:var(--tb-accent);border-color:var(--tb-accent-ring)}
.dsh-mcp-mcard-icon.tone-violet{background:var(--tb-violet-soft);color:var(--tb-violet);border-color:color-mix(in srgb,var(--tb-violet) 32%,transparent)}
.dsh-mcp-mcard-icon.tone-neutral{background:var(--tb-surface-2);color:var(--tb-ink-2);border-color:var(--tb-border-soft)}
.dsh-mcp-mcard-main{flex:1;min-width:0}
.dsh-mcp-mcard-name{font-size:14px;font-weight:650;letter-spacing:-.01em;line-height:1.35;color:var(--tb-ink);overflow-wrap:anywhere}
.dsh-mcp-mcard-meta{font-size:12px;color:var(--dsw-alias-label-tertiary);margin-top:2px;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
/* 截断到 3 行（上游 summary 长度不受控，几千像素高的行就是这么来的）。
   ⚠️ **这里不能用 -webkit-line-clamp**：本元素是 .dsh-mcp-mcard（display:flex）的 flex item，
   Chrome 会把 flex item 上的 display:-webkit-box 块化成 flow-root，line-clamp 随之完全失效
   ——真机实测：源码写着 display:-webkit-box / line-clamp:3，computed display 却是 flow-root，
   长描述仍是 148px 高、一行没截。所以改用不依赖 display 的「行高 × 行数」截法：
   line-height 1.55 与 font-size 12px 都写在同一规则上，故 1.55em 就是一行，×3 恰好三行。
   全文出口由调用点的 title 提供，不能只截不留路。
   ⚠️ 本段在 MCP_CSS 这个**模板字符串**里：注释里不得出现反引号（会直接把字符串截断，
   详见本文件上方那条同类记录），类名与属性一律不加引号。 */
.dsh-mcp-mcard-desc{font-size:12px;line-height:1.5;color:var(--mcp-mut);flex:0 0 auto;max-height:calc(1.5em * 2);overflow:hidden}
.dsh-mcp-mcard-tags{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dsh-mcp-mcard-access{font-size:12px;color:var(--mcp-mut);line-height:1.45;max-height:calc(1.45em * 2);overflow:hidden;overflow-wrap:anywhere}
.dsh-mcp-mcard-note{font-size:12px;line-height:1.45;color:var(--mcp-warn);overflow-wrap:anywhere}
.dsh-mcp-mcard-vars{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:1.45;color:var(--dsw-alias-brand-text);overflow-wrap:anywhere}
.dsh-mcp-mcard-foot{margin-top:auto;display:flex;align-items:center;justify-content:space-between;gap:8px;border-top:1px solid var(--mcp-line-soft);padding-top:9px}
.dsh-mcp-mcard-stat{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-mcard-stat.err{color:var(--mcp-err)}
.dsh-mcp-mcard-actions{display:flex;gap:7px;align-items:center;flex:none}
.dsh-mcp-market-empty{grid-column:1 / -1;padding:40px 20px;text-align:center;color:var(--mcp-mut);font-size:13px}
@keyframes mcpPop{from{opacity:0;transform:scale(.98) translateY(4px)}to{opacity:1;transform:scale(1) translateY(0)}}
@keyframes mcpFade{from{opacity:0}to{opacity:1}}
.dsh-mcp-tabs-wrap{position:relative;flex:none;min-width:0}.dsh-mcp-tabs{display:flex;gap:6px;align-items:center;overflow-x:auto;scrollbar-width:none;padding:2px 0}.dsh-mcp-tabs::-webkit-scrollbar{display:none}.dsh-mcp-tab{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;corner-shape:round;border:1px solid var(--mcp-line);background:var(--mcp-bg-1);color:var(--mcp-mut);font-size:12px;cursor:pointer;flex:none;white-space:nowrap;transition:background .13s,border-color .13s,color .13s;line-height:1.4}.dsh-mcp-tab:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l3)}.dsh-mcp-tab.sel{color:var(--dsw-alias-label-primary);border-color:var(--mcp-info);background:color-mix(in srgb,var(--mcp-info) 12%,transparent);font-weight:600}.dsh-mcp-tab-count{font-size:12px;font-weight:500;padding:0 6px;border-radius:999px;background:var(--mcp-line);color:var(--mcp-mut);line-height:18px;corner-shape:round}.dsh-mcp-tab.more.open{color:var(--dsw-alias-label-primary);border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent)}.dsh-mcp-tab-pop{position:absolute;top:calc(100% + 5px);right:0;z-index:60;background:var(--mcp-bg-2);border:0;border-radius:var(--mcp-r-lg);box-shadow:var(--dsw-elevation-panel);padding:6px;display:flex;flex-direction:column;gap:2px;min-width:170px}
/* 弹层里的行复用 .dsh-mcp-tab，但它自带 padding+border 且是 content-box：width:100%
   会把内边距和边框再加一遍，整行比弹层宽出一圈而溢出（与下面 .dsh-mcp-entry-item 同一个坑）。 */
.dsh-mcp-tab-pop .dsh-mcp-tab{box-sizing:border-box;width:100%}.dsh-mcp-entry{position:relative;display:inline-flex}.dsh-mcp-entry-pop{left:auto;right:0;min-width:196px}
/* 菜单行不复用 .dsh-mcp-tab：那是标签 chip（content-box + 自带 padding/border），配上 width:100%
   会把内边距和边框再加一遍，整行比弹层宽出一圈而溢出。行自己的盒模型必须 border-box。 */
.dsh-mcp-entry-item{box-sizing:border-box;display:flex;align-items:center;width:100%;padding:7px 10px;border:1px solid transparent;border-radius:var(--mcp-r-sm);background:transparent;color:var(--mcp-mut);font-family:inherit;font-size:12px;line-height:1.4;text-align:left;white-space:nowrap;cursor:pointer;transition:background .13s,border-color .13s,color .13s}
.dsh-mcp-entry-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-entry-item.sel{border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);font-weight:600}.dsh-mcp-ws-body{width:308px;min-width:256px;min-height:0;display:flex;flex-direction:column;gap:10px;overflow:hidden}.dsh-mcp-section{display:flex;flex-direction:column;gap:8px;min-height:0;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-lg);background:var(--mcp-surface);padding:12px;overflow:hidden}.dsh-mcp-section.local{flex:1 1 auto;min-height:124px;max-height:none;border-color:var(--mcp-line)}.dsh-mcp-section-actions{display:flex;justify-content:flex-end;gap:4px;flex:none}.dsh-mcp-global-list{flex:1;display:flex;flex-direction:column;gap:3px;overflow-y:auto;min-height:52px;margin:0 -4px;padding:0 4px}
.dsh-mcp-item.muted{opacity:.52}
.dsh-mcp-item.muted:hover{opacity:.85}
.dsh-mcp-global-search{position:relative;flex:none}
.dsh-mcp-global-search svg{position:absolute;left:10px;top:50%;transform:translateY(-50%);opacity:.5}
.dsh-mcp-global-search input{width:100%;box-sizing:border-box;padding:7px 10px 7px 30px;border-radius:var(--mcp-r-sm);border:1px solid var(--mcp-line);background:var(--mcp-bg-1);color:var(--dsw-alias-label-primary);font-size:12px;outline:none;transition:border-color .15s}
.dsh-mcp-global-search input::placeholder{color:var(--mcp-mut)}
/* 项目 / 全局共享是来源导航，和右侧概览 / 工具页签使用同一条下划线语言。 */
.dsh-mcp-source-tabs{display:flex;gap:14px;flex:none;border-bottom:1px solid var(--mcp-line)}
.dsh-mcp-source-tabs button{display:flex;align-items:center;gap:6px;flex:1;justify-content:center;padding:6px 0 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;cursor:pointer}
.dsh-mcp-source-tabs button[aria-selected='true']{color:var(--dsw-alias-label-primary);font-weight:600;border-bottom-color:var(--mcp-info)}
.dsh-mcp-source-tabs button span{font-size:12px;color:var(--mcp-mut);font-variant-numeric:tabular-nums}
.dsh-mcp-source-tabs button:focus-visible{outline:1px solid var(--mcp-accent);outline-offset:-2px}
/* 折叠指示器：一个图标、一个方向。
   曾经三处各写一套（列表里的三角字符、组头的常驻三角 + CSS 旋转、诊断组头的感叹号），
   同一个「可展开」长得不一样不好认。收起态统一转 -90°。 */
.dsh-mcp-caret{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;color:var(--mcp-mut);transition:transform .12s}
.dsh-mcp-caret.closed{transform:rotate(-90deg)}
.dsh-mcp-eye{box-sizing:border-box;width:30px;height:26px;flex:none;padding:0;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--mcp-line);border-radius:var(--mcp-r-sm);background:var(--dsw-alias-button-elevated-fill);color:var(--mcp-mut);cursor:pointer;transition:color .12s,border-color .12s,background .12s}
.dsh-mcp-eye:hover{color:var(--dsw-alias-label-primary);border-color:var(--mcp-accent)}
.dsh-mcp-eye.off{color:var(--mcp-err);border-color:var(--mcp-err);background:var(--dsw-alias-interactive-bg-hover-danger)}
.dsh-mcp-eye:disabled{opacity:.5;cursor:not-allowed}
/* ── 通知条（让位 / 降级 / 更新 / 读取失败）──────────────────────────────
   统一成一张三色卡片：中性（无色调）| warn | err | info。进 wrap 的纵向流、
   不挤头部，所以 Tab 行的位置不会因为「有没有通知」而上下跳。
   位置放在 head 之后、第二行之前：先说明状态，再给操作。 */
.dsh-mcp-notice{display:flex;align-items:flex-start;gap:10px;flex:none;padding:10px 12px;border-radius:var(--mcp-r-lg);border:1px solid var(--mcp-line);background:var(--mcp-bg-1);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,inherit);font-size:12px}
.dsh-mcp-notice>svg{flex:none;margin-top:1px}
.dsh-mcp-notice-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.dsh-mcp-notice-body b{font-size:12.5px}
.dsh-mcp-notice-body span{color:var(--mcp-mut);line-height:18px;overflow-wrap:anywhere}
.dsh-mcp-notice.warn{border-color:var(--mcp-warn);background:var(--dsw-alias-state-warn-tertiary)}
.dsh-mcp-notice.warn>svg{color:var(--mcp-warn)}
.dsh-mcp-notice.err{border-color:var(--mcp-err);background:var(--dsw-alias-interactive-bg-hover-danger)}
.dsh-mcp-notice.err>svg{color:var(--mcp-err)}
.dsh-mcp-notice.info{border-color:var(--mcp-info);background:var(--dsw-alias-state-business-tertiary)}
.dsh-mcp-notice.info>svg{color:var(--mcp-info)}
.dsh-mcp-notice-actions{display:flex;gap:6px;flex:none;align-items:center}
/* 让位提示不在面板里（它渲染在入口被占的位置），所以要自带定位与抬升。 */
.dsh-mcp-notice-dock{max-width:520px;margin:14px;box-shadow:var(--dsw-elevation-panel)}
/* 一键升级按钮：与 .dsh-mcp-btn.primary 同令牌，但更小——它长在提示条里，不该抢面板主操作的视觉权重。 */
/* 左侧栏底部入口（sidebar.footer.action）：与 DSH 侧栏底部其它控件同规格——
   展开态是 42px 行（图标 + 文字），收起轨道是 36px 圆钮（仅图标）。 */
.dsh-mcp-footer-action{display:inline-flex;align-items:center;gap:8px;width:100%;height:42px;box-sizing:border-box;margin:0 -2px;padding:0 10px 0 8px;border:none;border-radius:var(--mcp-r-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;cursor:pointer;transition:background .15s}
.dsh-mcp-footer-action:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-footer-action:active{background:var(--dsw-alias-interactive-bg-active)}
.dsh-mcp-footer-action.rail{justify-content:center;gap:0;width:36px;height:36px;margin:0;padding:0;border-radius:50%;corner-shape:round}
.dsh-mcp-footer-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 响应式覆盖必须位于全部基础规则之后：同特异性下后出现者胜出。 */
@media (max-width:760px){.dsh-mcp-panel-overlay{padding:10px}.dsh-mcp-panel{max-width:none;width:100%;height:calc(100dvh - 20px);border-radius:var(--mcp-r-panel)}.dsh-mcp-panel .dsh-mcp-wrap{padding:0}.dsh-mcp-stage{padding:12px;gap:10px}.dsh-mcp-head{margin:-12px -12px 0;padding:10px 12px;align-items:flex-start}.dsh-mcp-body{flex-direction:column;overflow-y:auto;overflow-x:hidden}.dsh-mcp-side,.dsh-mcp-ws-body{width:auto;min-width:0;max-height:none;flex:none}.dsh-mcp-side:not(.embedded) .dsh-mcp-list{max-height:38vh}.dsh-mcp-section.local{flex:none;min-height:0;max-height:none}.dsh-mcp-section.local .dsh-mcp-list{max-height:30vh}.dsh-mcp-global-list{max-height:30vh}.dsh-mcp-detail{padding:14px;flex:none;overflow:visible}.dsh-mcp-d-body{overflow:visible}.dsh-mcp-d-title{flex:none}.dsh-mcp-d-head{flex-direction:column}.dsh-mcp-kv-edit{grid-template-columns:minmax(90px,35%) minmax(0,1fr) auto}}
/* 窄屏（≤900px）：左侧导航导轨折叠回顶部水平条，保证主内容区得到全部宽度；关闭按钮永远留在右上角。 */
@media (max-width:900px){.dsh-mcp-wrap{flex-direction:column}.dsh-mcp-rail{width:auto;flex-direction:row;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;border-right:0;border-bottom:1px solid var(--mcp-line)}.dsh-mcp-brand{padding:0}.dsh-mcp-rail-nav{flex:1 1 100%;order:3;overflow-x:auto;scrollbar-width:none}.dsh-mcp-rail-nav::-webkit-scrollbar{display:none}.dsh-mcp-rail-nav .dsh-mcp-seg{flex-direction:row;width:max-content;min-width:100%;flex-wrap:nowrap;gap:4px}.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn{width:auto;height:30px;padding:0 10px;font-size:12px}.dsh-mcp-rail-nav .dsh-mcp-seg .dsh-mcp-btn.sel::before{display:none}.dsh-mcp-rail-foot{margin-left:auto;padding-top:0;border-top:0;order:2}.dsh-mcp-rail-foot .dsh-mcp-entry{width:auto}.dsh-mcp-rail-foot .dsh-mcp-entry-pop{top:calc(100% + 4px);bottom:auto;left:auto;right:0;z-index:80}.dsh-mcp-head{grid-template-columns:minmax(0,1fr) auto;padding-bottom:8px;gap:8px}.dsh-mcp-stage-title{grid-row:1;grid-column:1}.dsh-mcp-head>.dsh-mcp-btn{grid-row:1;grid-column:2}.dsh-mcp-head-actions{grid-row:2;grid-column:1 / -1;justify-content:flex-start}.dsh-mcp-sub{height:auto;min-height:32px;grid-template-columns:minmax(0,1fr)}.dsh-mcp-sub-scope{grid-row:2}.dsh-mcp-runtime{grid-row:3}.dsh-mcp-market-scope{max-width:100%}.dsh-mcp-market-scope .dsh-mcp-select{min-width:0;max-width:100%;flex:1}.dsh-mcp-market-tools .dsh-mcp-search{min-width:0}}
@media (max-width:480px){.dsh-mcp-head{grid-template-columns:minmax(0,1fr) auto}.dsh-mcp-stage-title{grid-row:1;grid-column:1}.dsh-mcp-head>.dsh-mcp-btn{grid-row:1;grid-column:2}.dsh-mcp-head-actions{grid-row:2;grid-column:1 / -1;width:100%;justify-content:flex-start}.dsh-mcp-btn{padding:7px 9px}.dsh-mcp-radio-row,.dsh-mcp-number-grid{grid-template-columns:1fr}.dsh-mcp-modal{max-width:none;width:100%;padding:0}.dsh-mcp-modal-head{padding:16px}.dsh-mcp-modal-body{padding:0 16px 16px}.dsh-mcp-modal-actions{padding:12px 16px}.dsh-mcp-kv{grid-template-columns:1fr;gap:4px}.dsh-mcp-kv>b{margin-top:4px}.dsh-mcp-secret-row{grid-template-columns:1fr;gap:4px}.dsh-mcp-secret{width:100%}.dsh-mcp-kv-edit{grid-template-columns:1fr auto}.dsh-mcp-kv-edit input:first-child{grid-column:1 / -1}.dsh-mcp-tool{flex-direction:column}.dsh-mcp-tool-name{max-width:100%}.dsh-mcp-tool-desc{white-space:normal}.dsh-mcp-tool-head{grid-template-columns:minmax(0,1fr) auto}.dsh-mcp-tool-head .dsh-mcp-select{grid-column:1 / -1;width:100%}}
/* 动效约定：宿主官方客户端包普遍在 prefers-reduced-motion 下关掉过渡与弹入动画
   （ui-* 包 46 处 @media，另有若干 JS 侧 matchMedia 判定）。这里关掉缩放弹入与过渡；
   .dsh-mcp-dot.loading 的呼吸只改透明度、且是「正在连接」的状态线索，故保留。
   ⚠️ 本注释在模板字符串内部：不得出现反引号。 */
@media (prefers-reduced-motion:reduce){.dsh-mcp-panel,.dsh-mcp-whatsnew,.dsh-mcp-modal,.dsh-mcp-toast,.dsh-mcp-fab,.dsh-mcp-select-pop,.dsh-mcp-dd-pop{animation:none}.dsh-mcp-wrap *,.dsh-mcp-panel-overlay *,.dsh-mcp-overlay *,.dsh-mcp-fab,.dsh-mcp-toggle::after{transition:none}}
/* ── 上下文观测面 ───────────────────────────────────────────────────────────
   这一面是**读图表**，不是读表格。元素多，所以按三个问题分层排：
     ① 有多大 / 还剩多少 / 值不值（hero：总量 + 缓存 + 工具三条 KPI）
     ② 被谁占着、具体是谁（duo：左图右表，同一件事的两种视图，图例互相联动）
     ③ 过程与趋势（insights：每轮规模 + 搜索记录）
   每层一张卡，层级靠**留白与字号**区分，不靠多层边框——卡片套卡片会让整页发闷。
   滚动由容器负责，子块不许收缩。 */
.dsh-mcp-ctx{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;overflow-y:auto;overflow-x:hidden;padding-right:2px}
/* ⚠️ 每个直接子块都必须 flex:none。整面是纵向 flex + overflow-y:auto，子块默认 flex:0 1 auto
   会因为"装不下"被压扁到 0 高，而内容仍然溢出可见——真机上看到的正是**几段文字叠在一起**。
   滚动由容器负责，子块不许收缩。 */
.dsh-mcp-ctx>*{flex:none}

/* ── ① 顶部信息条：会话（左）+ 模型/轮次/新鲜度（右）───────────────────
   原来这两件事分在页面首尾（会话条在上、脚注在下），读一组数字要在屏幕上跳一次。
   合并成一行之后，"这组数字是谁的、什么时候的"在同一个视线里。 */
.dsh-mcp-ctx-top{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;flex-wrap:wrap}
.dsh-mcp-ctx-top-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}
.dsh-mcp-ctx-top-meta{display:inline-flex;align-items:center;gap:10px;min-width:0;flex:none;flex-wrap:wrap;justify-content:flex-end}

/* ── ② hero：总量 / 缓存 / 工具 三列并排 ──────────────────────────────────
   三列而不是竖排：这三条回答的是同一层的三个问题（多大、贵不贵、工具占多少），
   并排之后一屏就能比出"该关注哪个"，不用滚。 */
.dsh-mcp-ctx-hero{display:grid;grid-template-columns:minmax(0,1.75fr) minmax(0,1fr);gap:10px;align-items:start;min-width:0}
.dsh-mcp-ctx-overview{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:10px;min-width:0}
/* ── ③ duo：左图右表，图例联动 ────────────────────────────────────────────
   图与表是同一件事的两种视图（"谁占着"×"具体是谁"），并排才读得通；
   之前中间插了一张工具卡，等于把一句话拆成两半。 */
.dsh-mcp-ctx-duo{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:10px;align-items:start;min-width:0}
.dsh-mcp-ctx-insights{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px;align-items:start;min-width:0}
/* 网格/弹性子项要能收缩：不写 min-width:0 时，长工具名会把两栏里的那一栏撑破。
   这两个修饰类除了这一条没有别的职责，所以是"结构补丁"，不是装饰。 */
.dsh-mcp-ctx-composition,.dsh-mcp-ctx-trend,.dsh-mcp-ctx-ranking{min-width:0}

.dsh-mcp-ctx-empty{display:flex;align-items:center;justify-content:center;min-height:88px;padding:14px;border:.5px dashed var(--mcp-line);border-radius:var(--mcp-r-lg);color:var(--mcp-mut);font-size:12px}
.dsh-mcp-ctx-blank{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;width:100%;max-width:540px;margin:auto;padding:36px 28px;border:.5px dashed var(--mcp-line);border-radius:var(--mcp-r-lg);background:color-mix(in srgb,var(--mcp-bg-2) 55%,transparent);text-align:center}
.dsh-mcp-ctx-blank-title{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:600;line-height:1.5}
.dsh-mcp-ctx-blank-note{max-width:38em;color:var(--mcp-mut);font-size:12px;line-height:1.65}
/* 多会话总览：一行一个会话，用量条放在中间，谁快满了/谁在生成一眼可见。 */
.dsh-mcp-ctx-all-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;min-width:0}
.dsh-mcp-ctx-all-title{color:var(--dsw-alias-label-primary);font-size:12.5px;font-weight:650;line-height:1.4}
.dsh-mcp-ctx-all{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(330px,100%),1fr));gap:8px;min-width:0}
.dsh-mcp-ctx-allrow{display:flex;flex-direction:column;gap:7px;min-width:0;padding:12px 14px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-lg);background:var(--mcp-bg-1);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .12s,background .12s}
.dsh-mcp-ctx-allrow:hover{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-ctx-allrow.running{border-color:color-mix(in srgb,var(--mcp-ok) 42%,var(--mcp-line))}
.dsh-mcp-ctx-allrow-top{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-mcp-ctx-allrow-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:1.45}
.dsh-mcp-ctx-allrow-live{flex:none;padding:0 7px;border-radius:999px;corner-shape:round;background:color-mix(in srgb,var(--mcp-ok) 16%,transparent);color:var(--mcp-ok);font-size:12px;font-weight:600;line-height:18px}
.dsh-mcp-ctx-allrow-meta{color:var(--mcp-mut);font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}
.dsh-mcp-ctx-back{flex:none;padding:4px 10px;border:.5px solid var(--mcp-line);border-radius:999px;corner-shape:round;background:var(--mcp-bg-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.4;cursor:pointer;white-space:nowrap;transition:border-color .12s,color .12s}
.dsh-mcp-ctx-back:hover{border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary)}

/* ── 会话选择器：工作区 + 标题，两级信息 ── */
.dsh-mcp-ctx-sessions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dsh-mcp-ctx-sessions-label{flex:none;color:var(--mcp-mut);font-size:12px;letter-spacing:.02em}
.dsh-mcp-ctx-session{display:inline-flex;align-items:center;gap:6px;max-width:230px;overflow:hidden;padding:4px 10px;border:.5px solid var(--mcp-line);border-radius:999px;corner-shape:round;background:var(--mcp-bg-1);color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.35}
.dsh-mcp-ctx-session-ws{flex:none;padding:0 5px;border-radius:4px;background:color-mix(in srgb,var(--mcp-accent) 14%,transparent);color:var(--dsw-alias-brand-text);font-size:12px;font-weight:600;line-height:18px;max-width:92px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-ctx-session-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ── 顶部两张卡：总量与缓存 ── */
.dsh-mcp-ctx-overview{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:10px}
.dsh-mcp-ctx-card{display:flex;flex-direction:column;gap:6px;min-width:0;padding:16px 18px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card)}
.dsh-mcp-ctx-card-label{display:flex;align-items:center;gap:8px;color:var(--mcp-mut);font-size:12px;line-height:1.4}
.dsh-mcp-ctx-card-value{display:flex;align-items:baseline;gap:5px;color:var(--dsw-alias-label-primary);font-size:28px;font-weight:640;line-height:1.1;letter-spacing:-.015em;font-variant-numeric:tabular-nums}
/* 次要大数（缓存命中率）比主数小一档：它回答"贵不贵"，不是"还剩多少"。 */
.dsh-mcp-ctx-card-value.sm{font-size:19px}
.dsh-mcp-ctx-card-value b{font-weight:680}
.dsh-mcp-ctx-card-sep{color:var(--mcp-mut);font-weight:400}
.dsh-mcp-ctx-card-cap{color:var(--dsw-alias-label-secondary);font-weight:560}
.dsh-mcp-ctx-card-unit{color:var(--mcp-mut);font-size:12px;font-weight:500;white-space:nowrap}
.dsh-mcp-ctx-card-note{color:var(--mcp-mut);font-size:12px;line-height:1.5}
.dsh-mcp-ctx-badge{padding:1.5px 8px;border-radius:999px;corner-shape:round;background:var(--mcp-line);color:var(--mcp-mut);font-size:12px;font-weight:600;line-height:18px;letter-spacing:.02em}
.dsh-mcp-ctx-badge.ok{background:color-mix(in srgb,var(--mcp-ok) 16%,transparent);color:var(--mcp-ok)}
.dsh-mcp-ctx-badge.warn{background:color-mix(in srgb,var(--mcp-warn) 18%,transparent);color:var(--mcp-warn)}
.dsh-mcp-ctx-badge.err{background:color-mix(in srgb,var(--mcp-err) 18%,transparent);color:var(--mcp-err)}
.dsh-mcp-ctx-meter{position:relative;height:7px;margin-top:2px;border-radius:999px;corner-shape:round;background:var(--mcp-well);overflow:hidden}
.dsh-mcp-ctx-meter.thin{height:4px;margin-top:1px}
.dsh-mcp-ctx-meter-fill{display:block;height:100%;border-radius:999px;corner-shape:round;background:var(--mcp-accent);transition:width .3s cubic-bezier(.2,0,0,1)}
.dsh-mcp-ctx-meter-fill.ok{background:linear-gradient(90deg,color-mix(in srgb,var(--mcp-ok) 78%,transparent),var(--mcp-ok))}
.dsh-mcp-ctx-meter-fill.warn{background:linear-gradient(90deg,color-mix(in srgb,var(--mcp-warn) 78%,transparent),var(--mcp-warn))}
.dsh-mcp-ctx-meter-fill.err{background:linear-gradient(90deg,color-mix(in srgb,var(--mcp-err) 78%,transparent),var(--mcp-err))}

/* ── 分区（构成 / 工具 / 内容 / 轮次 / 搜索）── */
.dsh-mcp-ctx-section{display:flex;flex-direction:column;gap:10px;min-width:0;padding:16px 18px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card)}
.dsh-mcp-ctx-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dsh-mcp-ctx-section-title{margin:0;color:var(--dsw-alias-label-primary);font-size:12px;font-weight:650;line-height:1.4;letter-spacing:.01em}
.dsh-mcp-ctx-section-tools{display:inline-flex;align-items:center;gap:10px;min-width:0}
.dsh-mcp-ctx-section-hint{color:var(--mcp-mut);font-size:12px;line-height:1.4;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-ctx-viewswitch{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:999px;corner-shape:round;background:var(--mcp-bg-2);border:.5px solid var(--mcp-line)}
.dsh-mcp-ctx-viewswitch button{padding:3px 10px;border:0;border-radius:999px;corner-shape:round;background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.5;cursor:pointer;white-space:nowrap;transition:background .12s,color .12s}
.dsh-mcp-ctx-viewswitch button:hover{color:var(--dsw-alias-label-primary)}
.dsh-mcp-ctx-viewswitch button.sel{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);font-weight:600}

/* ── 块图（treemap）── */
.dsh-mcp-ctx-map{position:relative;width:100%;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:color-mix(in srgb,var(--mcp-bg-2) 70%,transparent);overflow:hidden}
.dsh-mcp-ctx-cell{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;gap:2px;padding:6px 8px;border:1px solid color-mix(in srgb,var(--mcp-bg-1) 60%,transparent);border-radius:4px;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--mcp-bg-2);transition:filter .12s,transform .12s}
.dsh-mcp-ctx-cell:hover{filter:brightness(1.14);z-index:2}
.dsh-mcp-ctx-cell.kind-system{background:color-mix(in srgb,var(--mcp-kind-system) 22%,var(--mcp-bg-2))}
.dsh-mcp-ctx-cell.kind-tools{background:color-mix(in srgb,var(--mcp-info) 30%,var(--mcp-bg-2))}
.dsh-mcp-ctx-cell.kind-tool-result{background:color-mix(in srgb,var(--mcp-warn) 24%,var(--mcp-bg-2))}
.dsh-mcp-ctx-cell.kind-attachment{background:color-mix(in srgb,var(--mcp-kind-attachment) 26%,var(--mcp-bg-2))}
.dsh-mcp-ctx-cell.kind-conversation{background:color-mix(in srgb,var(--mcp-ok) 22%,var(--mcp-bg-2))}
.dsh-mcp-ctx-cell-label{min-width:0;overflow:hidden;font-size:12px;font-weight:600;line-height:1.3;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-ctx-cell-size{flex:none;color:var(--dsw-alias-label-primary);opacity:.72;font-size:12px;line-height:1.3;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-mcp-ctx-cell-size.only{opacity:.82}

/* ── 网格视图：每格固定量，空格子看得见"还剩多少" ── */
.dsh-mcp-ctx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(14px,1fr));gap:3px;width:100%;padding:2px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:color-mix(in srgb,var(--mcp-bg-2) 70%,transparent)}
.dsh-mcp-ctx-grid-cell{display:block;aspect-ratio:1;border-radius:2px;background:var(--mcp-bg-3);opacity:.85;transition:transform .1s,opacity .1s}
.dsh-mcp-ctx-grid-cell:hover{opacity:1;transform:scale(1.18);z-index:2}
.dsh-mcp-ctx-grid-cell.kind-system{background:var(--mcp-kind-system)}
.dsh-mcp-ctx-grid-cell.kind-tools{background:var(--mcp-info)}
.dsh-mcp-ctx-grid-cell.kind-tool-result{background:var(--mcp-warn)}
.dsh-mcp-ctx-grid-cell.kind-attachment{background:var(--mcp-kind-attachment)}
.dsh-mcp-ctx-grid-cell.kind-conversation{background:var(--mcp-ok)}
.dsh-mcp-ctx-grid-cell.kind-free{background:var(--mcp-bg-3);opacity:.5}

/* ── 图例 ──
   两列网格而不是单行流式：一台服务器上通常 3–5 类，单行流式在 540px 的左栏里正好挤出
   「3 项 + 剩余空间单独一行」的孤儿行，看起来像没排完。两列是**确定的**排布：
   分类按固定顺序填，剩余空间永远在最后一格（右下）。
   它同时是「图 → 表」的入口：每一项都可点（见 .pick）。 */
.dsh-mcp-ctx-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 10px;min-width:0}
.dsh-mcp-ctx-legend-item{display:inline-flex;align-items:center;gap:5px;min-width:0;color:var(--mcp-mut);font-size:12px;line-height:1.5}
.dsh-mcp-ctx-legend-item.free{opacity:.85}
.dsh-mcp-ctx-dot{width:8px;height:8px;flex:none;border-radius:2px;background:var(--mcp-mut)}
.dsh-mcp-ctx-dot.kind-system{background:var(--mcp-kind-system)}
.dsh-mcp-ctx-dot.kind-tools{background:var(--mcp-info)}
.dsh-mcp-ctx-dot.kind-tool-result{background:var(--mcp-warn)}
.dsh-mcp-ctx-dot.kind-attachment{background:var(--mcp-kind-attachment)}
.dsh-mcp-ctx-dot.kind-conversation{background:var(--mcp-ok)}
.dsh-mcp-ctx-dot.kind-free{background:var(--mcp-bg-3);border:.5px solid var(--mcp-line)}
.dsh-mcp-ctx-legend-label{color:var(--dsw-alias-label-primary);font-weight:500}
.dsh-mcp-ctx-legend-size{font-variant-numeric:tabular-nums}

/* ── 工具卡：四格统计 + 一条占比 ── */
.dsh-mcp-ctx-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.dsh-mcp-ctx-stat{display:flex;flex-direction:column;gap:4px;min-width:0;padding:12px 14px;border:1px solid var(--tb-border-soft);border-radius:var(--mcp-r-md);background:var(--tb-surface-2)}
.dsh-mcp-ctx-stat-value{color:var(--dsw-alias-label-primary);font-size:16px;font-weight:660;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.dsh-mcp-ctx-stat-label{color:var(--mcp-mut);font-size:12px;line-height:1.4}
.dsh-mcp-ctx-stat-note{color:var(--mcp-mut);font-size:12px;line-height:1.4;opacity:.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* 目录状态一行（原「目录体检」）：一行说完"哪些工具按需、目录多大、有没有被截"。 */
.dsh-mcp-ctx-catalog{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;padding-top:8px;border-top:.5px solid var(--mcp-line)}
.dsh-mcp-ctx-catalog-label{flex:none;color:var(--mcp-mut);font-size:12px;font-weight:600;line-height:1.5}
.dsh-mcp-ctx-catalog-text{min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.dsh-mcp-ctx-catalog.warn .dsh-mcp-ctx-catalog-text{color:var(--mcp-warn)}
.dsh-mcp-ctx-catalog-hint{flex-basis:100%;color:var(--mcp-mut);font-size:12px;line-height:1.5}

/* ── 明细与搜索 ── */
.dsh-mcp-ctx-filter{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:999px;corner-shape:round;background:var(--mcp-bg-2);border:.5px solid var(--mcp-line)}
.dsh-mcp-ctx-filter button{padding:3px 9px;border:0;border-radius:999px;corner-shape:round;background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.5;cursor:pointer;white-space:nowrap;transition:background .12s,color .12s}
.dsh-mcp-ctx-filter button:hover{color:var(--dsw-alias-label-primary)}
.dsh-mcp-ctx-filter button.sel{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-mcp-ctx-rows{display:flex;flex-direction:column;gap:1px}
.dsh-mcp-ctx-row{display:flex;align-items:center;gap:8px;min-width:0;padding:4px 3px;border-radius:var(--mcp-r-xs);transition:background .1s}
.dsh-mcp-ctx-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-mcp-ctx-row-label{flex:0 1 auto;min-width:0;max-width:38%;overflow:hidden;color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.45;text-overflow:ellipsis;white-space:nowrap}
.dsh-mcp-ctx-row.search .dsh-mcp-ctx-row-label{flex:1 1 auto;max-width:none;font-family:var(--mcp-mono);font-size:12px;color:var(--dsw-alias-brand-text)}
/* ⚠️ 副标题必须**限宽 + 省略**：系统提示词那一条的副标题是提示词首行（最长 96 字），不给上限
   它会把 flex:none 撑到几百像素，把同一行里的标签挤成 0 宽、把大小推出卡片外——真机预览里
   首行只剩一句英文、标签「系统提示词」整条消失。 */
.dsh-mcp-ctx-row-sub{flex:0 1 auto;min-width:0;max-width:42%;overflow:hidden;text-overflow:ellipsis;color:var(--mcp-mut);font-size:12px;line-height:1.45;white-space:nowrap}
/* 「其余 N 项」：明细被截断时的那一行。它是**说明这一行不是条目**，所以不画条、不上色。 */
.dsh-mcp-ctx-more{padding:4px 3px;color:var(--mcp-mut);font-size:12px;line-height:1.45}
.dsh-mcp-ctx-row-bar{flex:1 1 auto;min-width:40px;height:6px;border-radius:999px;corner-shape:round;background:var(--mcp-well);overflow:hidden}
.dsh-mcp-ctx-row-fill{display:block;height:100%;border-radius:999px;corner-shape:round;background:var(--mcp-accent);transition:width .2s}
.dsh-mcp-ctx-row-fill.kind-system{background:var(--mcp-kind-system)}
.dsh-mcp-ctx-row-fill.kind-tools{background:var(--mcp-info)}
.dsh-mcp-ctx-row-fill.kind-tool-result{background:var(--mcp-warn)}
.dsh-mcp-ctx-row-fill.kind-attachment{background:var(--mcp-kind-attachment)}
.dsh-mcp-ctx-row-fill.kind-conversation{background:var(--mcp-ok)}
.dsh-mcp-ctx-row-size{flex:none;min-width:52px;text-align:right;color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.45;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-mcp-ctx-chip{flex:none;padding:0 7px;border-radius:999px;corner-shape:round;border:.5px solid var(--mcp-line);background:var(--mcp-bg-2);color:var(--mcp-mut);font-size:12px;line-height:18px;white-space:nowrap}
.dsh-mcp-ctx-chip.exact{border-color:color-mix(in srgb,var(--mcp-accent) 50%,var(--mcp-line));color:var(--dsw-alias-brand-text)}

/* ── 轮次柱 ── */
.dsh-mcp-ctx-turn-bars{display:flex;align-items:flex-end;gap:3px;height:68px;padding:2px 0 0;border-bottom:.5px solid var(--mcp-line)}
.dsh-mcp-ctx-turn-bar{position:relative;display:flex;align-items:flex-end;flex:1 1 0;min-width:3px;max-width:30px;height:100%}
.dsh-mcp-ctx-turn-fill{display:block;width:100%;border-radius:2px 2px 0 0;background:linear-gradient(180deg,var(--mcp-info),color-mix(in srgb,var(--mcp-info) 45%,transparent));transition:filter .12s}
.dsh-mcp-ctx-turn-bar:hover .dsh-mcp-ctx-turn-fill{filter:brightness(1.2)}

/* ── 脚注 ── */
/* ── 元信息小字：模型 / 轮次 / 新鲜度 / 读取状态 ─────────────────────────────
   它们同时出现在**顶部信息条**与**多会话总览的标题行**，所以命名按"是什么"（元信息）
   而不是"在哪"（原来叫 -foot，可它已经搬到顶部了，名字会骗人）。
   三项都用**单一类名**：早先写成 .n.dsh-mcp-ctx-foot-fresh.busy，那个 .n 是编辑时
   留下的残渣——选择器永远不匹配，于是「本轮还在生成」的警示色和「更新中」的绿色全都静默失效。 */
.dsh-mcp-ctx-top-model{min-width:0;color:var(--dsw-alias-brand-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.dsh-mcp-ctx-top-fresh{color:var(--mcp-mut)}
.dsh-mcp-ctx-top-fresh.busy{color:var(--mcp-warn)}
.dsh-mcp-ctx-top-live{color:var(--mcp-ok)}
.dsh-mcp-ctx-top-err{color:var(--mcp-warn)}
.dsh-mcp-ctx-top-meta-num{color:var(--mcp-mut);font-variant-numeric:tabular-nums;white-space:nowrap}

/* ── 比例总览条：一条 10px 高的堆叠条，把"谁占着"在一行里说完 ──────────────
   块图给大小关系，这一条给精确比例；两处用的是同一份 segments（同一个尺度）。
   段与段之间留 1px 底色缝（gap），深浅主题下都能看出边界。 */
.dsh-mcp-ctx-strip{display:flex;gap:1px;width:100%;height:10px;border-radius:999px;corner-shape:round;overflow:hidden;background:var(--mcp-well)}
.dsh-mcp-ctx-strip-seg{display:block;height:100%;min-width:2px}
.dsh-mcp-ctx-strip-seg.kind-system{background:var(--mcp-kind-system)}
.dsh-mcp-ctx-strip-seg.kind-tools{background:var(--mcp-info)}
.dsh-mcp-ctx-strip-seg.kind-tool-result{background:var(--mcp-warn)}
.dsh-mcp-ctx-strip-seg.kind-attachment{background:var(--mcp-kind-attachment)}
.dsh-mcp-ctx-strip-seg.kind-conversation{background:var(--mcp-ok)}

/* ── 图例：可点（点一下筛到这一类），占比跟在数值后面 ──────────────────────
   它是「图 → 表」联动的入口：图例已经写着每类的名字与数值，读者不必先在窄列里
   点中小色块再去别处找筛选。button 的外形按图例项重置，不引入第二个按钮语言。 */
.dsh-mcp-ctx-legend-item.pick{appearance:none;-webkit-appearance:none;padding:2px 6px;margin:0;border:1px solid transparent;border-radius:999px;corner-shape:round;background:transparent;color:var(--mcp-mut);font:inherit;font-size:12px;line-height:1.5;cursor:pointer;transition:background .12s,border-color .12s,color .12s;justify-self:start;max-width:100%;min-width:0}
.dsh-mcp-ctx-legend-item.pick:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-mcp-ctx-legend-item.pick:focus-visible{outline:1px solid var(--mcp-accent);outline-offset:1px}
.dsh-mcp-ctx-legend-item.pick.sel{border-color:var(--mcp-accent);background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary)}
/* 选中态同时靠**文字权重**表达（不只靠颜色）：色觉差异下也要能读出"正在看哪一类"。 */
.dsh-mcp-ctx-legend-item.pick.sel .dsh-mcp-ctx-legend-label{font-weight:650}

/* ── 多会话总览：占比单独一段，好一眼比出"谁快满了" ──────────────────────
   使用量拆成「绝对值 · 占比」两段（文字连起来仍是「472K / 1.0M · 47%」）：
   占比是给人**比大小**的那个数，所以它单独成段、加粗、按健康度上色；
   绝对量退成次要字重。 */
.dsh-mcp-ctx-allrow-usage{color:var(--mcp-mut);font-size:12px;font-variant-numeric:tabular-nums}
.dsh-mcp-ctx-allrow-sep{margin:0 4px;color:var(--mcp-mut);font-size:12px}
.dsh-mcp-ctx-allrow-pct{font-size:12px;font-weight:660;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.dsh-mcp-ctx-allrow-pct.ok{color:var(--mcp-ok)}
.dsh-mcp-ctx-allrow-pct.warn{color:var(--mcp-warn)}
.dsh-mcp-ctx-allrow-pct.err{color:var(--mcp-err)}

/* ── 每轮趋势：柱分两层（底部缓存读、顶部新付），首尾标轮次 ─────────────── */
.dsh-mcp-ctx-turn-fill{position:relative;overflow:hidden}
/* 新付的那一层用**警告色**，不用品牌色：暗色主题下品牌色偏灰蓝，正好把底下的蓝盖成一片灰，
   实机上看起来像"柱子没上色"。语义上也更对——顶部这一截是**你要为之付费的**新增，
   底部才是缓存读到的。两层颜色不同，且 title 里同时写着总量与命中率（不靠颜色单独表意）。 */
.dsh-mcp-ctx-turn-fresh{position:absolute;top:0;left:0;right:0;display:block;background:var(--mcp-warn);border-radius:2px 2px 0 0;opacity:.95}
.dsh-mcp-ctx-turn-axis{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--mcp-mut);font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}

/* ── 右栏（占用排行）自己滚：图的高度不被 20 行明细拉长 ────────────────────
   两栏并排时"左边图固定高、右边表无限长"会把整页撑长，读者滚动时图就滑走了。
   让表在自己栏内滚，图始终在视线里——这也是并排布局能成立的前提。 */
.dsh-mcp-ctx-ranking .dsh-mcp-ctx-rows{max-height:340px;overflow-y:auto;padding-right:4px}

/* ── 字阶收敛：辅助信息不再掉到 12px 以下 ─────────────────────────────────
   这一面原来用了 11 档字号，其中 9.5–11px 那几档是"看得见但读不清"的地带。
   收成三档：辅助 12px、正文 12.5–13px、标题 13–14px、大数 19–28px。
   （具体声明改在各自原本的规则里，这里不写覆盖——同一个属性两处声明就是两个真相源。） */

@media (max-width:900px){
  .dsh-mcp-ctx-hero{grid-template-columns:minmax(0,1fr)}
  .dsh-mcp-ctx-duo{grid-template-columns:minmax(0,1fr)}
  .dsh-mcp-ctx-insights{grid-template-columns:minmax(0,1fr)}
  .dsh-mcp-ctx-ranking .dsh-mcp-ctx-rows{max-height:none;overflow:visible}
  .dsh-mcp-ctx-overview{grid-template-columns:minmax(0,1fr)}
  .dsh-mcp-ctx-stats{grid-template-columns:repeat(3,minmax(0,1fr))}
}
@media (max-width:760px){
  .dsh-mcp-ctx-card-value{font-size:24px}
  .dsh-mcp-ctx-row-label{max-width:46%}
  .dsh-mcp-ctx-turn-bars{height:52px}
  .dsh-mcp-ctx-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dsh-mcp-ctx-top{align-items:flex-start}
  .dsh-mcp-ctx-top-meta{justify-content:flex-start}
}

/* ── 输出精简面（「精简」能力层）──────────────────────────────────────────── */
.dsh-mcp-compactor{display:flex;flex-direction:column;gap:12px;flex:1;min-height:0;overflow-y:auto;padding-right:4px}
.dsh-mcp-compactor-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:2px 0}
.dsh-mcp-compactor-title-wrap{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 280px}
.dsh-mcp-compactor-title{display:inline-flex;align-items:center;gap:2px;font-size:14px;font-weight:650;line-height:1.35;color:var(--tb-ink)}
.dsh-mcp-compactor-head-right{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap}
.dsh-mcp-compactor-card{display:flex;flex-direction:column;gap:12px;padding:16px 20px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-lg);background:var(--tb-surface);box-shadow:var(--tb-shadow-card)}
.dsh-mcp-compactor-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dsh-mcp-compactor-card-title{display:inline-flex;align-items:center;gap:2px;font-size:13.5px;font-weight:700;letter-spacing:-.01em;line-height:1.4;color:var(--tb-ink)}
.dsh-mcp-compactor-card-meta{font-size:12px;line-height:1.4;color:var(--tb-ink-2)}
.dsh-mcp-compactor-modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.dsh-mcp-compactor-mode{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:5px;width:100%;padding:13px 15px;border:1px solid var(--tb-border);border-radius:var(--mcp-r-md);background:var(--tb-surface-2);color:var(--tb-ink);font:inherit;text-align:left;cursor:pointer;transition:border-color .14s,background .14s,box-shadow .14s}
.dsh-mcp-compactor-mode:hover:not(:disabled){border-color:var(--tb-border-strong);background:var(--tb-surface-hover)}
.dsh-mcp-compactor-mode:disabled{opacity:.55;cursor:not-allowed}
.dsh-mcp-compactor-mode.sel{border-color:var(--tb-accent);background:var(--tb-accent-soft);box-shadow:0 0 0 1px var(--tb-accent-ring)}
.dsh-mcp-compactor-mode-name{font-size:12.5px;font-weight:650;line-height:1.35;color:var(--dsw-alias-label-primary)}
.dsh-mcp-compactor-mode-desc{font-size:12px;line-height:1.45;color:var(--mcp-mut)}
.dsh-mcp-compactor-note{font-size:12px;line-height:1.5;color:var(--mcp-mut)}
.dsh-mcp-compactor-stats-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.dsh-mcp-compactor-chart{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-1)}
.dsh-mcp-compactor-chart-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsh-mcp-compactor-chart-title-wrap{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-mcp-compactor-chart-title{font-size:12px;font-weight:650;color:var(--dsw-alias-label-primary)}
.dsh-mcp-compactor-chart-legend{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--mcp-mut)}
.dsh-mcp-compactor-legend-item{display:inline-flex;align-items:center;gap:4px}
.dsh-mcp-compactor-legend-dot{width:7px;height:7px;border-radius:2px;display:inline-block}
.dsh-mcp-compactor-legend-dot.is-active{background:var(--mcp-ok)}
.dsh-mcp-compactor-legend-dot.is-shadow{background:var(--mcp-warn)}
.dsh-mcp-compactor-chart-bars{display:flex;align-items:flex-end;gap:4px;height:80px;padding:4px 0 0;border-bottom:.5px solid var(--mcp-line)}
.dsh-mcp-compactor-chart-bars.is-empty{height:28px}
.dsh-mcp-compactor-bar-slot{position:relative;display:flex;align-items:flex-end;flex:1 1 0;min-width:6px;height:100%}
.dsh-mcp-compactor-bar-fill{display:block;width:100%;border-radius:3px 3px 0 0;background:linear-gradient(180deg,var(--mcp-ok),color-mix(in srgb,var(--mcp-ok) 45%,transparent));transition:filter .12s,height .18s}
.dsh-mcp-compactor-bar-fill.is-shadow{background:linear-gradient(180deg,var(--mcp-warn),color-mix(in srgb,var(--mcp-warn) 42%,transparent))}
.dsh-mcp-compactor-bar-slot:hover .dsh-mcp-compactor-bar-fill{filter:brightness(1.18)}
.dsh-mcp-compactor-bar-empty{display:block;width:100%;height:2px;border-radius:1px;background:color-mix(in srgb,var(--mcp-line) 75%,transparent)}
.dsh-mcp-compactor-chart-axis{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;line-height:1.4;color:var(--mcp-mut);font-variant-numeric:tabular-nums}
.dsh-mcp-compactor-filter-info{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.dsh-mcp-compactor-sidecar-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-md);background:var(--mcp-bg-1)}
.dsh-mcp-compactor-sidecar-meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
@media (max-width:560px){.dsh-mcp-compactor-stats-strip{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:760px){.dsh-mcp-compactor-modes{grid-template-columns:minmax(0,1fr)}}
`;

// ── Skills（能力层第二面）样式 ────────────────────────────────────────────────
//
// ⚠️ 本常量**不得**声明 --mcp-* 别名：别名层的唯一宿主是 MCP_CSS 里那个 body 规则。
// 自定义属性在**声明处**完成替换，所以第二处 body 声明会整体覆盖前一处（顺序靠后者胜），
// 一半界面会取到空值。这里只**消费**已声明的别名（有测试守着）。
//
// ⚠️ 注入必须与 MCP_CSS **合并成一次** __injectCss 调用：那个函数的 id 与 data-plugin-css
// 是写死的 'dsh-toolbox-ui/mcp.css'，以同一 id 二次调用会复用同一个 <style> 并覆写
// textContent——skills 样式会把 MCP 面板样式静默冲掉（不报错，只是面板变形）。
//
// 类名统一 dsh-skills-* 前缀：与 dsh-mcp-* 分开，两者各自的扫描器（theme-contract 的
// 「每个渲染出来的类都要有样式」）才不会互相误判，也便于一眼看出哪块属于哪个能力面。
const SKILLS_CSS = `.dsh-skills-root{display:flex;flex-direction:column;min-height:0;flex:1;gap:0}
.dsh-skills-sec{font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);margin:14px 0 6px}
.dsh-skills-meta{display:grid;grid-template-columns:96px minmax(0,1fr);gap:4px 10px;font-size:12px;line-height:18px}
.dsh-skills-meta dt{color:var(--mcp-mut);margin:0}
.dsh-skills-meta dd{margin:0;color:var(--dsw-alias-label-primary);word-break:break-all}
.dsh-skills-pre{flex:none;margin:0;padding:14px;border-radius:var(--mcp-r-sm);background:var(--mcp-bg-1);border:.5px solid var(--mcp-line);font-family:var(--mcp-mono);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow:visible;white-space:pre-wrap;word-break:break-word}
/* 作用域组头：占满列表整行，所以路径放得下（这正是它取代筛选下拉的理由）。
   超长走 ellipsis，完整根路径在 title 里兜底。 */
.dsh-skills-group{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;margin:8px 0 3px;padding:5px 6px;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--mcp-mut);font-family:inherit;font-size:12px;font-weight:600;letter-spacing:.1px;text-align:left;cursor:pointer}
.dsh-skills-group:first-child{margin-top:0}
.dsh-skills-group:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-skills-group.static{cursor:default}
.dsh-skills-group.static:hover{background:transparent;color:var(--mcp-mut)}
/* 组头只定宽度；收起态的旋转由 .dsh-mcp-caret.closed 一处负责（别再写第二条旋转规则）。 */
.dsh-skills-group-caret{flex:none;width:12px}
.dsh-skills-group-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-skills-group-count{flex:none;padding:0 6px;border-radius:999px;corner-shape:round;background:var(--mcp-line);color:var(--mcp-mut);line-height:18px;font-size:12px}
.dsh-skills-risk{border-radius:var(--mcp-r-lg);border:.5px solid var(--mcp-line);background:var(--mcp-bg-2);padding:10px;margin:10px 0}
.dsh-skills-risk-h{display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:8px}
.dsh-skills-risk-row{display:flex;gap:10px;font-size:12px;line-height:18px;padding:3px 0;align-items:flex-start}
.dsh-skills-risk-row .k{flex:none;width:104px;color:var(--mcp-mut)}
/* 风险行左列有时带一个图标（如「声明不一致」的警示）。图标是行内 svg，靠 baseline 对齐会偏低。 */
.dsh-skills-risk-row .k svg{vertical-align:-2px;margin-right:3px}
.dsh-skills-risk-row .v{flex:1;min-width:0;color:var(--dsw-alias-label-primary)}
/* 红绿灯的文字承载：颜色不能是唯一载体（无障碍 + 「这点点是咋回事」的直接答案）。
   每个风险档一条自己的文字规则，卡片底栏按档位挑一条用。 */
.dsh-skills-blocked{color:var(--mcp-err);font-weight:600}
.dsh-skills-warn{color:var(--mcp-warn)}
/* 「安装时创建」：紧跟在路径后面，**不许在词组中间折行**（真机上被折成「安装时创/建」）。
   它自己占一行是可以的（选项窄的时候），所以只禁词内折行、不禁换行。 */
.dsh-skills-pending{color:var(--mcp-warn);font-weight:600;white-space:nowrap}
.dsh-skills-ack{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;padding:8px 0;color:var(--dsw-alias-label-primary);cursor:pointer}
.dsh-skills-ack input{margin:2px 0 0;flex:none;accent-color:var(--mcp-accent)}
.dsh-skills-note{padding:10px 12px;font-size:12px;line-height:18px;color:var(--mcp-mut);border-top:.5px solid var(--mcp-line);flex:none}
/* 市场翻页区：按钮居中。滚动到底的自动加载挂在 .dsh-mcp-market-view 的 onScroll 上。 */
.dsh-skills-hub-more{display:flex;justify-content:center;padding:4px 0 10px;flex:none}
/* 外部源的「上游页面」链接：与插件其余链接同一套（品牌色 + hover 下划线），
   不在弹窗里引入第二种链接样式。 */
.dsh-skills-link{color:var(--mcp-accent);text-decoration:none;word-break:break-all}
.dsh-skills-link:hover{text-decoration:underline}
.dsh-skills-empty{display:flex;flex:1;align-items:center;justify-content:center;padding:32px 16px;font-size:12px;line-height:18px;color:var(--mcp-mut);text-align:center}

/* ⚠️ 拼表顺序是契约的一部分：将来要加规则前先读这段。
   这两张样式表按 MCP_CSS → SKILLS_CSS 的顺序**拼成一张**（apply 里那一次 __injectCss），
   所以同特异性下 SKILLS_CSS 天然压过 MCP_CSS——而这件事在源码里完全看不出来。
   两次真机事故都出自这里：
     · .dsh-mcp-pane-off 被后面那条 .dsh-mcp-card{display:flex} 压掉 → 三个页签同时显示；
     · 外壳对齐块接在 MCP_CSS 末尾 → 圆角与选中背景根本没生效。
   现在的做法是**不留跨表覆盖块**：所有原语都在自己那张表的定义处一次写对
   （.dsh-mcp-tab 的药丸、.dsh-mcp-d-empty 的成块、分段控件都回了 MCP_CSS）。
   将来若确实需要覆盖 MCP_CSS，覆盖块只能放在**本常量最末尾**，并在这里写明为什么。
   另：整张样式表是模板字符串，注释里不得出现反引号。 */
`;

// ── 调用记录（单一输入区图标入口 + body 浮层）──────────────────────────────
// 面板自管浮层与窄屏抽屉；不改宿主输入栏布局，也不占用模型选择或右栏标签。
const CALL_LOG_CSS = `.dsh-call-log-preview{position:relative;display:inline-flex;align-items:center}
.dsh-call-log-entry{position:relative;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:30px;height:30px;padding:0;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;cursor:pointer}
.dsh-call-log-entry:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-call-log-entry[data-state="offline"]::after{content:"";position:absolute;top:4px;right:4px;width:6px;height:6px;border-radius:999px;corner-shape:round;background:var(--mcp-warn)}
.dsh-call-log-tip{position:fixed;z-index:1200;box-sizing:border-box;width:min(296px,calc(100vw - 16px));padding:10px 12px;border:0;border-radius:var(--mcp-r-md);background:var(--tb-surface);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:1.65;box-shadow:var(--dsw-elevation-panel);pointer-events:none;font-variant-numeric:tabular-nums;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px}
.dsh-call-log-mask{display:none}
.dsh-call-log-panel{position:fixed;z-index:1000;top:max(12px,env(safe-area-inset-top));right:max(12px,env(safe-area-inset-right));bottom:calc(104px + env(safe-area-inset-bottom));display:flex;flex-direction:column;width:min(420px,calc(100vw - 24px));max-height:calc(100dvh - 116px - env(safe-area-inset-top));min-height:0;box-sizing:border-box;overflow:hidden;border:0;border-radius:var(--mcp-r-lg);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-variant-numeric:tabular-nums;box-shadow:var(--dsw-elevation-panel)}
.dsh-call-log-windowbar{display:flex;align-items:center;gap:9px;flex:none;min-height:42px;padding:4px 9px 0 14px}
.dsh-call-log-window-title{display:inline-flex;align-items:center;gap:7px;min-width:0;margin:0;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:650;line-height:20px}
.dsh-call-log-close{display:inline-flex;align-items:center;justify-content:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--mcp-mut);cursor:pointer}
.dsh-call-log-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-call-log-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;flex:none;padding:0 14px;border-bottom:1px solid var(--mcp-line)}
.dsh-call-log-session{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mcp-mut);font-size:12px;line-height:18px;margin-right:auto}
.dsh-call-log-badge{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:42%;padding:2px 8px;border-radius:999px;corner-shape:round;background:var(--tb-accent-soft);color:var(--mcp-info);font-size:12px;font-weight:600;line-height:18px}
.dsh-call-log-badge.ok{background:var(--tb-ok-soft);color:color-mix(in srgb,var(--mcp-ok) 56%,var(--tb-ink))}
.dsh-call-log-badge.warn{background:var(--tb-warn-soft);color:color-mix(in srgb,var(--mcp-warn) 58%,var(--tb-ink))}
.dsh-call-log-badge.muted{background:var(--mcp-line);color:var(--mcp-mut)}
.dsh-call-log-dot{display:inline-block;flex:none;width:6px;height:6px;border-radius:999px;corner-shape:round;background:currentColor}
.dsh-call-log-scroll{position:relative;flex:1;min-height:0;overflow:auto;padding:10px 14px 16px;scrollbar-width:thin}
.dsh-call-log-alert{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 10px;padding:9px 10px;border-radius:var(--mcp-r-sm);background:var(--tb-warn-soft);color:var(--mcp-warn);font-size:12px;line-height:18px}
.dsh-call-log-inline-btn{flex:none;min-height:28px;padding:4px 8px;border:0;border-radius:var(--mcp-r-sm);background:var(--tb-surface);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dsh-call-log-inline-btn:disabled{opacity:.55;cursor:default}
.dsh-call-log-new{position:sticky;top:0;z-index:4;display:block;margin:0 auto 10px;padding:6px 12px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font-family:inherit;font-size:12px;font-weight:600;line-height:18px;box-shadow:var(--dsw-elevation-panel);cursor:pointer}
.dsh-call-log-running{display:flex;flex-direction:column;margin:0 0 8px}
.dsh-call-log-running-row{display:flex;align-items:center;gap:7px;min-width:0;padding:5px 2px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dsh-call-log-running-row>span:nth-child(2){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-call-log-running-row time{margin-left:auto;flex:none;color:var(--mcp-mut);font-size:12px}
.dsh-call-log-pulse{display:inline-block;flex:none;width:7px;height:7px;border-radius:999px;corner-shape:round;background:var(--mcp-info);animation:dshCallLogPulse 1.3s ease-in-out infinite}
@keyframes dshCallLogPulse{0%,100%{opacity:1}50%{opacity:.35}}
.dsh-call-log-note{margin:6px 0 10px;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-tool-list{display:flex;flex-direction:column;margin:2px 0 8px;border:.5px solid var(--mcp-line);border-radius:var(--mcp-r-sm);overflow:hidden;background:var(--mcp-bg-1)}
.dsh-call-log-tool-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:7px 9px;font-size:12px;line-height:18px}
.dsh-call-log-tool-row+.dsh-call-log-tool-row{border-top:.5px solid var(--mcp-line)}
.dsh-call-log-tool-name{min-width:0;overflow-wrap:anywhere;font-family:var(--mcp-mono);font-size:12px;color:var(--dsw-alias-label-primary)}
.dsh-call-log-tool-meta{flex:none;max-width:56%;color:var(--mcp-mut);font-size:12px;text-align:right}
.dsh-call-log-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:28px 12px;color:var(--mcp-mut);font-size:12px;line-height:18px;text-align:center}
.dsh-call-log-empty strong{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600}
.dsh-call-log-stream{position:relative}
.dsh-call-log-event{position:relative;border-bottom:1px solid var(--mcp-line-soft)}
.dsh-call-log-event:last-child{border-bottom:0}
.dsh-call-log-event summary{display:block;padding:10px 0;list-style:none;cursor:pointer;border-radius:var(--mcp-r-xs)}
.dsh-call-log-event summary::-webkit-details-marker{display:none}
.dsh-call-log-event summary:hover h3{color:var(--mcp-info)}
.dsh-call-log-event-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.dsh-call-log-event-title{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-width:0}
.dsh-call-log-event-title h3{margin:0;font-size:13px;font-weight:600;line-height:20px;overflow-wrap:anywhere}
.dsh-call-log-event-title h3.mono{font-family:var(--mcp-mono);font-size:12px}
.dsh-call-log-route{display:block;max-width:100%;overflow:hidden;color:var(--mcp-mut);font-size:12px;line-height:20px;text-overflow:ellipsis;white-space:nowrap}
.dsh-call-log-route::after{content:"/";margin-left:5px;color:var(--mcp-mut)}
.dsh-call-log-time{display:inline-flex;align-items:center;gap:4px;flex:none;color:var(--mcp-mut);font-size:12px;line-height:20px}
.dsh-call-log-time svg{transition:transform .12s}
.dsh-call-log-event[open] .dsh-call-log-time svg{transform:rotate(180deg)}
.dsh-call-log-query{margin-top:5px;color:var(--dsw-alias-label-secondary);font-family:var(--mcp-mono);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dsh-call-log-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;corner-shape:round;background:var(--mcp-bg-2);color:var(--mcp-mut);font-size:12px;font-weight:500;line-height:18px;white-space:nowrap}
.dsh-call-log-pill.ok{background:var(--tb-ok-soft);color:color-mix(in srgb,var(--mcp-ok) 56%,var(--tb-ink))}
.dsh-call-log-pill.warn{background:var(--tb-warn-soft);color:color-mix(in srgb,var(--mcp-warn) 58%,var(--tb-ink))}
.dsh-call-log-pill.violet{background:var(--tb-violet-soft);color:var(--mcp-violet)}
.dsh-call-log-summary-line{display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 12px;margin-top:5px;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-summary-line small{color:var(--mcp-mut);font-size:12px}
.dsh-call-log-summary-line strong{color:var(--dsw-alias-label-primary);font-weight:550}
.dsh-call-log-partial{margin:4px 0 0;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-partial.warn{color:var(--mcp-warn)}
.dsh-call-log-detail{margin:0 0 10px;padding:10px 12px;border-radius:var(--mcp-r-sm);background:var(--mcp-bg-2)}
.dsh-call-log-detail-title{display:flex;align-items:center;gap:6px;margin:8px 0 5px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;line-height:18px}
.dsh-call-log-line{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:3px 0;font-size:12px;line-height:18px}
.dsh-call-log-line-k{flex:none;color:var(--mcp-mut)}
.dsh-call-log-line-v{min-width:0;color:var(--dsw-alias-label-primary);text-align:right;overflow-wrap:anywhere}
.dsh-call-log-line-v.mono{font-family:var(--mcp-mono)}
.dsh-call-log-stage{display:flex;gap:3px;height:6px;margin:2px 0 6px}
.dsh-call-log-stage i{display:block;height:100%;border-radius:var(--mcp-r-xs);background:var(--mcp-warn)}
.dsh-call-log-stage i.after{background:var(--mcp-info)}
.dsh-call-log-stage-legend{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-compare{margin:6px 0 0;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex:none;min-height:36px;padding:3px 12px 3px 14px;border-top:1px solid var(--mcp-line-soft)}
.dsh-call-log-foot-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-foot-btn{flex:none;min-height:28px;padding:4px 8px;border:0;border-radius:var(--mcp-r-sm);background:transparent;color:var(--mcp-info);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.dsh-call-log-foot-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-call-log-foot-btn:disabled{color:var(--mcp-mut);opacity:.55;cursor:default}
.dsh-call-log-entry:focus-visible,.dsh-call-log-foot-btn:focus-visible,.dsh-call-log-inline-btn:focus-visible,.dsh-call-log-new:focus-visible,.dsh-call-log-close:focus-visible{outline:2px solid var(--mcp-info);outline-offset:2px}
.dsh-call-log-entry[aria-expanded=true],.dsh-call-log-entry.is-previewing,.dsh-call-log-filter[aria-pressed=true],.dsh-call-log-pill.info{background:var(--tb-accent-soft);color:var(--mcp-info)}
.dsh-call-log-window-title svg{flex:none;color:var(--mcp-info)}
.dsh-call-log-tip>div{color:var(--mcp-mut)}
.dsh-call-log-tip>div:not(.dsh-call-log-meter){grid-column:1/-1}
.dsh-call-log-meter{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;align-items:center;line-height:1.35}
.dsh-call-log-meter strong{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary)}
.dsh-call-log-meter .dsh-call-log-track{grid-column:1/-1;margin:2px 0}
.dsh-call-log-track{display:block;overflow:hidden;height:4px;background:var(--mcp-line);border-radius:var(--mcp-r-sm)}
.dsh-call-log-track i{display:block;height:100%;border-radius:inherit;background:var(--mcp-info)}
.dsh-call-log-track.protected i{background:var(--mcp-violet)}
.dsh-call-log-track{margin:1px 0 4px}
.dsh-call-log-filter{display:inline-flex;align-items:center;gap:4px;padding:4px 7px;border:0;border-radius:var(--mcp-r-sm);color:var(--mcp-mut);font:inherit;font-size:12px;line-height:18px;background:transparent;cursor:pointer}
.dsh-call-log-filter:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-call-log-filter:focus-visible,.dsh-call-log-panel summary:focus-visible{outline:2px solid var(--mcp-info);outline-offset:1px}
.dsh-call-log-event.featured{padding:0 12px;margin:2px 0 6px;border-radius:var(--mcp-r-md);border:1px solid var(--tb-accent-ring);background:color-mix(in srgb,var(--tb-accent-soft) 45%,var(--dsw-alias-bg-base))}
.dsh-call-log-latest{margin-bottom:4px;color:var(--mcp-info);font-size:12px;line-height:18px;font-weight:600}
.dsh-call-log-highlights{display:flex;align-items:stretch;flex-wrap:wrap;gap:8px 12px;margin:10px 0 8px}
.dsh-call-log-highlights span{display:flex;flex-direction:column;gap:2px;flex:1 0 auto;min-width:60px}
.dsh-call-log-highlights small{font-size:12px;line-height:17px;color:var(--mcp-mut)}
.dsh-call-log-highlights strong{font-size:15px;line-height:21px;color:var(--dsw-alias-label-primary);font-weight:650}
.dsh-call-log-summary-line span{white-space:nowrap}
.dsh-call-log-event.tool .dsh-call-log-event-title svg{color:var(--mcp-mut)}
.dsh-call-log-pill.err{color:var(--mcp-err);background:var(--tb-err-soft)}
.dsh-call-log-panel .dsh-call-log-detail .dsh-call-log-detail{padding:0;margin:0}
.dsh-call-log-tabs{display:flex;align-items:center;gap:20px}
.dsh-call-log-tab{min-height:32px;padding:7px 1px;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--mcp-mut);font:inherit;font-size:13px;line-height:18px;cursor:pointer}
.dsh-call-log-tab:hover{color:var(--dsw-alias-label-primary)}
.dsh-call-log-tab.sel{border-bottom-color:var(--mcp-info);color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-call-log-tab:focus-visible{outline:2px solid var(--mcp-info);outline-offset:-2px}
.dsh-call-log-section{padding:12px 0}
.dsh-call-log-section+.dsh-call-log-section{border-top:1px solid var(--mcp-line)}
.dsh-call-log-section-title{margin:0 0 7px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:650;line-height:20px}
.dsh-call-log-empty.compact{align-items:flex-start;padding:10px 2px;text-align:left}
.dsh-call-log-explanation{margin:5px 0 0;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-retention{display:flex;flex-direction:column;gap:12px;margin:2px 0 6px;padding:12px;background:var(--mcp-bg-2);border-radius:var(--mcp-r-md);font-size:12px;line-height:18px}
.dsh-call-log-retention.unavailable{flex-direction:row;align-items:baseline;gap:6px;color:var(--mcp-mut)}
.dsh-call-log-retention.unavailable strong{color:var(--mcp-warn);font-size:12px}
.dsh-call-log-retention-group{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsh-call-log-retention-title{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 7px;min-width:0;margin:0;font-size:12px;line-height:18px}
.dsh-call-log-retention-title strong{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-call-log-retention-count{color:var(--dsw-alias-label-primary);font-weight:650;margin-left:auto}
.dsh-call-log-retention-tools{display:flex;flex-wrap:wrap;gap:3px}
.dsh-call-log-retention-tools>span{display:inline-flex;max-width:100%;padding:1px 6px;border-radius:var(--mcp-r-xs);background:var(--mcp-bg-1);color:var(--mcp-mut);font-family:var(--mcp-mono);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dsh-call-log-retention-empty{color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-retention-all{margin-top:3px}
.dsh-call-log-retention-all summary{width:fit-content;color:var(--mcp-info);font-size:12px;line-height:18px;cursor:pointer}
.dsh-call-log-retention-all summary:hover{text-decoration:underline}
.dsh-call-log-retention-all[open] summary{margin-bottom:4px}
.dsh-call-log-retention-event{padding:7px 0;border-top:.5px solid var(--mcp-line)}
.dsh-call-log-retention-event-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-retention-change{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-top:3px;color:var(--mcp-mut);font-size:12px;line-height:18px}
.dsh-call-log-retention-change>span:last-child{min-width:0;text-align:right;overflow-wrap:anywhere}
@media (max-width:860px){
  .dsh-call-log-mask{display:block;position:fixed;inset:0;z-index:999;background:var(--dsw-alias-bg-mask-1)}
  .dsh-call-log-panel{top:0;right:0;bottom:0;width:min(420px,100vw);max-height:none;border-radius:var(--mcp-r-lg) 0 0 var(--mcp-r-lg);padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}
  .dsh-call-log-close{width:44px;height:44px}
  .dsh-call-log-entry{width:32px;height:32px}
  .dsh-call-log-tab,.dsh-call-log-filter,.dsh-call-log-foot-btn{min-height:40px}
}
@media (max-width:480px){.dsh-call-log-panel{width:100vw;border-radius:0}}
@media (max-width:380px){.dsh-call-log-highlights span{flex-basis:40%}.dsh-call-log-session{display:none}.dsh-call-log-window-title{margin-right:auto}}
@media (max-width:360px){.dsh-call-log-retention{padding:9px}.dsh-call-log-head,.dsh-call-log-scroll,.dsh-call-log-foot{padding-left:10px;padding-right:10px}.dsh-call-log-event-title h3{font-size:12px}.dsh-call-log-tool-meta{max-width:50%}}
@media (prefers-reduced-motion:reduce){.dsh-call-log-pulse{animation:none}.dsh-call-log-time svg{transition:none}}
`;

const h = React2.createElement;
