/**
 * Stylesheet injection for the SuperMemory main panel.
 * Rides DSH host theme CSS variables (`--dsw-alias-*`) to follow light/dark mode
 * with clear typographic hierarchy, semantic status tones, and generous breathing room.
 * @module supermemory/client/panel/styles
 */

export const PANEL_CSS = `
.sm-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-bg-base,#151517);font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased}
.sm-panel *{box-sizing:border-box}
.sm-shell{display:flex;height:100%;min-height:0;width:100%}

/* ---- section headings ---- */
.sm-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:16px 0 8px}
.sm-section-head:first-child{margin-top:2px}
.sm-section-title{font-size:12px;font-weight:650;letter-spacing:.03em;color:var(--dsw-alias-label-secondary,#a1a1aa);margin:14px 0 8px;display:flex;align-items:center;gap:6px}
.sm-section-head .sm-section-title{margin:0}
.sm-section-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- left rail: hub sessions ---- */
.sm-side{display:flex;flex-direction:column;gap:8px;width:244px;flex:none;min-height:0;padding:12px 10px;border-right:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-layer-1,#1c1c1e)}
.sm-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 6px 4px;font-size:11.5px;font-weight:650;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-side-count{font-weight:500;font-size:11px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-side-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:3px;padding-right:2px}
.sm-hub-row{display:flex;align-items:center;gap:2px;position:relative}
.sm-hub{display:flex;align-items:center;gap:7px;width:100%;padding:8px 9px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.sm-hub-row .sm-hub{flex:1;min-width:0;width:auto}
.sm-hub-more{flex:none;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.65;padding:4px 6px;font-size:13px;line-height:14px;cursor:pointer;font-family:inherit;transition:opacity .12s ease,background .12s ease,color .12s ease}
.sm-hub-row:hover .sm-hub-more,.sm-hub-more:focus-visible{opacity:1}
.sm-hub-more:hover{color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.sm-hub:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.sm-hub[data-current="true"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 13%,transparent);font-weight:600}
.sm-hub-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-hub-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa);flex:none;max-width:74px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-hub-set{color:var(--dsw-alias-link,#7aaaff);font-weight:500}
.sm-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#22c55e);flex:none;box-shadow:0 0 0 2.5px color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 22%,transparent)}
.sm-side-empty{padding:14px 10px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#a1a1aa);border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:10px}
.sm-side-foot{margin-top:auto;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-newhub{width:100%;justify-content:center}

/* ---- right main column ---- */
.sm-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.sm-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517)}
.sm-brand{font-size:14.5px;font-weight:700;letter-spacing:.01em;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-head-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.sm-pills{display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap}
.sm-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;line-height:16px;white-space:nowrap;font-family:inherit;cursor:pointer;transition:border-color .12s ease,color .12s ease,background .12s ease}
.sm-pill:hover{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-pill strong{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}

.sm-tabs{display:flex;align-items:stretch;gap:4px;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517);overflow-x:auto}
.sm-tab{display:inline-flex;align-items:center;gap:6px;padding:10px 12px;border:none;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);cursor:pointer;font-size:12.5px;font-weight:500;font-family:inherit;white-space:nowrap;margin-bottom:-1px;transition:color .12s ease,border-color .12s ease,background .12s ease}
.sm-tab:hover{color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.04))}
.sm-tab[data-active="true"]{color:var(--dsw-alias-label-primary,#f9fafb);border-bottom-color:var(--dsw-alias-link,#7aaaff);font-weight:650}
.sm-tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border-radius:999px;font-size:10.5px;font-weight:650;line-height:1;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-tab-count[data-tone="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 20%,transparent);color:var(--dsw-alias-state-warn-primary,#e8a33d)}

.sm-body{flex:1;min-height:0;overflow:auto;padding:16px 20px 28px}
.sm-body-inner{max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:12px}

/* ---- surfaces & cards ---- */
.sm-card{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:12px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,#1f1f21);transition:border-color .15s ease,box-shadow .15s ease}
.sm-card:hover,.sm-item:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.2))}
.sm-card h3{margin:0;font-size:13.5px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb);line-height:1.35}
.sm-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.sm-item{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);transition:border-color .15s ease,box-shadow .15s ease,background .15s ease;display:flex;flex-direction:column;gap:6px}
.sm-item[data-clickable="true"]{cursor:pointer}
/* Keyboard reachability for clickable rows (role=button + tabindex): the focus
   ring must be visible, otherwise Enter/Space support is undiscoverable. */
.sm-item[data-clickable="true"]:focus-visible{outline:2px solid var(--dsw-alias-link,#7aaaff);outline-offset:2px}
.sm-item[data-clickable="true"]:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 65%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}
.sm-item[data-proposal="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 5%,var(--dsw-alias-bg-layer-1,#1f1f21))}
.sm-item[data-retired="true"]{opacity:.78}
.sm-card[data-clickable="true"]{cursor:pointer}
.sm-card[data-clickable="true"]:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 65%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}

.sm-item .sm-title{font-weight:650;font-size:13.5px;color:var(--dsw-alias-label-primary,#f9fafb);line-height:1.4}
.sm-item .sm-sub,.sm-sub{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;line-height:1.5;word-break:break-word}
.sm-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.sm-row-between{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sm-muted{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:12px;line-height:1.55}
.sm-list{display:flex;flex-direction:column;gap:10px}
.sm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.sm-id-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.85}

/* ---- segmented layout switcher & memory list/compact views ---- */
.sm-seg{display:inline-flex;align-items:center;padding:2px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-base,#151517);gap:2px;flex:none}
.sm-seg-btn{border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:4px 9px;font-size:11.5px;font-weight:500;font-family:inherit;cursor:pointer;line-height:1.3;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sm-seg-btn:hover{color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-seg-btn[data-active="true"]{background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}
.sm-mem-list{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-mem-row{display:flex;align-items:center;gap:10px;padding:9px 13px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));cursor:pointer;transition:background .12s ease}
.sm-mem-row:last-child{border-bottom:none}
.sm-mem-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05))}
.sm-mem-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.sm-mem-row-top{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap}
.sm-mem-row-title{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sm-mem-row-preview{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-mem-row-right{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sm-mem-compact-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px}
.sm-mem-card{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);display:flex;flex-direction:column;gap:7px;transition:border-color .15s ease,box-shadow .15s ease}
.sm-mem-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}
.sm-mem-card-foot{margin-top:auto;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));display:flex;flex-direction:column;gap:6px}

/* ---- branch detail & failure diagnosis ---- */
.sm-failure-card{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);border-radius:12px;padding:14px 16px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 7%,var(--dsw-alias-bg-layer-1,#1f1f21));display:flex;flex-direction:column;gap:10px}
.sm-failure-card h3{margin:0;font-size:13.5px;font-weight:700;color:var(--dsw-alias-state-error-primary,#f25a5a)}
.sm-failure-reason{padding:9px 12px;border-radius:8px;background:var(--dsw-alias-bg-base,#151517);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 28%,transparent);font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary,#f9fafb);white-space:pre-wrap;word-break:break-word}
.sm-bullet-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-subcard{padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));display:flex;flex-direction:column;gap:6px}
.sm-dispatch-row{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));background:var(--dsw-alias-bg-base,#151517)}
.sm-dispatch-row[data-status="failed"],.sm-dispatch-row[data-status="interrupted"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 36%,transparent)}
/* Error text colour for inline rows (the renderer no longer sets an inline var). */
.sm-error-text{color:var(--dsw-alias-state-error-primary,#f25a5a)}
/* Two-step ignore confirmation: a modal-free inline card inside the failure actions. */
.sm-ignore-confirm{display:flex;flex-direction:column;gap:6px;padding:9px 12px;border-radius:9px;border:1px dashed color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 7%,transparent)}
.sm-meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-meta-cell{display:flex;flex-direction:column;gap:2px;min-width:0}
.sm-meta-k{font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-meta-v{font-size:12.5px;font-weight:550;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ---- toolbars & filter bars ---- */
.sm-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sm-toolbar .sm-input{flex:1;min-width:180px}
.sm-filter-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sm-stats-line{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- capability metric strip ---- */
.sm-metrics{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#26262a);font-size:11.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-metric{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.sm-metric strong{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:600}
.sm-metric-sep{opacity:.35}

/* ---- buttons: three levels (primary / secondary / danger), two sizes ---- */
.sm-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);cursor:pointer;font-size:12px;font-weight:500;font-family:inherit;line-height:1.35;white-space:nowrap;transition:background .12s ease,border-color .12s ease,opacity .12s ease}
.sm-btn:hover:not(:disabled){border-color:var(--dsw-alias-link,#7aaaff);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.sm-btn[data-size="sm"]{padding:4px 9px;font-size:11.5px;border-radius:7px}
.sm-btn[data-variant="primary"]{background:var(--dsw-alias-button-primary-fill,#f9fafb);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#0f1115);font-weight:650}
.sm-btn[data-variant="primary"]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#ebeef2);border-color:transparent}
.sm-btn[data-variant="danger"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 55%,transparent);color:var(--dsw-alias-state-error-primary,#f25a5a);background:transparent}
.sm-btn[data-variant="danger"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 12%,transparent);border-color:var(--dsw-alias-state-error-primary,#f25a5a)}
.sm-btn:disabled{opacity:.45;cursor:not-allowed}

/* ---- fields ---- */
.sm-input,.sm-select,.sm-textarea{width:100%;padding:7px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-specific-input-major,#26262a);color:var(--dsw-alias-label-primary,#f9fafb);font-size:12.5px;font-family:inherit;line-height:1.45;transition:border-color .12s ease,box-shadow .12s ease}
.sm-input:focus,.sm-select:focus,.sm-textarea:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 18%,transparent)}
.sm-textarea{min-height:68px;resize:vertical;line-height:1.55}
.sm-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.sm-field .sm-field-label,.sm-form-label{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-form{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sm-form .sm-input{flex:1;min-width:160px}
.sm-form-col{display:flex;flex-direction:column;gap:8px}
.sm-form-row{display:flex;gap:8px;flex-wrap:wrap}
.sm-form-row .sm-input{flex:1;min-width:140px}
.sm-back{align-self:flex-start}

/* ---- settings model grid ---- */
.sm-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:10px 0 4px}
.sm-settings-row{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517)}
.sm-settings-row-title{font-size:12px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-settings-pair{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:8px;align-items:end}

/* ---- feedback banners & badges ---- */
.sm-actions{display:flex;gap:7px;margin-top:4px;flex-wrap:wrap;align-items:center}
.sm-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:9px;font-size:12.5px;line-height:1.45;border:1px solid transparent}
.sm-banner-text{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap}
.sm-banner-close{flex:none;border:none;background:transparent;color:inherit;opacity:.7;cursor:pointer;font-size:15px;line-height:1;padding:2px 5px;border-radius:6px}
.sm-banner-close:hover{opacity:1;background:rgba(127,127,127,.15)}
.sm-error{color:var(--dsw-alias-state-error-primary,#f25a5a);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 35%,transparent)}
.sm-ok{color:var(--dsw-alias-state-success-primary,#22c55e);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent)}

.sm-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:550;line-height:16px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#26262a);color:var(--dsw-alias-label-secondary,#a1a1aa);white-space:nowrap}
.sm-badge[data-tone="accent"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 14%,transparent);color:var(--dsw-alias-link,#7aaaff)}
.sm-badge[data-tone="success"],.sm-badge[data-state="working"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 13%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-badge[data-tone="warn"]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 14%,transparent);color:var(--dsw-alias-state-warn-primary,#e8a33d)}
.sm-badge[data-tone="danger"],.sm-badge[data-state="failed"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 13%,transparent);color:var(--dsw-alias-state-error-primary,#f25a5a)}

.sm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:34px 16px;text-align:center;color:var(--dsw-alias-label-secondary,#a1a1aa);border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:12px}
.sm-empty-art{opacity:.55;margin-bottom:2px}
.sm-empty-label{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-empty-hint{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);max-width:420px;line-height:1.55}

/* ---- composer (hub tab) ---- */
.sm-composer-opts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-opt{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:8px;background:var(--dsw-alias-bg-base,#151517);font-size:12px}
.sm-opt-label{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;white-space:nowrap}
.sm-opt-select{border:none;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;padding:1px 2px;max-width:200px;font-family:inherit;cursor:pointer}
.sm-opt-select:focus{outline:none}
.sm-opt-select option,.sm-select option,.sm-ws-select option{background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-composer-sets{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px}
.sm-chip{padding:4px 11px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:12px;cursor:pointer;font-family:inherit;transition:border-color .12s ease,color .12s ease,background .12s ease}
.sm-chip:hover{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-chip[data-active="true"]{border-color:var(--dsw-alias-link,#7aaaff);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 15%,transparent);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:600}
.sm-chip[data-dashed="true"]{border-style:dashed}
.sm-set-created{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px;font-size:12px}
.sm-receipt{border:1px solid color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);border-radius:12px;padding:12px 14px;font-size:12.5px;background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 9%,transparent);display:flex;flex-direction:column;gap:6px}

/* ---- tags & body text ---- */
.sm-tags{display:flex;gap:5px;flex-wrap:wrap}
.sm-tag{padding:1px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-base,#151517);color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11px;line-height:17px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-tag[data-hit="true"]{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-link,#7aaaff);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 12%,transparent)}
.sm-body-text{font-size:12.5px;line-height:1.62;color:var(--dsw-alias-label-primary,#f9fafb);opacity:.92;white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.sm-body-text[data-open="true"]{-webkit-line-clamp:unset;overflow:visible;display:block}

/* ---- dispatch & capability detail ---- */
.sm-dispatch .sm-actions{margin-top:12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-dispatch-row{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:9px;background:var(--dsw-alias-bg-base,#151517);overflow:hidden}
.sm-dispatch-toggle{display:flex;align-items:center;gap:7px;width:100%;padding:8px 10px;border:none;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:background .12s ease}
.sm-dispatch-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05))}
.sm-dispatch-chev{flex:none;width:12px;font-size:10px;text-align:center;color:var(--dsw-alias-label-secondary,#a1a1aa);transition:transform .14s ease}
.sm-dispatch-chev[data-open="true"]{transform:rotate(90deg)}
.sm-dispatch-title{flex:1;min-width:0;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-dispatch-time{flex:none;white-space:nowrap}
.sm-dispatch-body{display:flex;flex-direction:column;gap:7px;padding:8px 11px 10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#1f1f21) 55%,transparent)}
.sm-caret{flex:none;width:14px;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);text-align:center}
.sm-detail{display:flex;flex-direction:column;gap:6px;margin:4px 0;padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-kv{display:flex;align-items:flex-start;gap:10px;font-size:12px;line-height:1.55}
.sm-kv-k{flex:none;width:78px;color:var(--dsw-alias-label-secondary,#a1a1aa);font-weight:550}
.sm-kv-v{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-code{display:inline-block;padding:1px 6px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#26262a);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-notes{margin:0;padding-left:16px}
.sm-warn{margin-left:6px;font-size:11px;color:var(--dsw-alias-state-error-primary,#f25a5a);font-weight:550}

/* ---- dynamic hub-policy catalog ---- */
.sm-chevbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;background:var(--dsw-alias-bg-layer-2,#26262a);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:6px;padding:0;margin:0;color:var(--dsw-alias-label-secondary,#a1a1aa);font:inherit;font-size:11px;cursor:pointer;line-height:1;transition:color .12s ease,border-color .12s ease}
.sm-chevbtn:hover{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-link,#7aaaff)}
.sm-policy-row{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));background:var(--dsw-alias-bg-base,#151517);cursor:pointer;transition:border-color .12s ease,background .12s ease}
.sm-policy-row:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.2))}
.sm-policy-row[data-locked="true"]{opacity:.72;cursor:not-allowed}
.sm-policy-row > input[type="checkbox"]{flex:none;width:15px;height:15px;margin:2px 0 0;accent-color:var(--dsw-alias-link,#7aaaff);cursor:inherit}
.sm-policy-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.sm-policy-name{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-desc{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#a1a1aa);word-break:break-word}
.sm-warnbox{margin-top:8px;padding:9px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 9%,transparent);border-radius:9px;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-warn-primary,#e8a33d);word-break:break-word}

/* ---- workspace selector, breadcrumb, chat, modal ---- */
.sm-ws{display:inline-flex;align-items:center;gap:6px;font-size:12px;min-width:0}
.sm-ws-select{max-width:280px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;padding:4px 9px;font-family:inherit;cursor:pointer}
.sm-ws-select:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff)}
.sm-crumb{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-chat{display:flex;flex-direction:column;gap:10px}
.sm-chat-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-msg{display:flex;flex-direction:column;gap:4px;padding:10px 13px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-msg[data-role="user"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 8%,transparent)}
.sm-msg[data-role="tool"]{background:var(--dsw-alias-bg-base,#151517)}
.sm-msg-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sm-msg-role{font-size:11px;font-weight:650;color:var(--dsw-alias-label-secondary,#a1a1aa);letter-spacing:.03em}
.sm-msg[data-role="user"] .sm-msg-role{color:var(--dsw-alias-link,#7aaaff)}
.sm-msg-time{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-msg-text{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-msg[data-role="tool"] .sm-msg-text{font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-chat-bar{display:flex;align-items:flex-end;gap:8px;margin-top:4px}
.sm-chat-bar textarea{flex:1;min-height:66px;padding:9px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-specific-input-major,#26262a);color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:13px;resize:vertical;line-height:1.55}
.sm-chat-bar textarea:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff)}

.sm-modal-backdrop{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.56);backdrop-filter:blur(2px)}
.sm-modal{width:min(580px,100%);max-height:84vh;overflow:auto;padding:18px 20px;border:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.2));border-radius:14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);box-shadow:0 20px 56px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:10px}
.sm-modal h3{margin:0;font-size:15px;font-weight:700;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-modal-hint{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);line-height:1.55;margin:0}
.sm-modal .sm-actions{justify-content:flex-end;margin-top:6px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}

/* ---- narrow windows: rail folds into horizontal strip, grids stack ---- */
@media (max-width:760px){
  .sm-shell{flex-direction:column}
  .sm-side{width:auto;flex:none;flex-direction:row;align-items:center;gap:8px;padding:8px 10px;border-right:none;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));overflow:hidden}
  .sm-side-head{padding:0;white-space:nowrap}
  .sm-side-count{display:none}
  .sm-side-list{flex-direction:row;overflow-x:auto;overflow-y:hidden;gap:6px;min-width:0}
  .sm-hub{width:auto;max-width:190px;flex:none}
  .sm-side-foot{margin:0;padding:0;border:none;flex:none}
  .sm-newhub{width:auto;white-space:nowrap}
  .sm-body{padding:12px 14px 20px}
  .sm-settings-grid,.sm-settings-pair{grid-template-columns:1fr}
}
`

let cssInstalled = false
export function installCss(): void {
  if (cssInstalled || typeof document === 'undefined') return
  cssInstalled = true
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'dsh-supermemory')
  style.textContent = PANEL_CSS
  document.head.append(style)
}
