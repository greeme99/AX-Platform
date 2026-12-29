// AX-EP 전 모듈 공통 셸 스크립트 (규칙집 STD-UI-01~09, STD-AUTH-01). 관리 주체는 AX-IMP 이다.
// 각 모듈은 <script src="http://localhost:3010/ax-common.js"> 한 줄만 추가한다. 프레임워크에 의존하지 않는다.
// 제공 기능. AX-EP 가기 / 홈 아이콘 통일 / 탭 폰트 통일 / EIS 기준 라이트·다크 토글 / 사이드바 토글 / 공지·알람 센터 / 사용자 메뉴 / 최근 접속 메뉴 5개.
// 쿠키는 포트와 무관하게 localhost 전체에서 공유되므로 모듈 간 상태(테마, 사이드바, 공지 읽음, 최근 메뉴, 사용자)를 쿠키로 공유한다.
(() => {
  if (window.AXCommon) return;
  const script = document.currentScript;
  const EP = (() => { try { return new URL(script.src, location.href).origin; } catch { return 'http://localhost:3010'; } })();
  const ISSUER = window.AX_OIDC_ISSUER || 'http://localhost:8081/realms/ax-enterprise';
  const RECENT_MAX = 5;

  const cookie = {
    get(name) {
      const hit = document.cookie.split('; ').find((c) => c.startsWith(name + '='));
      if (!hit) return null;
      try { return decodeURIComponent(hit.slice(name.length + 1)); } catch { return null; }
    },
    set(name, value, maxAge = 31536000) {
      document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
    },
    del(name) { document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`; },
  };
  const readJson = (name, fallback) => { try { return JSON.parse(cookie.get(name)) ?? fallback; } catch { return fallback; } };

  const HOME_SVG = '<svg class="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const USER_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  const GEAR_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
  const OUT_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>';
  const PANEL_CLOSE_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>';
  const PANEL_OPEN_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/></svg>';
  const BELL_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

  const CSS = `
  .ax-std-nav a,.ax-std-nav button,.ax-std-nav>span,.ax-std-nav span{font-size:.9rem!important;font-weight:700!important}
  .ax-std-nav .ax-ico{width:16px;height:16px}
  .ax-legacy-user,header .theme-toggle,[data-sso-user]{display:none!important}
  .ax-cluster{display:inline-flex;align-items:center;gap:10px;margin-left:8px;font-family:inherit;line-height:1}
  .ax-ep-link{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:5px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);color:#fff!important;font-size:.75rem;font-weight:700;text-decoration:none;white-space:nowrap}
  .ax-ep-link:hover{background:#1976d2;border-color:#1976d2}
  body.light header .ax-ep-link{background:#1b2a57;border-color:#1b2a57;color:#fff!important}
  body.light header .ax-ep-link:hover{background:#4f8ef7;border-color:#4f8ef7}
  .ax-theme-toggle{display:inline-flex;align-items:center;gap:8px;cursor:pointer;padding:4px 10px;border-radius:20px;background:#f1f5f9;border:1px solid #cbd5e1;font-size:11.5px;font-weight:700;color:#334155;user-select:none;white-space:nowrap;transition:all .2s}
  .ax-theme-toggle:hover{border-color:#1976d2}
  .ax-toggle-track{width:32px;height:18px;border-radius:9px;background:#94a3b8;position:relative;transition:background .25s}
  .ax-toggle-thumb{width:14px;height:14px;border-radius:50%;background:#fff;position:absolute;top:2px;left:2px;transition:transform .25s;box-shadow:0 1px 3px rgba(0,0,0,.3)}
  .ax-theme-toggle[data-mode=light] .ax-toggle-track{background:#4f8ef7}
  .ax-theme-toggle[data-mode=light] .ax-toggle-thumb{transform:translateX(14px)}
  .ax-user{position:relative}
  .ax-user[hidden]{display:none}
  .ax-user-btn{display:flex;align-items:center;gap:6px;padding:4px 8px;border:0;border-radius:4px;background:transparent;color:#e5e7eb;cursor:pointer;font:inherit;font-size:.75rem}
  .ax-user-btn:hover{background:rgba(255,255,255,.12)}
  .ax-avatar{width:24px;height:24px;border-radius:50%;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:center}
  .ax-user-name{color:#e5e7eb;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  body.light header .ax-user-btn,body.light header .ax-user-name{color:#1a1d2e!important}
  body.light header .ax-user-btn:hover{background:rgba(0,0,0,.06)}
  .ax-menu{position:absolute;right:0;top:calc(100% + 6px);width:248px;background:#fff;border:1px solid #d9e1ed;border-radius:8px;box-shadow:0 12px 30px rgba(0,0,0,.22);z-index:2147483000;overflow:hidden}
  .ax-menu[hidden]{display:none}
  .ax-menu-card{padding:11px 12px;background:#f8fafc;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;gap:10px}
  .ax-menu-ini{width:34px;height:34px;border-radius:50%;background:#1976d2;color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0}
  .ax-menu-meta{min-width:0;flex:1}
  .ax-menu-title{display:flex;align-items:center;gap:5px;font-size:12.5px;font-weight:700;color:#172033}
  .ax-menu-title span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ax-env-badge{font-size:9px;font-weight:800;padding:1px 5px;border-radius:4px;background:#e0f2fe;color:#0369a1;flex-shrink:0}
  .ax-imp-badge{font-size:9px;font-weight:800;padding:1px 5px;border-radius:4px;background:#fef3c7;color:#b45309;flex-shrink:0}
  .ax-menu-sub{font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
  .ax-menu button{width:100%;display:flex;align-items:center;gap:8px;padding:10px 12px;border:0;background:#fff;color:#374151;font-size:12px;text-align:left;cursor:pointer}
  .ax-menu button:hover{background:#f9fafb}
  .ax-menu hr{border:0;border-top:1px solid #f3f4f6;margin:0}
  .ax-menu .ax-danger{color:#ef4444}.ax-menu .ax-danger:hover{background:#fef2f2}
  .ax-recent-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 16px;background:var(--surface,#f5f7fb);border-bottom:1px solid var(--border,#d9e1ed);color:var(--text2,#65758d);font-size:.78rem}
  .ax-recent-bar b{color:var(--text,#26364f);font-size:.75rem}
  .ax-recent-bar a{padding:3px 10px;border:1px solid var(--border,#d9e1ed);border-radius:999px;background:var(--surface2,#fff);color:var(--text,#33455f);text-decoration:none;white-space:nowrap}
  .ax-recent-bar a:hover,.ax-recent-bar a.ax-cur{border-color:#4f8ef7;color:#4f8ef7;background:rgba(79,142,247,.12)}
  .ax-recent-bar a small{color:var(--text2,#8a99ad);margin-right:4px}
  .ax-modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483100;display:flex;align-items:center;justify-content:center}
  .ax-modal{background:#fff;color:#1f2937;border-radius:10px;width:420px;max-width:94vw;max-height:88vh;overflow-y:auto;padding:20px;font-size:13px;box-shadow:0 16px 40px rgba(0,0,0,.3)}
  .ax-modal.ax-modal-lg{width:580px}
  .ax-modal h3{margin:0 0 12px;font-size:15px}.ax-modal dl{margin:0;display:grid;grid-template-columns:112px 1fr;gap:8px 12px;align-items:center}
  .ax-modal dt{color:#6b7280;font-size:12px}.ax-modal dd{margin:0;word-break:break-word;font-size:12.5px}
  .ax-modal .ax-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}
  .ax-modal button{padding:7px 14px;border-radius:6px;border:1px solid #d1d5db;background:#fff;color:#1f2937;cursor:pointer;font-size:12px}
  .ax-modal button.ax-primary{background:#1976d2;border-color:#1976d2;color:#fff}
  .ax-mtabs{display:flex;gap:4px;border-bottom:1px solid #e5e7eb;margin-bottom:14px;flex-wrap:wrap}
  .ax-mtab{padding:7px 10px!important;border:0!important;border-bottom:2px solid transparent!important;border-radius:0!important;background:transparent!important;color:#64748b!important;font-weight:700}
  .ax-mtab.ax-on{color:#1976d2!important;border-bottom-color:#1976d2!important}
  .ax-mpane[hidden]{display:none}
  .ax-msec{font-size:11px;font-weight:800;color:#475569;margin:12px 0 8px;padding-bottom:4px;border-bottom:1px solid #f1f5f9;display:flex;align-items:center;justify-content:space-between}
  .ax-ro{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:4px;background:#f1f5f9;color:#475569;font-size:11px;font-weight:600}
  .ax-pill{display:inline-block;padding:2px 7px;border-radius:999px;background:#e8f1fd;color:#1d4ed8;font-size:11px;font-weight:700;margin:0 4px 4px 0}
  .ax-hint{font-size:11px;color:#64748b;margin-top:4px}
  html.ax-hc body,html.ax-hc .ax-modal,html.ax-hc .ax-menu{outline:1px solid #60a5fa}
  html.ax-hc a,html.ax-hc button{outline-offset:1px}
  html.ax-hc input,html.ax-hc select,html.ax-hc textarea{border-color:#60a5fa!important}
  .ax-openmode-bar{display:inline-flex;align-items:center;gap:4px;padding:3px;border-radius:8px;border:1px solid #d9e1ed;background:#fff;box-shadow:0 1px 2px rgba(16,32,61,.05)}
  .ax-openmode-lbl{font-size:11px;font-weight:700;color:#64748b;padding:0 6px;white-space:nowrap}
  .ax-openmode-btn{border:0;border-radius:6px;background:transparent;color:#475569;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer;white-space:nowrap;transition:all .15s}
  .ax-openmode-btn:hover{color:#1976d2;background:#f1f5f9}
  .ax-openmode-btn.ax-on{background:#1976d2;color:#fff;box-shadow:0 1px 4px rgba(25,118,210,.35)}

  /* ── 사이드바 보이기/숨기기 및 드래그 폭 조절 (STD-UI-08, AX-ERP 기준) ── */
  html.ax-sb-dragging,html.ax-sb-dragging *{cursor:col-resize!important;user-select:none!important}
  aside.ax-sb{position:relative!important}
  .ax-sb-head:not(.sticky){position:relative!important}
  .ax-sb-head{padding-right:44px!important}
  .ax-sb-toggle{position:absolute;right:10px;top:50%;transform:translateY(-50%);width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:4px;background:transparent;color:#e2e8f0;cursor:pointer;padding:0;transition:background .15s,color .15s}
  .ax-sb-toggle:hover{background:rgba(255,255,255,.12);color:#fff}
  html:not(.ax-sb-collapsed) aside{width:var(--ax-sb-w,250px)!important;min-width:var(--ax-sb-w,250px)!important;max-width:var(--ax-sb-w,250px)!important;position:relative!important}
  html:not(.ax-sb-collapsed) nav.sidebar{width:var(--ax-sb-w,250px)!important;min-width:var(--ax-sb-w,250px)!important;max-width:var(--ax-sb-w,250px)!important}
  html:not(.ax-sb-collapsed) body:not(.eis-presentation-mode) nav.sidebar~main.main{margin-left:var(--ax-sb-w,250px)!important}
  html:not(.ax-sb-collapsed) .mes-layout,html:not(.ax-sb-collapsed) .pp-portal-layout,html:not(.ax-sb-collapsed) .ep-layout-split,html:not(.ax-sb-collapsed) .portal-shell .workspace,html:not(.ax-sb-collapsed) .ax-sb-layout.ax-sb-grid{grid-template-columns:var(--ax-sb-w,250px) minmax(0,1fr)!important}
  html.ax-sb-collapsed aside{width:56px!important;min-width:56px!important;max-width:56px!important;padding:0!important;overflow:hidden!important;position:relative!important}
  html.ax-sb-collapsed nav.sidebar{width:56px!important;min-width:56px!important;max-width:56px!important;padding:0!important;overflow:hidden!important}
  html.ax-sb-collapsed body:not(.eis-presentation-mode) nav.sidebar~main.main{margin-left:56px!important}
  html.ax-sb-collapsed .mes-layout,html.ax-sb-collapsed .pp-portal-layout,html.ax-sb-collapsed .ep-layout-split,html.ax-sb-collapsed .portal-shell .workspace,html.ax-sb-collapsed .ax-sb-layout.ax-sb-grid{grid-template-columns:56px minmax(0,1fr)!important}
  html.ax-sb-collapsed aside:not(.ax-sb-native)>:not(:first-child):not(.ax-sb-head):not(.ax-sb-resizer),html.ax-sb-collapsed nav.sidebar:not(.ax-sb-native)>:not(:first-child):not(.ax-sb-head):not(.ax-sb-resizer){display:none!important}
  html.ax-sb-collapsed aside:not(.ax-sb-native)>:first-child,html.ax-sb-collapsed aside .ax-sb-head,html.ax-sb-collapsed nav.sidebar:not(.ax-sb-native)>:first-child,html.ax-sb-collapsed nav.sidebar .ax-sb-head{padding:14px 0!important;margin-top:0!important;min-height:52px!important;display:flex!important;align-items:center!important;justify-content:center!important}
  html.ax-sb-collapsed aside:not(.ax-sb-native)>:first-child>:not(.ax-sb-toggle),html.ax-sb-collapsed aside .ax-sb-head>:not(.ax-sb-toggle),html.ax-sb-collapsed nav.sidebar:not(.ax-sb-native)>:first-child>:not(.ax-sb-toggle),html.ax-sb-collapsed nav.sidebar .ax-sb-head>:not(.ax-sb-toggle){display:none!important}
  html.ax-sb-collapsed aside .ax-sb-toggle,html.ax-sb-collapsed nav.sidebar .ax-sb-toggle{position:static!important;transform:none!important;margin:0 auto!important}
  .ax-sb-resizer{position:absolute;top:0;right:-2px;bottom:0;width:7px;cursor:col-resize;z-index:40;background:transparent;transition:background .15s}
  .ax-sb-resizer:hover,.ax-sb-resizer.ax-active{background:rgba(25,118,210,.45)}
  .ax-sb-resizer::after{content:"";position:absolute;top:50%;left:2px;transform:translateY(-50%);width:2px;height:28px;border-radius:2px;background:rgba(148,163,184,.45)}
  .ax-sb-resizer:hover::after,.ax-sb-resizer.ax-active::after{background:#1976d2}

  /* ── 공지·알람 버튼 및 센터 (STD-UI-09, AX-MES 기준) ── */
  .ax-bell{position:relative;display:inline-flex;align-items:center}
  .ax-bell-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:0;border-radius:6px;background:transparent;color:#d1d5db;cursor:pointer;padding:0;transition:background .15s,color .15s}
  .ax-bell-btn:hover{background:rgba(255,255,255,.12);color:#fff}
  body.light header .ax-bell-btn{color:#334155!important}
  body.light header .ax-bell-btn:hover{background:rgba(0,0,0,.06)}
  .ax-bell-badge{position:absolute;top:-2px;right:-2px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font-size:9px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;line-height:1;box-shadow:0 0 0 1.5px #111b3d}
  .ax-bell-badge[hidden]{display:none}
  .ax-bell-panel{position:absolute;right:0;top:calc(100% + 6px);width:356px;max-width:92vw;background:#fff;color:#1f2937;border:1px solid #d9e1ed;border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.22);z-index:2147483050;overflow:hidden;line-height:1.4}
  .ax-bell-panel[hidden]{display:none}
  .ax-bell-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #e5e7eb;background:#f8fafc}
  .ax-bell-head strong{font-size:12.5px;font-weight:700;color:#172033}
  .ax-bell-actions{display:flex;align-items:center;gap:6px}
  .ax-bell-actions button{border:1px solid #d1d5db;background:#fff;color:#334155;border-radius:4px;padding:3px 7px;font-size:11px;font-weight:600;cursor:pointer}
  .ax-bell-actions button:hover{border-color:#1976d2;color:#1976d2}
  .ax-bell-tabs{display:flex;gap:4px;padding:7px 10px;border-bottom:1px solid #f1f5f9;background:#fff}
  .ax-bell-tabs button{border:0;background:transparent;color:#64748b;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer}
  .ax-bell-tabs button.ax-on{background:#e8f1fd;color:#1976d2}
  .ax-bell-list{max-height:290px;overflow-y:auto}
  .ax-bell-item{width:100%;display:flex;flex-direction:column;gap:3px;padding:10px 12px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;text-align:left;cursor:pointer;transition:background .12s}
  .ax-bell-item:last-child{border-bottom:0}
  .ax-bell-item:hover{background:#f8fafc}
  .ax-bell-item.ax-unread{background:#f0f7ff}
  .ax-bell-top{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%}
  .ax-bell-tag{font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;white-space:nowrap}
  .ax-tag-notice{background:#e0f2fe;color:#0369a1}
  .ax-tag-alarm{background:#fef3c7;color:#b45309}
  .ax-tag-urgent{background:#fee2e2;color:#b91c1c}
  .ax-bell-time{font-size:10px;color:#94a3b8}
  .ax-bell-title{font-size:12px;font-weight:700;color:#1e293b;display:flex;align-items:center;gap:5px}
  .ax-bell-dot{width:6px;height:6px;border-radius:50%;background:#ef4444;flex-shrink:0}
  .ax-bell-desc{font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ax-bell-empty{padding:24px 12px;text-align:center;color:#94a3b8;font-size:12px}
  .ax-modal input[type=text],.ax-modal select,.ax-modal textarea{width:100%;padding:6px 8px;border:1px solid #d1d5db;border-radius:5px;font:inherit;font-size:12px;box-sizing:border-box}

  /* ── AX-EIS 공식 다크 팔레트 기반 공통 다크 모드 (STD-UI-04) ── */
  html.ax-dark{color-scheme:dark;--bg:#0f1117;--surface:#1a1d27;--surface2:#22263a;--border:#2e3352;--text:#e2e6f0;--text2:#8a92b2;--primary:#4f8ef7;--background:#0f1117;--foreground:#e2e6f0}
  html.ax-dark body,html.ax-dark .workspace,html.ax-dark .mes-shell,html.ax-dark .portal-shell,html.ax-dark .pp-portal-shell,html.ax-dark .rd-portal,html.ax-dark .rd-workspace,html.ax-dark .rd-workspace main,html.ax-dark .bg-canvas{background:#0f1117!important;color:#e2e6f0!important}
  html.ax-dark header,html.ax-dark .platform-header,html.ax-dark .ep-header,html.ax-dark .mes-header,html.ax-dark .portal-header,html.ax-dark .pp-platform-header,html.ax-dark .rd-platform-header{background:#0b1020!important;border-bottom:1px solid #2e3352}
  html.ax-dark .ax-std-nav,html.ax-dark .domain-nav,html.ax-dark .ep-nav,html.ax-dark .mes-nav,html.ax-dark .portal-nav,html.ax-dark .pp-domain-nav,html.ax-dark .rd-domain-nav{background:#151d36!important;border-bottom-color:#2e3352!important}
  html.ax-dark .system-card,html.ax-dark .mother-card,html.ax-dark .kpi-grid article,html.ax-dark .service-panel,html.ax-dark .ep-card,html.ax-dark .ep-sidebar,html.ax-dark .mes-sidebar,html.ax-dark .sidebar,html.ax-dark .pp-sidebar,html.ax-dark .panel,html.ax-dark .kpi-card,html.ax-dark .token-panel,html.ax-dark .metric,html.ax-dark .notice,html.ax-dark .bg-white,html.ax-dark .bg-card,html.ax-dark aside{background:#1a1d27!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-recent-bar,html.ax-dark footer{background:#1a1d27!important;border-color:#2e3352!important;color:#8a92b2!important}
  html.ax-dark .ax-recent-bar b{color:#e2e6f0!important}
  html.ax-dark .ax-recent-bar a{background:#22263a!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-recent-bar a.ax-cur,html.ax-dark .ax-recent-bar a:hover{border-color:#4f8ef7!important;color:#4f8ef7!important;background:rgba(79,142,247,.14)!important}
  html.ax-dark .ax-menu,html.ax-dark .ax-modal,html.ax-dark .ax-bell-panel{background:#1a1d27!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-menu-card{background:#22263a!important;border-bottom-color:#2e3352!important}
  html.ax-dark .ax-theme-toggle{background:#22263a!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-menu-title,html.ax-dark .ax-msec{color:#e2e6f0!important;border-bottom-color:#2e3352!important}
  html.ax-dark .ax-menu-sub,html.ax-dark .ax-hint{color:#8a92b2!important}
  html.ax-dark .ax-ro{background:#22263a!important;color:#cbd5e1!important}
  html.ax-dark .ax-pill{background:rgba(79,142,247,.2)!important;color:#93c5fd!important}
  html.ax-dark .ax-mtabs{border-bottom-color:#2e3352!important}
  html.ax-dark .ax-mtab{color:#8a92b2!important}
  html.ax-dark .ax-mtab.ax-on{color:#4f8ef7!important;border-bottom-color:#4f8ef7!important}
  html.ax-dark .ax-openmode-bar{background:#1a1d27!important;border-color:#2e3352!important}
  html.ax-dark .ax-openmode-lbl{color:#8a92b2!important}
  html.ax-dark .ax-openmode-btn{color:#cbd5e1!important}
  html.ax-dark .ax-openmode-btn:hover{background:#22263a!important;color:#fff!important}
  html.ax-dark .ax-openmode-btn.ax-on{background:#4f8ef7!important;color:#fff!important}
  html.ax-dark .ax-menu button,html.ax-dark .ax-bell-tabs,html.ax-dark .ax-bell-item{background:#1a1d27!important;color:#e2e6f0!important;border-bottom-color:#2e3352!important}
  html.ax-dark .ax-bell-head{background:#22263a!important;border-bottom-color:#2e3352!important}
  html.ax-dark .ax-bell-head strong,html.ax-dark .ax-bell-title{color:#e2e6f0!important}
  html.ax-dark .ax-bell-desc,html.ax-dark .ax-bell-time{color:#8a92b2!important}
  html.ax-dark .ax-bell-item.ax-unread{background:#1e2640!important}
  html.ax-dark .ax-bell-item:hover{background:#22263a!important}
  html.ax-dark .ax-bell-actions button{background:#22263a!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-bell-tabs button.ax-on{background:rgba(79,142,247,.2)!important;color:#4f8ef7!important}
  html.ax-dark .ax-menu button:hover{background:#22263a!important}
  html.ax-dark .ax-menu hr{border-top-color:#2e3352!important}
  html.ax-dark .ax-modal dt{color:#8a92b2!important}
  html.ax-dark .ax-modal button{background:#22263a!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .ax-modal button.ax-primary{background:#4f8ef7!important;border-color:#4f8ef7!important;color:#fff!important}
  html.ax-dark h1,html.ax-dark h2,html.ax-dark h3,html.ax-dark .system-card h3,html.ax-dark .mother-card h3,html.ax-dark .kpi-grid strong,html.ax-dark .metric strong,html.ax-dark .text-slate-800,html.ax-dark .text-text-primary{color:#e2e6f0!important}
  html.ax-dark .intro span,html.ax-dark .section-heading > span,html.ax-dark .system-card p,html.ax-dark .mother-card p,html.ax-dark .kpi-grid span,html.ax-dark .kpi-grid small,html.ax-dark .hint,html.ax-dark .text-slate-500,html.ax-dark .text-text-secondary{color:#8a92b2!important}
  html.ax-dark table,html.ax-dark .table-wrap{background:#1a1d27!important;border-color:#2e3352!important}
  html.ax-dark th{background:#22263a!important;color:#8a92b2!important;border-color:#2e3352!important}
  html.ax-dark td{color:#e2e6f0!important;border-color:#2e3352!important}
  html.ax-dark input,html.ax-dark select,html.ax-dark textarea{background:#22263a!important;border-color:#2e3352!important;color:#e2e6f0!important}
  html.ax-dark .service-links a,html.ax-dark .sidebar-nav a,html.ax-dark .sidebar-nav button,html.ax-dark .pp-sidebar a,html.ax-dark .mes-sidebar section span{color:#c9d3e8!important;border-color:#2e3352!important}
  html.ax-dark .service-links a{background:#22263a!important}
  html.ax-dark .pp-sidebar section,html.ax-dark .mes-sidebar section,html.ax-dark .sidebar section{border-bottom-color:#2e3352!important}
  `;
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  // ── 테마 ──────────────────────────────────────────────
  const isEis = () => !!document.querySelector('.theme-toggle');
  function currentTheme() {
    if (isEis()) return document.body.classList.contains('light') ? 'light' : 'dark';
    return document.documentElement.classList.contains('ax-dark') ? 'dark' : 'light';
  }
  function applyTheme(mode) {
    if (isEis()) {
      const wantLight = mode === 'light';
      const isLightNow = document.body.classList.contains('light');
      if (wantLight !== isLightNow) {
        if (typeof window.toggleTheme === 'function') {
          try { window.toggleTheme(); } catch { document.body.classList.toggle('light', wantLight); }
        } else {
          document.body.classList.toggle('light', wantLight);
        }
      }
      const label = document.getElementById('themeLabel');
      if (label) label.textContent = wantLight ? '☀️ 라이트' : '🌙 다크';
    } else {
      document.documentElement.classList.toggle('ax-dark', mode === 'dark');
    }
    document.querySelectorAll('.ax-theme-toggle').forEach((el) => {
      el.dataset.mode = mode;
      const lbl = el.querySelector('.ax-theme-label');
      if (lbl) lbl.textContent = mode === 'light' ? '☀️ 라이트' : '🌙 다크';
    });
  }
  function setTheme(mode) { cookie.set('ax_theme', mode); applyTheme(mode); }

  // ── 사용자 · 기본값 · 환경 설정 4대 표준 영역 (STD-UI-06) ────────
  const DEFAULT_USER_EXT = {
    empNo: 'EMP-2026-0001',
    dept: '전사 AX플랫폼팀 (MIS)',
    title: '수석 아키텍트',
    phone: '010-0000-4110',
    alias: '',
    statusNote: '',
    env: 'DEV',
    roles: ['portal-admin', 'platform:admin', 'mes:admin'],
    impersonatedRole: '',
  };
  const DEFAULT_WORK_DEFAULTS = {
    variant: 'HQ_STD',
    companyCode: 'AX',
    plantCode: 'P01',
    storageLoc: 'WH-FG-01',
    lineCode: 'WC-ASSY-01',
    costCenter: 'CC-1100',
    purchOrg: 'PO-10',
    currency: 'KRW',
    oooEnabled: false,
    oooFrom: '',
    oooTo: '',
    delegateUser: '',
    notifyOnDelegate: true,
  };
  const DEFAULT_PREFS = {
    language: 'ko-KR',
    timeZone: 'Asia/Seoul',
    dateFormat: 'YYYY-MM-DD',
    timeFormat: '24h',
    numberFormat: '1,234.56',
    fontScale: '100',
    highContrast: false,
    tableRows: '20',
    channels: { banner: true, email: true, mobile: false },
    importanceFilter: 'all',
    openMode: 'self',
  };
  const VARIANT_PRESETS = {
    HQ_STD: { companyCode: 'AX', plantCode: 'P01', storageLoc: 'WH-FG-01', lineCode: 'WC-ASSY-01', costCenter: 'CC-1100', purchOrg: 'PO-10', currency: 'KRW' },
    PLANT_MES: { companyCode: 'AX', plantCode: 'P01', storageLoc: 'WH-RM-01', lineCode: 'WC-SMT-01', costCenter: 'CC-2400', purchOrg: 'PO-20', currency: 'KRW' },
    GLOBAL_USD: { companyCode: 'AX', plantCode: 'P01', storageLoc: 'WH-FG-01', lineCode: 'WC-ASSY-01', costCenter: 'CC-3100', purchOrg: 'PO-30', currency: 'USD' },
  };
  const MODULE_ACCESS_LIST = ['EP', 'ERP', 'MES', 'PLM', 'PM', 'WMS', 'CRM', 'QMS', 'EHS', 'FPnMRP', 'R&D', 'EIS', 'SCM', 'IMP', 'AMP', 'HRP'];

  function currentUser() {
    const live = window.AX_USER;
    if (live && (live.name || live.email)) return live;
    const saved = readJson('ax_user', null);
    return saved && (saved.name || saved.email) ? saved : null;
  }
  function getUserProfile() {
    const u = currentUser() || {};
    const ext = readJson('ax_user_ext', {});
    return {
      ...DEFAULT_USER_EXT,
      ...ext,
      name: u.name || ext.alias || 'AX 관리자',
      email: u.email || 'user@ax.local',
      empNo: u.empNo || ext.empNo || DEFAULT_USER_EXT.empNo,
      dept: u.dept || ext.dept || DEFAULT_USER_EXT.dept,
      title: u.title || ext.title || DEFAULT_USER_EXT.title,
      roles: Array.isArray(u.roles) && u.roles.length ? u.roles : DEFAULT_USER_EXT.roles,
    };
  }
  function saveUserExt(patch) {
    const cur = readJson('ax_user_ext', {});
    const next = { ...cur, ...patch };
    cookie.set('ax_user_ext', JSON.stringify(next));
    renderUserMenuCard();
    return next;
  }
  function getUserDefaults() {
    const d = readJson('ax_defaults', {});
    const merged = { ...DEFAULT_WORK_DEFAULTS, ...(d || {}) };
    window.AX_DEFAULTS = merged;
    return merged;
  }
  function saveUserDefaults(patch) {
    const next = { ...getUserDefaults(), ...patch };
    cookie.set('ax_defaults', JSON.stringify(next));
    window.AX_DEFAULTS = next;
    renderUserMenuCard();
    window.dispatchEvent(new CustomEvent('ax-prefs-change', { detail: { defaults: next, prefs: getUserPrefs() } }));
    return next;
  }
  function getUserPrefs() {
    const p = readJson('ax_prefs', {});
    const merged = {
      ...DEFAULT_PREFS,
      ...(p || {}),
      channels: { ...DEFAULT_PREFS.channels, ...(p?.channels || {}) },
    };
    window.AX_PREFS = merged;
    return merged;
  }
  function applyOpenMode() {
    const mode = getUserPrefs().openMode === 'blank' ? 'blank' : 'self';
    document.querySelectorAll('.system-card, .mother-card, .domain-nav a:not([href^="#"])').forEach((el) => {
      if (mode === 'blank') {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noreferrer');
      } else {
        el.removeAttribute('target');
        el.removeAttribute('rel');
      }
      if (el.matches('.system-card, .mother-card')) {
        const b = el.querySelector('b');
        if (b) {
          if (!b.dataset.baseLabel) b.dataset.baseLabel = b.textContent.replace(/\s*[→↗]\s*$/, '').trim() || '열기';
          b.textContent = mode === 'blank' ? `${b.dataset.baseLabel} ↗` : `${b.dataset.baseLabel} →`;
        }
      }
    });
    const heading = document.querySelector('.system-grid')?.previousElementSibling;
    if (heading && heading.classList.contains('section-heading')) {
      let bar = heading.querySelector('.ax-openmode-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'ax-openmode-bar';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', '모듈 열기 방식');
        bar.innerHTML = `<span class="ax-openmode-lbl">모듈 열기</span>
          <button type="button" class="ax-openmode-btn" data-om="self">현재 화면 대체</button>
          <button type="button" class="ax-openmode-btn" data-om="blank">새 창으로 열기</button>`;
        bar.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-om]');
          if (btn) saveUserPrefs({ openMode: btn.dataset.om === 'blank' ? 'blank' : 'self' });
        });
        const hint = heading.querySelector(':scope > span');
        if (hint) hint.replaceWith(bar); else heading.appendChild(bar);
      }
      bar.querySelectorAll('[data-om]').forEach((b) => b.classList.toggle('ax-on', b.dataset.om === mode));
    }
  }
  function applyPrefs() {
    const prefs = getUserPrefs();
    const scale = Number.parseInt(prefs.fontScale, 10);
    document.documentElement.style.fontSize = Number.isFinite(scale) && scale !== 100 ? `${scale}%` : '';
    document.documentElement.classList.toggle('ax-hc', !!prefs.highContrast);
    window.AX_DEFAULTS = getUserDefaults();
    applyOpenMode();
    renderNotifications();
  }
  function saveUserPrefs(patch) {
    const cur = getUserPrefs();
    const next = { ...cur, ...patch, channels: { ...cur.channels, ...(patch?.channels || {}) } };
    cookie.set('ax_prefs', JSON.stringify(next));
    window.AX_PREFS = next;
    applyPrefs();
    window.dispatchEvent(new CustomEvent('ax-prefs-change', { detail: { defaults: getUserDefaults(), prefs: next } }));
    return next;
  }
  function formatDate(input) {
    const d = input instanceof Date ? input : new Date(input || Date.now());
    if (Number.isNaN(d.getTime())) return String(input || '-');
    const prefs = getUserPrefs();
    const pad = (n) => String(n).padStart(2, '0');
    const yyyy = d.getFullYear();
    const mm = pad(d.getMonth() + 1);
    const dd = pad(d.getDate());
    const datePart = prefs.dateFormat === 'YYYY.MM.DD' ? `${yyyy}.${mm}.${dd}`
      : prefs.dateFormat === 'MM/DD/YYYY' ? `${mm}/${dd}/${yyyy}` : `${yyyy}-${mm}-${dd}`;
    const h24 = d.getHours();
    const min = pad(d.getMinutes());
    const timePart = prefs.timeFormat === '12h'
      ? `${h24 >= 12 ? 'PM' : 'AM'} ${pad(h24 % 12 || 12)}:${min}` : `${pad(h24)}:${min}`;
    return `${datePart} ${timePart}`;
  }
  function formatNumber(num) {
    const val = Number(num);
    if (!Number.isFinite(val)) return String(num ?? '-');
    const prefs = getUserPrefs();
    const locale = prefs.numberFormat === '1.234,56' ? 'de-DE' : 'en-US';
    return val.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const userLabel = () => {
    const p = getUserProfile();
    return p.alias ? `${p.name} (${p.alias})` : (p.name || p.email || '사용자');
  };
  function initialsOf(name) {
    const s = String(name || 'AX').trim();
    const parts = s.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  }
  function renderUserMenuCard() {
    const card = document.querySelector('.ax-menu-card');
    if (!card) return;
    const p = getUserProfile();
    const d = getUserDefaults();
    const roleTag = p.impersonatedRole ? `<span class="ax-imp-badge">가장:${esc(p.impersonatedRole)}</span>` : '';
    const oooTag = d.oooEnabled ? '<span class="ax-imp-badge">부재중</span>' : '';
    card.innerHTML = `<div class="ax-menu-ini">${esc(initialsOf(p.name))}</div>
      <div class="ax-menu-meta">
        <div class="ax-menu-title"><span>${esc(p.name)}</span><span class="ax-env-badge">${esc(p.env)}</span>${oooTag}${roleTag}</div>
        <div class="ax-menu-sub">${esc(p.dept)} · ${esc(p.empNo)}</div>
        <div class="ax-menu-sub">${esc(p.email)}</div>
      </div>`;
  }

  async function logout() {
    let hint = null; // 모듈이 { idToken, clientId }를 돌려주면 Keycloak 확인 화면 없이 단일 로그아웃한다
    try { if (typeof window.AX_LOGOUT === 'function') hint = await window.AX_LOGOUT(); } catch { /* 모듈 세션 정리 실패여도 SSO 로그아웃은 계속한다 */ }
    try {
      sessionStorage.clear();
      Object.keys(localStorage).filter((k) => /token|session/i.test(k)).forEach((k) => localStorage.removeItem(k));
    } catch { /* 저장소 접근 불가 환경 */ }
    cookie.del('ax_user');
    const ext = readJson('ax_user_ext', {});
    if (ext.impersonatedRole) { ext.impersonatedRole = ''; cookie.set('ax_user_ext', JSON.stringify(ext)); }
    const url = new URL(`${ISSUER}/protocol/openid-connect/logout`);
    const useHint = hint && typeof hint.idToken === 'string' && typeof hint.clientId === 'string';
    url.searchParams.set('client_id', useHint ? hint.clientId : 'ax-platform-web');
    if (useHint) url.searchParams.set('id_token_hint', hint.idToken);
    url.searchParams.set('post_logout_redirect_uri', `${EP}/`);
    location.assign(url.toString());
  }

  function modal(title, bodyHtml, onOk, opts) {
    document.querySelectorAll('.ax-modal-bg').forEach((el) => el.remove());
    const bg = document.createElement('div');
    bg.className = 'ax-modal-bg';
    const cls = opts?.lg ? 'ax-modal ax-modal-lg' : 'ax-modal';
    const cancelBtn = opts?.cancel ? '<button type="button" data-cancel>취소</button>' : '';
    const okLabel = opts?.okLabel || '확인';
    bg.innerHTML = `<div class="${cls}"><h3>${title}</h3>${bodyHtml}<div class="ax-actions">${cancelBtn}<button type="button" class="ax-primary" data-ok>${okLabel}</button></div></div>`;
    const close = (save) => {
      if (save) onOk?.(bg);
      bg.remove();
    };
    bg.addEventListener('click', (e) => {
      if (e.target === bg || e.target.hasAttribute('data-cancel')) close(false);
      else if (e.target.hasAttribute('data-ok')) close(true);
    });
    document.body.appendChild(bg);
    return bg;
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function wireModalTabs(bg) {
    bg.querySelectorAll('[data-mtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.mtab;
        bg.querySelectorAll('[data-mtab]').forEach((b) => b.classList.toggle('ax-on', b === btn));
        bg.querySelectorAll('[data-mpane]').forEach((p) => { p.hidden = p.dataset.mpane !== key; });
      });
    });
  }

  function showProfile() {
    const p = getUserProfile();
    const d = getUserDefaults();
    const isAdmin = p.roles.some((r) => /admin|master|pmo/i.test(r));
    const activeRoles = p.impersonatedRole ? [`[가장] ${p.impersonatedRole}`] : p.roles;
    const html = `
      <div class="ax-mtabs">
        <button type="button" class="ax-mtab ax-on" data-mtab="hrp">프로필 · 인사정보 (HRP SSOT)</button>
        <button type="button" class="ax-mtab" data-mtab="acct">계정 · 권한 · 소속</button>
        <button type="button" class="ax-mtab" data-mtab="support">도움말 · 진단</button>
      </div>
      <div class="ax-mpane" data-mpane="hrp">
        <div class="ax-msec"><span>인사 마스터 (HRP SSOT)</span><span class="ax-ro">읽기 전용 (Read-Only)</span></div>
        <dl>
          <dt>성명 · 사번</dt><dd>${esc(p.name)} · <code>${esc(p.empNo)}</code></dd>
          <dt>소속 · 직책</dt><dd>${esc(p.dept)} / ${esc(p.title)}</dd>
          <dt>사내 이메일</dt><dd>${esc(p.email)}</dd>
        </dl>
        <div class="ax-msec"><span>개인 포털 연락 · 표시 (편집 가능)</span></div>
        <dl>
          <dt>표시 별칭</dt><dd><input type="text" name="alias" value="${esc(p.alias)}" placeholder="미입력 시 이름 사용"></dd>
          <dt>비상 연락처</dt><dd><input type="text" name="phone" value="${esc(p.phone)}" placeholder="010-0000-0000"></dd>
          <dt>상태 메시지</dt><dd><input type="text" name="statusNote" value="${esc(p.statusNote)}" placeholder="예: 품질 감사 지원 중"></dd>
        </dl>
      </div>
      <div class="ax-mpane" data-mpane="acct" hidden>
        <div class="ax-msec"><span>시스템 역할 (RBAC) 및 모듈 접근 권한</span></div>
        <dl>
          <dt>할당 역할</dt><dd>${activeRoles.map((r) => `<span class="ax-pill">${esc(r)}</span>`).join('')}</dd>
          <dt>회사 · 사업장</dt><dd>회사코드 <code>${esc(d.companyCode)}</code> / 플랜트 <code>${esc(d.plantCode)}</code></dd>
          <dt>접속 환경</dt><dd><span class="ax-env-badge">${esc(p.env)}</span> Keycloak SSO (${esc(ISSUER)})</dd>
          <dt>접근 가능 모듈</dt><dd>${MODULE_ACCESS_LIST.map((m) => `<span class="ax-pill">${esc(m)}</span>`).join('')}</dd>
        </dl>
      </div>
      <div class="ax-mpane" data-mpane="support" hidden>
        <div class="ax-msec"><span>도움말 및 포털 시스템 정보 (About)</span></div>
        <dl>
          <dt>현재 모듈</dt><dd>${esc(brand())} (${esc(location.origin)})</dd>
          <dt>공통 셸 버전</dt><dd>AX-EP Common Shell v1.3 · 규칙집 <code>AX-EP-STD-001 v1.3</code></dd>
          <dt>표준 매뉴얼</dt><dd><a href="${EP}/imp.html" target="_blank" rel="noreferrer" style="color:#1976d2">AX-IMP 개발 표준 규칙집 열기</a></dd>
          <dt>IT 지원</dt><dd>MIS 전산팀 · 내선 4110 (Service Desk)</dd>
        </dl>
        ${isAdmin ? `<div class="ax-msec"><span>관리자 진단 · 사용자 가장 (Impersonate Role)</span></div>
        <dl>
          <dt>역할 시뮬레이션</dt>
          <dd>
            <select name="impersonatedRole">
              <option value="" ${!p.impersonatedRole ? 'selected' : ''}>해제 (본인 관리자 권한 유지)</option>
              <option value="MES_OPERATOR" ${p.impersonatedRole === 'MES_OPERATOR' ? 'selected' : ''}>현장 작업자 (MES/QMS Operator)</option>
              <option value="ERP_FINANCE" ${p.impersonatedRole === 'ERP_FINANCE' ? 'selected' : ''}>ERP 회계·구매 담당</option>
              <option value="PLM_ENGINEER" ${p.impersonatedRole === 'PLM_ENGINEER' ? 'selected' : ''}>PLM·R&amp;D 설계 담당</option>
            </select>
            <div class="ax-hint">가장 활성화 시 설정의 업무 기본값 항목이 해당 역할(RBAC)에 맞춰 동적으로 제어됩니다.</div>
          </dd>
        </dl>` : ''}
      </div>`;
    const bg = modal('내 정보 및 계정', html, (el) => {
      saveUserExt({
        alias: el.querySelector('[name="alias"]')?.value?.trim() || '',
        phone: el.querySelector('[name="phone"]')?.value?.trim() || '',
        statusNote: el.querySelector('[name="statusNote"]')?.value?.trim() || '',
        ...(el.querySelector('[name="impersonatedRole"]') ? { impersonatedRole: el.querySelector('[name="impersonatedRole"]').value } : {}),
      });
    }, { lg: true, cancel: true, okLabel: '저장' });
    wireModalTabs(bg);
  }

  function showSettings() {
    const p = getUserProfile();
    const d = getUserDefaults();
    const pr = getUserPrefs();
    const curTheme = currentTheme();
    const uiMode = pr.highContrast ? 'hc' : curTheme;
    const isOperator = p.impersonatedRole === 'MES_OPERATOR';
    const html = `
      <div class="ax-mtabs">
        <button type="button" class="ax-mtab ax-on" data-mtab="defaults">업무 기본값</button>
        <button type="button" class="ax-mtab" data-mtab="ooo">결재 · 위임</button>
        <button type="button" class="ax-mtab" data-mtab="region">언어 · 지역</button>
        <button type="button" class="ax-mtab" data-mtab="ui">화면 · 알림 · 이력</button>
      </div>
      <div class="ax-mpane" data-mpane="defaults">
        <div class="ax-msec"><span>공통 업무 파라미터 (SAP Fiori Default Values 표준)</span></div>
        <dl>
          <dt>설정 세트(Variant)</dt>
          <dd>
            <select name="variant">
              <option value="HQ_STD" ${d.variant === 'HQ_STD' ? 'selected' : ''}>본사 표준 세트 (HQ_STD)</option>
              <option value="PLANT_MES" ${d.variant === 'PLANT_MES' ? 'selected' : ''}>현장 생산 세트 (PLANT_MES)</option>
              <option value="GLOBAL_USD" ${d.variant === 'GLOBAL_USD' ? 'selected' : ''}>글로벌 수출 세트 (GLOBAL_USD)</option>
            </select>
          </dd>
          <dt>기본 회사코드</dt><dd><input type="text" name="companyCode" value="${esc(d.companyCode)}"></dd>
          <dt>사업장 / 플랜트</dt><dd><input type="text" name="plantCode" value="${esc(d.plantCode)}"></dd>
          <dt>창고 / 작업라인</dt><dd><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px"><input type="text" name="storageLoc" value="${esc(d.storageLoc)}" placeholder="창고"><input type="text" name="lineCode" value="${esc(d.lineCode)}" placeholder="라인"></div></dd>
          ${isOperator
            ? '<dt>회계·구매 기본값</dt><dd><span class="ax-ro">현장 작업자(MES_OPERATOR) 역할은 숨김 처리됨</span></dd>'
            : `<dt>원가센터 / 구매조직</dt><dd><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px"><input type="text" name="costCenter" value="${esc(d.costCenter)}" placeholder="원가센터"><input type="text" name="purchOrg" value="${esc(d.purchOrg)}" placeholder="구매조직"></div></dd>
               <dt>기본 통화</dt><dd><select name="currency"><option value="KRW" ${d.currency === 'KRW' ? 'selected' : ''}>KRW (원)</option><option value="USD" ${d.currency === 'USD' ? 'selected' : ''}>USD (달러)</option><option value="EUR" ${d.currency === 'EUR' ? 'selected' : ''}>EUR (유로)</option><option value="JPY" ${d.currency === 'JPY' ? 'selected' : ''}>JPY (엔)</option></select></dd>`}
        </dl>
      </div>
      <div class="ax-mpane" data-mpane="ooo" hidden>
        <div class="ax-msec"><span>부재중 및 결재 위임 (Oracle Fusion Out-of-Office 표준)</span></div>
        <dl>
          <dt>부재중 활성화</dt><dd><label><input type="checkbox" name="oooEnabled" ${d.oooEnabled ? 'checked' : ''}> 결재 자동 위임 사용</label></dd>
          <dt>부재 기간</dt><dd><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px"><input type="text" name="oooFrom" value="${esc(d.oooFrom)}" placeholder="YYYY-MM-DD"><input type="text" name="oooTo" value="${esc(d.oooTo)}" placeholder="YYYY-MM-DD"></div></dd>
          <dt>결재 대리인</dt><dd><input type="text" name="delegateUser" value="${esc(d.delegateUser)}" placeholder="대리인 사번 또는 이메일"></dd>
          <dt>알림 수신</dt><dd><label><input type="checkbox" name="notifyOnDelegate" ${d.notifyOnDelegate ? 'checked' : ''}> 위임 결재 내역 알림 수신</label></dd>
        </dl>
      </div>
      <div class="ax-mpane" data-mpane="region" hidden>
        <div class="ax-msec"><span>언어 및 지역 포맷 (엑셀·다국가 호환성 기준)</span></div>
        <dl>
          <dt>표시 언어</dt><dd><select name="language"><option value="ko-KR" ${pr.language === 'ko-KR' ? 'selected' : ''}>한국어 (ko-KR)</option><option value="en-US" ${pr.language === 'en-US' ? 'selected' : ''}>English (en-US)</option><option value="ja-JP" ${pr.language === 'ja-JP' ? 'selected' : ''}>日本語 (ja-JP)</option></select></dd>
          <dt>표준 시간대</dt><dd><select name="timeZone"><option value="Asia/Seoul" ${pr.timeZone === 'Asia/Seoul' ? 'selected' : ''}>Asia/Seoul (UTC+09:00)</option><option value="UTC" ${pr.timeZone === 'UTC' ? 'selected' : ''}>UTC (UTC+00:00)</option><option value="America/New_York" ${pr.timeZone === 'America/New_York' ? 'selected' : ''}>America/New_York (EST)</option></select></dd>
          <dt>날짜 형식</dt><dd><select name="dateFormat"><option value="YYYY-MM-DD" ${pr.dateFormat === 'YYYY-MM-DD' ? 'selected' : ''}>YYYY-MM-DD</option><option value="YYYY.MM.DD" ${pr.dateFormat === 'YYYY.MM.DD' ? 'selected' : ''}>YYYY.MM.DD</option><option value="MM/DD/YYYY" ${pr.dateFormat === 'MM/DD/YYYY' ? 'selected' : ''}>MM/DD/YYYY</option></select></dd>
          <dt>시간 표기</dt><dd><label><input type="radio" name="timeFormat" value="24h" ${pr.timeFormat === '24h' ? 'checked' : ''}> 24시간제</label> &nbsp; <label><input type="radio" name="timeFormat" value="12h" ${pr.timeFormat === '12h' ? 'checked' : ''}> 12시간제</label></dd>
          <dt>숫자·소수점</dt><dd><select name="numberFormat"><option value="1,234.56" ${pr.numberFormat === '1,234.56' ? 'selected' : ''}>1,234,567.89 (천 단위 콤마)</option><option value="1.234,56" ${pr.numberFormat === '1.234,56' ? 'selected' : ''}>1.234.567,89 (유럽식)</option></select></dd>
          <dt>포맷 미리보기</dt><dd><code>${esc(formatDate(new Date()))}</code> · <code>${esc(formatNumber(1234567.89))}</code></dd>
        </dl>
      </div>
      <div class="ax-mpane" data-mpane="ui" hidden>
        <div class="ax-msec"><span>화면 · 접근성 · 알림 · 이력</span></div>
        <dl>
          <dt>화면 테마</dt><dd><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><span><label><input type="radio" name="uiMode" value="light" ${uiMode === 'light' ? 'checked' : ''}> 라이트</label> &nbsp; <label><input type="radio" name="uiMode" value="dark" ${uiMode === 'dark' ? 'checked' : ''}> 다크</label> &nbsp; <label><input type="radio" name="uiMode" value="hc" ${uiMode === 'hc' ? 'checked' : ''}> 고대비</label></span><div class="ax-theme-toggle" role="button" tabindex="0" title="다크/라이트 모드 전환"><span class="ax-theme-label"></span><div class="ax-toggle-track"><div class="ax-toggle-thumb"></div></div></div></div></dd>
          <dt>모듈 열기 방식</dt><dd><label><input type="radio" name="openMode" value="self" ${pr.openMode !== 'blank' ? 'checked' : ''}> 현재 화면 대체</label> &nbsp; <label><input type="radio" name="openMode" value="blank" ${pr.openMode === 'blank' ? 'checked' : ''}> 새 창으로 열기</label></dd>
          <dt>글꼴 / 테이블</dt><dd><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px"><select name="fontScale"><option value="94" ${pr.fontScale === '94' ? 'selected' : ''}>글꼴 작게 (94%)</option><option value="100" ${pr.fontScale === '100' ? 'selected' : ''}>글꼴 보통 (100%)</option><option value="108" ${pr.fontScale === '108' ? 'selected' : ''}>글꼴 크게 (108%)</option></select><select name="tableRows"><option value="20" ${pr.tableRows === '20' ? 'selected' : ''}>테이블 20행</option><option value="50" ${pr.tableRows === '50' ? 'selected' : ''}>테이블 50행</option><option value="100" ${pr.tableRows === '100' ? 'selected' : ''}>테이블 100행</option></select></div></dd>
          <dt>알림 수신</dt><dd><label><input type="checkbox" name="chBanner" ${pr.channels.banner ? 'checked' : ''}> 포털 배너</label> &nbsp; <label><input type="checkbox" name="chEmail" ${pr.channels.email ? 'checked' : ''}> 이메일</label> &nbsp; <label><input type="checkbox" name="chMobile" ${pr.channels.mobile ? 'checked' : ''}> 모바일</label></dd>
          <dt>알람 필터</dt><dd><select name="importanceFilter"><option value="all" ${pr.importanceFilter === 'all' ? 'selected' : ''}>전체 공지·알람 표시</option><option value="urgent" ${pr.importanceFilter === 'urgent' ? 'selected' : ''}>긴급·업무 알람만 표시</option></select></dd>
          <dt>이력 초기화</dt><dd><button type="button" data-clear style="padding:4px 10px">최근 메뉴 지우기</button> &nbsp; <button type="button" data-clear-read style="padding:4px 10px">알람 읽음 초기화</button></dd>
          <dt>단축키</dt><dd><code>Ctrl+K</code> T-Code/검색 · <code>Alt+S</code> 사이드바 토글 · <code>Esc</code> 닫기</dd>
        </dl>
      </div>`;
    const bg = modal('환경 설정', html, (el) => {
      const defPatch = {
        variant: el.querySelector('[name="variant"]').value,
        companyCode: el.querySelector('[name="companyCode"]').value.trim() || 'AX',
        plantCode: el.querySelector('[name="plantCode"]').value.trim() || 'P01',
        storageLoc: el.querySelector('[name="storageLoc"]').value.trim() || 'WH01',
        lineCode: el.querySelector('[name="lineCode"]').value.trim() || 'L01',
        oooEnabled: !!el.querySelector('[name="oooEnabled"]').checked,
        oooFrom: el.querySelector('[name="oooFrom"]').value.trim(),
        oooTo: el.querySelector('[name="oooTo"]').value.trim(),
        delegateUser: el.querySelector('[name="delegateUser"]').value.trim(),
        notifyOnDelegate: !!el.querySelector('[name="notifyOnDelegate"]').checked,
      };
      if (el.querySelector('[name="costCenter"]')) defPatch.costCenter = el.querySelector('[name="costCenter"]').value.trim() || 'CC-1100';
      if (el.querySelector('[name="purchOrg"]')) defPatch.purchOrg = el.querySelector('[name="purchOrg"]').value.trim() || 'PO-10';
      if (el.querySelector('[name="currency"]')) defPatch.currency = el.querySelector('[name="currency"]').value;
      saveUserDefaults(defPatch);

      const modeSel = el.querySelector('input[name="uiMode"]:checked')?.value || 'light';
      setTheme(modeSel === 'light' ? 'light' : 'dark');
      saveUserPrefs({
        language: el.querySelector('[name="language"]').value,
        timeZone: el.querySelector('[name="timeZone"]').value,
        dateFormat: el.querySelector('[name="dateFormat"]').value,
        timeFormat: el.querySelector('input[name="timeFormat"]:checked')?.value || '24h',
        numberFormat: el.querySelector('[name="numberFormat"]').value,
        fontScale: el.querySelector('[name="fontScale"]').value,
        tableRows: el.querySelector('[name="tableRows"]').value,
        highContrast: modeSel === 'hc',
        channels: {
          banner: !!el.querySelector('[name="chBanner"]').checked,
          email: !!el.querySelector('[name="chEmail"]').checked,
          mobile: !!el.querySelector('[name="chMobile"]').checked,
        },
        importanceFilter: el.querySelector('[name="importanceFilter"]').value,
        openMode: el.querySelector('input[name="openMode"]:checked')?.value === 'blank' ? 'blank' : 'self',
      });
    }, { lg: true, cancel: true, okLabel: '저장' });
    wireModalTabs(bg);
    applyTheme(currentTheme());
    const modalToggle = bg.querySelector('.ax-theme-toggle');
    if (modalToggle) {
      const flipModal = () => {
        const next = currentTheme() === 'light' ? 'dark' : 'light';
        setTheme(next);
        const r = bg.querySelector(`input[name="uiMode"][value="${next}"]`);
        if (r) r.checked = true;
      };
      modalToggle.addEventListener('click', flipModal);
      modalToggle.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); flipModal(); } });
    }
    bg.querySelector('[name="variant"]')?.addEventListener('change', (ev) => {
      const preset = VARIANT_PRESETS[ev.target.value];
      if (!preset) return;
      Object.entries(preset).forEach(([k, v]) => {
        const inp = bg.querySelector(`[name="${k}"]`);
        if (inp) inp.value = v;
      });
    });
    bg.querySelector('[data-clear]')?.addEventListener('click', () => { cookie.del('ax_recent'); renderRecent(); });
    bg.querySelector('[data-clear-read]')?.addEventListener('click', () => { cookie.del('ax_notice_read'); renderNotifications(); });
  }

  // ── 공지 · 알람 센터 (STD-UI-09, AX-MES 기준) ───────────────────
  const DEFAULT_NOTICES = [
    {
      id: 'sys-std-v12',
      kind: 'notice',
      tag: '공지',
      title: 'AX-EP 전사 공통 UI·SSO 표준 규칙(v1.2) 적용',
      desc: '사이드바 접기/펼치기(STD-UI-08) 및 공지/알람 센터(STD-UI-09)가 전 모듈에 적용되었습니다.',
      time: '오늘',
      url: `${EP}/`,
    },
    {
      id: 'sys-if-check',
      kind: 'notice',
      tag: '점검',
      title: '통합 데이터 파이프라인(I/F Hub) 정기 점검 안내',
      desc: '매일 02:00~02:15 CloudEvents Archive 백업이 진행됩니다. 업무 중단 없이 무중단 처리됩니다.',
      time: '오늘',
    },
  ];
  function defaultModuleAlarms(sysName) {
    return [
      {
        id: `alarm-${sysName}-pending`,
        kind: 'alarm',
        tag: '알람',
        title: `[${sysName}] 확인이 필요한 대기 작업`,
        desc: '승인 대기 및 연계 상태를 확인하세요.',
        time: '방금',
      },
      {
        id: `alarm-${sysName}-sync`,
        kind: 'alarm',
        tag: '연계',
        title: `[${sysName}] Keycloak SSO·표준 셸 연결 정상`,
        desc: '공통 인증 세션 및 전사 표준 메뉴가 활성화되었습니다.',
        time: '오늘',
      },
    ];
  }
  function getNotifications() {
    const custom = readJson('ax_notices_custom', []);
    const customList = Array.isArray(custom) ? custom : [];
    const customIds = new Set(customList.map((n) => n.id));
    const defaults = DEFAULT_NOTICES.filter((n) => !customIds.has(n.id));
    const modAlarms = Array.isArray(window.AX_NOTIFICATIONS) ? window.AX_NOTIFICATIONS : defaultModuleAlarms(brand());
    return [...customList, ...defaults, ...modAlarms];
  }
  function readIdSet() {
    const arr = readJson('ax_notice_read', []);
    return new Set(Array.isArray(arr) ? arr : []);
  }
  function saveReadIds(set) {
    cookie.set('ax_notice_read', JSON.stringify([...set].slice(-40)));
  }
  function markNoticeRead(id) {
    if (!id) return;
    const set = readIdSet();
    set.add(id);
    saveReadIds(set);
    renderNotifications();
  }
  function markAllNoticesRead() {
    const set = readIdSet();
    getNotifications().forEach((n) => set.add(n.id));
    saveReadIds(set);
    renderNotifications();
  }
  function pushNotice(item) {
    if (!item || !item.title) return;
    const prev = readJson('ax_notices_custom', []);
    const next = [{
      id: item.id || `custom-${Date.now()}`,
      kind: item.kind === 'alarm' ? 'alarm' : 'notice',
      tag: item.tag || '공지',
      title: String(item.title).slice(0, 80),
      desc: String(item.desc || '').slice(0, 180),
      time: item.time || '방금',
      url: item.url || '',
    }, ...(Array.isArray(prev) ? prev : [])].slice(0, 8);
    cookie.set('ax_notices_custom', JSON.stringify(next));
    renderNotifications();
  }
  function openNewNoticeModal() {
    modal('공지사항 등록',
      `<dl>
        <dt>구분</dt><dd><select name="tag"><option value="공지">공지</option><option value="긴급">긴급</option><option value="점검">점검</option></select></dd>
        <dt>제목</dt><dd><input type="text" name="title" placeholder="전사 공지 제목을 입력하세요"></dd>
        <dt>내용</dt><dd><textarea name="desc" rows="3" placeholder="세부 공지 내용을 입력하세요"></textarea></dd>
        <dt>이동 URL</dt><dd><input type="text" name="url" placeholder="선택 사항 (예: http://localhost:3010/)"></dd>
      </dl>`,
      (bg) => {
        const title = bg.querySelector('[name="title"]')?.value?.trim();
        if (!title) return;
        pushNotice({
          tag: bg.querySelector('[name="tag"]')?.value || '공지',
          title,
          desc: bg.querySelector('[name="desc"]')?.value?.trim() || '',
          url: bg.querySelector('[name="url"]')?.value?.trim() || '',
        });
      });
  }
  let bellFilter = 'all';
  function renderNotifications() {
    const root = document.querySelector('.ax-bell');
    if (!root) return;
    const items = getNotifications();
    const readSet = readIdSet();
    const unreadCount = items.filter((i) => !readSet.has(i.id)).length;
    const badge = root.querySelector('.ax-bell-badge');
    if (badge) {
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      badge.hidden = unreadCount === 0;
    }
    const pr = getUserPrefs();
    const filtered = items.filter((i) => (bellFilter === 'all' || i.kind === bellFilter) && (pr.importanceFilter !== 'urgent' || i.tag === '긴급' || i.tag === '결재' || i.kind === 'alarm'));
    const listEl = root.querySelector('.ax-bell-list');
    if (!listEl) return;
    if (!filtered.length) {
      listEl.innerHTML = '<div class="ax-bell-empty">표시할 공지 또는 알람이 없습니다.</div>';
      return;
    }
    listEl.innerHTML = filtered.map((i) => {
      const unread = !readSet.has(i.id);
      const tagCls = i.tag === '긴급' ? 'ax-tag-urgent' : (i.kind === 'alarm' ? 'ax-tag-alarm' : 'ax-tag-notice');
      return `<button type="button" class="ax-bell-item${unread ? ' ax-unread' : ''}" data-nid="${esc(i.id)}">
        <div class="ax-bell-top"><span class="ax-bell-tag ${tagCls}">${esc(i.tag || (i.kind === 'alarm' ? '알람' : '공지'))}</span><span class="ax-bell-time">${esc(i.time || '')}</span></div>
        <div class="ax-bell-title">${unread ? '<span class="ax-bell-dot"></span>' : ''}<span>${esc(i.title)}</span></div>
        ${i.desc ? `<div class="ax-bell-desc">${esc(i.desc)}</div>` : ''}
      </button>`;
    }).join('');
  }

  // ── 클러스터(AX-EP 가기 · 테마 · 공지/알람 · 사용자) ─────────
  const TOOLS = '[data-ax-tools],.mes-tools,.portal-tools,.pp-header-tools,.rd-header-tools,.ep-tools,.operator,.header-right';
  const LEGACY_USER = '.mes-user,.portal-tools>span:last-child,.pp-header-tools>span:last-child,.rd-header-tools>span:last-child,.avatar';

  function buildCluster(native, withEp) {
    const box = document.createElement('span');
    box.className = 'ax-cluster';
    if (withEp) box.insertAdjacentHTML('beforeend', `<a class="ax-ep-link" href="${EP}/" title="AX-EP 포털로 이동">${HOME_SVG}<span>AX-EP</span></a>`);
    const bell = document.createElement('div');
    bell.className = 'ax-bell';
    bell.innerHTML = `<button class="ax-bell-btn" type="button" title="공지 및 알람" aria-label="공지 및 알람">${BELL_SVG}<span class="ax-bell-badge" hidden></span></button>
      <div class="ax-bell-panel" hidden>
        <div class="ax-bell-head"><strong>공지 · 알람 센터</strong><div class="ax-bell-actions"><button type="button" data-baction="new">+ 공지 등록</button><button type="button" data-baction="readall">모두 읽음</button></div></div>
        <div class="ax-bell-tabs"><button type="button" class="ax-on" data-btab="all">전체</button><button type="button" data-btab="notice">공지사항</button><button type="button" data-btab="alarm">업무 알람</button></div>
        <div class="ax-bell-list"></div>
      </div>`;
    const bellPanel = bell.querySelector('.ax-bell-panel');
    bell.querySelector('.ax-bell-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      renderNotifications();
      bellPanel.hidden = !bellPanel.hidden;
    });
    bellPanel.addEventListener('click', (e) => {
      e.stopPropagation();
      const actBtn = e.target.closest('[data-baction]');
      if (actBtn) {
        if (actBtn.dataset.baction === 'readall') markAllNoticesRead();
        else if (actBtn.dataset.baction === 'new') { bellPanel.hidden = true; openNewNoticeModal(); }
        return;
      }
      const tabBtn = e.target.closest('[data-btab]');
      if (tabBtn) {
        bellFilter = tabBtn.dataset.btab;
        bellPanel.querySelectorAll('[data-btab]').forEach((b) => b.classList.toggle('ax-on', b === tabBtn));
        renderNotifications();
        return;
      }
      const itemBtn = e.target.closest('[data-nid]');
      if (itemBtn) {
        const hit = getNotifications().find((n) => n.id === itemBtn.dataset.nid);
        markNoticeRead(itemBtn.dataset.nid);
        bellPanel.hidden = true;
        if (hit?.eisPage && typeof window.showPage === 'function') window.showPage(hit.eisPage);
        else if (hit?.url) location.assign(hit.url);
        else if (hit) modal(esc(hit.title), `<dl><dt>구분</dt><dd>${esc(hit.tag || '알림')}</dd><dt>시각</dt><dd>${esc(hit.time || '-')}</dd><dt>내용</dt><dd>${esc(hit.desc || '-')}</dd></dl>`);
      }
    });
    document.addEventListener('click', () => { bellPanel.hidden = true; });
    box.appendChild(bell);
    if (!native) {
      const user = document.createElement('div');
      user.className = 'ax-user';
      user.innerHTML = `<button class="ax-user-btn" type="button"><span class="ax-avatar">${USER_SVG}</span><span class="ax-user-name"></span><span aria-hidden="true" style="font-size:9px">▾</span></button>
        <div class="ax-menu" hidden><div class="ax-menu-card"></div><button data-a="profile">${USER_SVG} 내 정보</button><button data-a="settings">${GEAR_SVG} 설정</button><hr><button data-a="logout" class="ax-danger">${OUT_SVG} 로그아웃</button></div>`;
      const menu = user.querySelector('.ax-menu');
      user.querySelector('.ax-user-btn').addEventListener('click', (e) => { e.stopPropagation(); renderUserMenuCard(); menu.hidden = !menu.hidden; });
      menu.addEventListener('click', (e) => {
        const a = e.target.closest('button')?.dataset.a;
        if (!a) return;
        menu.hidden = true;
        if (a === 'profile') showProfile(); else if (a === 'settings') showSettings(); else logout();
      });
      document.addEventListener('click', () => { menu.hidden = true; });
      box.appendChild(user);
      renderUserMenuCard();
    }
    return box;
  }

  function syncPortalUserVisibility() {
    const userBox = document.querySelector('.ax-cluster .ax-user');
    if (userBox) userBox.hidden = false;
  }

  function mountCluster() {
    if (document.querySelector('.ax-cluster')) return;
    const header = document.querySelector('header');
    if (!header) return;
    const nativeBtn = header.querySelector('[data-ax-user-btn]');
    const native = !!nativeBtn || header.hasAttribute('data-ax-user-native');
    const portalHome = location.origin === EP && /^\/(index\.html)?$/.test(location.pathname);
    const cluster = buildCluster(native, !portalHome);
    if (!native) header.querySelectorAll(LEGACY_USER).forEach((el) => el.classList.add('ax-legacy-user'));
    if (isEis()) {
      header.querySelector('.avatar')?.classList.add('ax-legacy-user');
      header.querySelector('#alertCount')?.parentElement?.classList.add('ax-legacy-user');
    }
    if (nativeBtn) {
      const anchor = nativeBtn.closest('.relative') || nativeBtn.parentElement;
      anchor.parentNode.insertBefore(cluster, anchor);
    } else {
      const tools = header.querySelector(TOOLS) || header;
      tools.appendChild(cluster);
    }
    syncPortalUserVisibility();
    renderNotifications();
    applyTheme(currentTheme());
  }

  // ── 사이드바 보이기/숨기기 및 마우스 드래그 폭 조절 (STD-UI-08, AX-ERP 기준) ──
  const SB_COLLAPSED_W = 56;
  const SB_THRESHOLD = 140;
  const SB_MIN_W = 140;
  const SB_MAX_W = 480;
  const SB_DEFAULT_W = 250;

  function getSidebarWidth() {
    const raw = cookie.get('ax_sidebar_w') || (() => { try { return localStorage.getItem('ax_sidebar_width'); } catch { return null; } })();
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= SB_MIN_W && n <= SB_MAX_W) return n;
    return SB_DEFAULT_W;
  }
  function saveSidebarWidth(px) {
    const w = Math.min(SB_MAX_W, Math.max(SB_MIN_W, Math.round(px)));
    cookie.set('ax_sidebar_w', String(w));
    try { localStorage.setItem('ax_sidebar_width', String(w)); } catch {}
    document.documentElement.style.setProperty('--ax-sb-w', `${w}px`);
    return w;
  }
  function emitSidebarEvent(collapsed, width) {
    window.dispatchEvent(new CustomEvent('ax-sidebar-change', { detail: { collapsed, width } }));
  }
  function isSidebarCollapsed() {
    const ck = cookie.get('ax_sidebar');
    if (ck === '1' || ck === '0') return ck === '1';
    try { return localStorage.getItem('erp_sidebar_collapsed') === '1'; } catch { return false; }
  }
  function persistCollapsedFlag(collapsed) {
    cookie.set('ax_sidebar', collapsed ? '1' : '0');
    try { localStorage.setItem('erp_sidebar_collapsed', collapsed ? '1' : '0'); } catch {}
  }
  function setSidebarCollapsed(collapsed) {
    persistCollapsedFlag(collapsed);
    const w = getSidebarWidth();
    document.documentElement.style.setProperty('--ax-sb-w', `${w}px`);
    syncSidebars();
    emitSidebarEvent(collapsed, w);
  }
  function toggleSidebar() { setSidebarCollapsed(!isSidebarCollapsed()); }
  function syncSidebars() {
    const collapsed = isSidebarCollapsed();
    const w = getSidebarWidth();
    document.documentElement.style.setProperty('--ax-sb-w', `${w}px`);
    document.documentElement.classList.toggle('ax-sb-collapsed', collapsed);
    document.querySelectorAll('aside.ax-sb,nav.sidebar.ax-sb').forEach((sb) => {
      sb.classList.toggle('ax-sb-is-collapsed', collapsed);
      sb.parentElement?.classList.toggle('ax-sb-is-collapsed', collapsed);
      const btn = sb.querySelector('.ax-sb-toggle');
      if (btn) {
        btn.innerHTML = collapsed ? PANEL_OPEN_SVG : PANEL_CLOSE_SVG;
        const label = collapsed ? '사이드바 펼치기' : '사이드바 접기';
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      }
      const resizer = sb.querySelector('.ax-sb-resizer');
      if (resizer) {
        resizer.title = collapsed ? `드래그하여 사이드바 열기 (임계치 ${SB_THRESHOLD}px)` : `드래그하여 사이드바 폭 조절 (${SB_MIN_W}~${SB_MAX_W}px, ${SB_THRESHOLD}px 미만 시 자동 닫힘)`;
      }
    });
  }
  function attachResizer(aside) {
    if (aside.querySelector('.ax-sb-resizer')) return;
    const handle = document.createElement('div');
    handle.className = 'ax-sb-resizer';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', '사이드바 너비 조절');
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      document.documentElement.classList.add('ax-sb-dragging');
      handle.classList.add('ax-active');
      const asideLeft = aside.getBoundingClientRect().left;
      const onMove = (ev) => {
        const rawWidth = Math.round(ev.clientX - asideLeft);
        const wasCollapsed = isSidebarCollapsed();
        if (rawWidth < SB_THRESHOLD) {
          if (!wasCollapsed) {
            persistCollapsedFlag(true);
            syncSidebars();
            emitSidebarEvent(true, getSidebarWidth());
          }
        } else {
          const nextW = saveSidebarWidth(rawWidth);
          if (wasCollapsed) persistCollapsedFlag(false);
          syncSidebars();
          emitSidebarEvent(false, nextW);
        }
      };
      const onUp = () => {
        document.documentElement.classList.remove('ax-sb-dragging');
        handle.classList.remove('ax-active');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        syncSidebars();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    aside.appendChild(handle);
  }
  function mountSidebar() {
    document.documentElement.style.setProperty('--ax-sb-w', `${getSidebarWidth()}px`);
    document.querySelectorAll('aside,nav.sidebar').forEach((sb) => {
      const nativeBtn = sb.querySelector('[data-ax-sidebar-btn]');
      sb.classList.add('ax-sb');
      if (nativeBtn) {
        sb.classList.add('ax-sb-native');
      } else {
        const head = sb.querySelector('.mes-sidebar-head,.pp-sidebar-heading,.sidebar-title,.sidebar-head') || sb.firstElementChild;
        if (head) {
          head.classList.add('ax-sb-head');
          if (!head.querySelector('.ax-sb-toggle')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ax-sb-toggle';
            btn.addEventListener('click', toggleSidebar);
            head.appendChild(btn);
          }
        }
      }
      const parent = sb.parentElement;
      if (parent && parent !== document.body && parent !== document.documentElement) {
        parent.classList.add('ax-sb-layout');
        if (getComputedStyle(parent).display === 'grid') parent.classList.add('ax-sb-grid');
      }
      attachResizer(sb);
    });
    syncSidebars();
  }

  // ── 네비게이션(탭 폰트 · 홈 아이콘) ───────────────────────
  function findNav() {
    return [...document.querySelectorAll('nav')].find((n) => {
      if (n.closest('aside') || n.matches('nav.sidebar')) return false;
      const r = n.getBoundingClientRect();
      return r.width > innerWidth * 0.6 && r.top < 220 && r.height > 0;
    });
  }
  function standardizeNav(nav) {
    nav.classList.add('ax-std-nav');
    nav.querySelectorAll('a,button,span').forEach((el) => {
      if (el.querySelector('.ax-ico')) return;
      const text = el.textContent.trim();
      const title = el.getAttribute('title') || '';
      if (text === '⌂') {
        el.innerHTML = HOME_SVG;
        el.setAttribute('title', '홈');
        if (el.tagName === 'SPAN') { el.style.cursor = 'pointer'; el.addEventListener('click', () => { location.href = '/'; }); }
      } else if (/홈$/.test(title) && el.tagName === 'BUTTON') {
        el.querySelectorAll('span').forEach((s) => { if (s.textContent.trim() === '홈') s.remove(); });
      }
    });
  }

  // ── 최근 접속 메뉴 5개 ────────────────────────────────
  function brand() {
    const el = document.querySelector('header .ep-brand strong,header strong,header .logo-text,header [class*=brand]');
    return (el?.textContent || document.title).trim().split(/\s+/)[0].slice(0, 16);
  }
  function currentMenuLabel() {
    const explicit = document.querySelector('[data-ax-current-menu]')?.getAttribute('data-ax-current-menu')?.trim();
    if (explicit) return explicit.slice(0, 24);
    const sel = '.ax-std-nav .active,.ax-std-nav [aria-current="page"],.nav-item.active,.tab-btn.active';
    const hit = document.querySelector(sel);
    if (hit) {
      const raw = hit.textContent.replace(/^\s*\d+\.\s*/, '').replace(/\s+/g, ' ').trim();
      if (raw) return raw.slice(0, 24);
      if (hit.querySelector('.ax-ico,svg')) return '홈';
    }
    return document.title.replace(/\s*\|\s*.*$/, '').trim().slice(0, 24);
  }
  function recordRecent() {
    const sys = brand();
    const label = currentMenuLabel();
    if (!sys || !label) return;
    const list = readJson('ax_recent', []).filter((x) => !(x.s === sys && x.l === label));
    list.unshift({ s: sys, l: label, u: location.href });
    cookie.set('ax_recent', JSON.stringify(list.slice(0, RECENT_MAX)));
  }
  function renderRecent() {
    let bar = document.querySelector('.ax-recent-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'ax-recent-bar';
      const nav = document.querySelector('.ax-std-nav');
      if (nav) nav.parentNode.insertBefore(bar, nav.nextSibling);
      else document.querySelector('main')?.prepend(bar);
      if (!bar.parentNode) return;
    }
    const list = readJson('ax_recent', []);
    const html = `<b>최근 접속 메뉴</b>${list.length ? '' : '<span>기록 없음</span>'}` + list.map((x) =>
      `<a href="${esc(x.u)}"${x.u === location.href ? ' class="ax-cur"' : ''}><small>${esc(x.s)}</small>${esc(x.l)}</a>`).join('');
    // 동일 내용이면 DOM 을 건드리지 않아 MutationObserver 재진입 루프를 막는다.
    if (bar.dataset.sig !== html) { bar.dataset.sig = html; bar.innerHTML = html; }
  }

  let timer = 0;
  function enhance() {
    if (location.pathname.startsWith('/login')) return;
    if (document.querySelector('aside:not(.ax-sb),nav.sidebar:not(.ax-sb)')) mountSidebar();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (location.pathname.startsWith('/login')) return;
      const nav = findNav();
      if (nav) standardizeNav(nav);
      mountCluster();
      mountSidebar();
      applyOpenMode();
      syncPortalUserVisibility();
      renderNotifications();
      const name = document.querySelector('.ax-user-name');
      if (name && name.textContent !== userLabel()) name.textContent = userLabel();
      recordRecent();
      renderRecent();
    }, 300);
  }

  function wrapHistory() {
    ['pushState', 'replaceState'].forEach((fn) => {
      const orig = history[fn];
      if (typeof orig !== 'function') return;
      history[fn] = function (...args) {
        const ret = orig.apply(this, args);
        enhance();
        return ret;
      };
    });
  }

  window.AXCommon = {
    logout,
    setTheme,
    getTheme: currentTheme,
    showProfile,
    showSettings,
    getDefaults: getUserDefaults,
    saveDefaults: saveUserDefaults,
    getPreferences: getUserPrefs,
    savePreferences: saveUserPrefs,
    setOpenMode: (m) => saveUserPrefs({ openMode: m === 'blank' ? 'blank' : 'self' }),
    formatDate,
    formatNumber,
    toggleSidebar,
    setSidebarCollapsed,
    getSidebarWidth,
    setSidebarWidth: saveSidebarWidth,
    refreshNotifications: renderNotifications,
    pushNotice,
    markAllNoticesRead,
    EP,
  };

  // 스크립트 로드 직후 <html> 에 기억된 사이드바 폭/접힘 상태를 즉시 반영해 첫 프레임 래그를 없앤다.
  document.documentElement.style.setProperty('--ax-sb-w', `${getSidebarWidth()}px`);
  document.documentElement.classList.toggle('ax-sb-collapsed', isSidebarCollapsed());
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); toggleSidebar(); }
    if (e.key === 'Escape') {
      document.querySelectorAll('.ax-modal-bg').forEach((m) => m.remove());
      document.querySelectorAll('.ax-menu,.ax-bell-panel').forEach((p) => { p.hidden = true; });
    }
  });

  const boot = () => {
    const saved = cookie.get('ax_theme');
    if (saved === 'light' || saved === 'dark') applyTheme(saved);
    applyPrefs();
    renderUserMenuCard();
    syncSidebars();
    wrapHistory();
    setTimeout(enhance, 800); // 프레임워크 hydration 이후에 DOM 을 보강한다
    new MutationObserver(enhance).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('popstate', enhance);
    if (isEis()) new MutationObserver(() => cookie.set('ax_theme', currentTheme())).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    setInterval(() => {
      syncPortalUserVisibility();
      const n = document.querySelector('.ax-user-name');
      if (n && n.textContent !== userLabel()) n.textContent = userLabel();
    }, 1500);
  };
  if (document.readyState === 'complete') boot(); else window.addEventListener('load', boot);

  // ── 서비스 상태 폴링 (Phase 1 관제) ──
  const HEALTH_POLL_MS = 30_000;
  const HEALTH_TIMEOUT_MS = 5_000;
  let serviceMap = null;
  const healthState = {}; // code → 'up' | 'reach' | 'down' | 'unknown'

  async function loadServiceMap() {
    try {
      const r = await fetch(EP + '/service-map.json?v=' + Date.now());
      if (r.ok) serviceMap = (await r.json()).services;
    } catch { /* service-map.json 없으면 폴링 비활성 */ }
  }

  async function checkHealth(svc) {
    const url = `http://localhost:${svc.port}${svc.healthPath}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      return r.ok ? 'up' : 'down';
    } catch {
      clearTimeout(timer);
    }
    // CORS 차단 또는 타임아웃 → no-cors로 도달 여부만 확인
    const ctrl2 = new AbortController();
    const timer2 = setTimeout(() => ctrl2.abort(), HEALTH_TIMEOUT_MS);
    try {
      await fetch(url, { mode: 'no-cors', signal: ctrl2.signal });
      clearTimeout(timer2);
      return 'reach'; // 서버 응답은 했으나 상태 확인 불가
    } catch {
      clearTimeout(timer2);
      return 'down';
    }
  }

  function applyHealthDots() {
    if (!serviceMap) return;
    // 시스템 카드 (.system-card[data-sys], .mother-card[data-sys])
    document.querySelectorAll('[data-sys]').forEach(card => {
      const code = card.dataset.sys;
      const state = healthState[code] || 'unknown';
      let dot = card.querySelector('.health-dot');
      if (!dot) { dot = document.createElement('span'); dot.className = 'health-dot'; card.prepend(dot); }
      dot.className = 'health-dot ' + state;
      dot.title = { up: '정상', reach: '도달 가능 (상태 미확인)', down: '응답 없음', unknown: '확인 중…' }[state];
    });
    // 서비스 링크 (.service-links a)
    document.querySelectorAll('.service-links a[href*="localhost"]').forEach(a => {
      const m = a.href.match(/:(\d+)/);
      if (!m) return;
      const port = parseInt(m[1]);
      const svc = serviceMap.find(s => s.port === port);
      if (!svc) return;
      const state = healthState[svc.code] || 'unknown';
      let dot = a.querySelector('.health-dot');
      if (!dot) { dot = document.createElement('span'); dot.className = 'health-dot'; a.prepend(dot); }
      dot.className = 'health-dot ' + state;
    });
    // KPI 카드: 플랫폼 API 카운트
    const kpiEl = document.querySelector('[data-health-count]');
    if (kpiEl) {
      const up = Object.values(healthState).filter(s => s === 'up').length;
      const reach = Object.values(healthState).filter(s => s === 'reach').length;
      const total = serviceMap.length;
      kpiEl.textContent = up + reach;
      const sub = kpiEl.closest('article')?.querySelector('small');
      if (sub) sub.textContent = `${up} 정상 / ${reach} 도달 / ${total - up - reach} 중단`;
    }
  }

  async function pollAll() {
    if (!serviceMap) return;
    await Promise.all(serviceMap.map(async svc => {
      healthState[svc.code] = await checkHealth(svc);
    }));
    applyHealthDots();
  }

  async function startHealthPoller() {
    await loadServiceMap();
    if (!serviceMap) return;
    pollAll();
    setInterval(pollAll, HEALTH_POLL_MS);
  }

  if (document.readyState === 'complete') startHealthPoller(); else window.addEventListener('load', startHealthPoller);
})();
