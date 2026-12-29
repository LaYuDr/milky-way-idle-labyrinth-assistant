// 迷宫助手全仓唯一统一设计系统样式表（纯 ESM，零重复层叠冲突、零死类）

import { DOM_CLASSES, DOM_IDS } from "../core/config.js";

export const THEME_STYLE_ID = DOM_IDS.THEME_STYLE;
export const PHONE_MEDIA =
  "(pointer:coarse) and (max-width:700px), (pointer:coarse) and (max-width:980px) and (max-height:540px)";

const OVERVIEW_ROOT =
  '[data-mwi-lab-overview]:has(> [class*="TabPanel_tabPanel"]:not([class*="TabPanel_hidden"]) > [class*="LabyrinthPanel_labyrinthTab"])';
const OVERVIEW_BATTLE = ':is([class*="BattlePanel_battleArea"],[class*="SkillingInstancePanel_battleArea"])';
const OVERVIEW_ROOM_TAB = `> [class*="TabPanel_hidden"]:has(> [class*="LabyrinthPanel_roomTab"] ${OVERVIEW_BATTLE})`;
const OVERVIEW_AUTO_TAB = '> [class*="TabPanel_hidden"]:has(> div[class*="LabyrinthPanel_automationTab"])';
const OVERVIEW_ROOM = `${OVERVIEW_ROOT} ${OVERVIEW_ROOM_TAB}`;
const OVERVIEW_SETTINGS = `${OVERVIEW_ROOT} ${OVERVIEW_AUTO_TAB}`;
const OVERVIEW_WIDE = `${OVERVIEW_ROOT}[data-mwi-lab-overview="wide"]`;
const OVERVIEW_WIDE_ROOM = `${OVERVIEW_WIDE} ${OVERVIEW_ROOM_TAB}`;
const OVERVIEW_COMPACT = `${OVERVIEW_ROOT}[data-mwi-lab-overview="compact"]`;

export const OVERVIEW_HITS_CSS = `:where(${OVERVIEW_WIDE_ROOM}, ${OVERVIEW_WIDE_ROOM} :has(${OVERVIEW_BATTLE})) > :where(:not(${OVERVIEW_BATTLE}, :has(${OVERVIEW_BATTLE}))){pointer-events:auto;}`;

const PLANNER_ID = DOM_IDS.PLANNER_PANEL;
const CALC_DOCK_ID = DOM_IDS.CALC_DOCK;
const CONTROL_ID = DOM_IDS.CONTROL;
const PREVIEW_ID = DOM_IDS.PREVIEW_TOOLTIP;
const ROOM_LOG_ID = DOM_IDS.ROOM_LOG_FLOAT;
const ROOM_DIST_ID = DOM_IDS.ROOM_DISTRIBUTION_FLOAT;
const AUTO_CTRL_ID = DOM_IDS.AUTO_ESTIMATE_CONTROL;
const TOKEN_BAR_ID = DOM_IDS.TOKEN_BAR;
const LEGACY_TOKEN_BAR_ID = "mwi-labyrinth-calc-tokens";
const TOOLTIP_ID = "mwi-labyrinth-tooltip";
const LIVE_CARD_ID = "mwi-labyrinth-calc-live-card";
const QUICK_RESTART_ID = DOM_IDS.QUICK_RESTART_HEADER;

const BADGE_CLS = DOM_CLASSES.BADGE;
const CONTROL_CLS = DOM_CLASSES.CONTROL;
const LIVE_RATE_CLS = DOM_CLASSES.LIVE_ACTION_RATE;
const PREVIEW_CLS = DOM_CLASSES.PREVIEW_TOOLTIP;
const TOKEN_CTRL_CLS = "mwi-labyrinth-calc-token-ctrl";

const THEME_ROOTS = `#${PLANNER_ID},#${CALC_DOCK_ID},#${CONTROL_ID},#${PREVIEW_ID},#${ROOM_LOG_ID},#${ROOM_DIST_ID},#${AUTO_CTRL_ID},#${LIVE_CARD_ID},#${QUICK_RESTART_ID},#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID},.mwi-lab-float`;
const AUTO_COL_CELLS = `.${DOM_CLASSES.AUTO_MAX_FLOOR_HEADER},.${DOM_CLASSES.AUTO_MAX_FLOOR_CELL},.${DOM_CLASSES.AUTO_ESTIMATE_HEADER},.${DOM_CLASSES.AUTO_ESTIMATE_CELL},.${DOM_CLASSES.AUTO_RECOMMEND_HEADER},.${DOM_CLASSES.AUTO_RECOMMEND_CELL}`;
const AUTO_COL_HEADERS = `.${DOM_CLASSES.AUTO_MAX_FLOOR_HEADER},.${DOM_CLASSES.AUTO_ESTIMATE_HEADER},.${DOM_CLASSES.AUTO_RECOMMEND_HEADER}`;

export const THEME_CSS = `
/* 统一色板与排版变量（仅作用域限于迷宫助手自有容器，不污染游戏原生控件） */
:is(${THEME_ROOTS},.mwi-labyrinth-auto-table,.mwi-labyrinth-calc-prefill-toggle){
  --ml-surface:#24273b;
  --ml-inset:#191c2e;
  --ml-header:#202139;
  --ml-raised:#2c3047;
  --ml-card:#171928;
  --ml-card-line:#30344d;
  --ml-hover:#34394f;
  --ml-hover-active:#454e68;
  --ml-line:#41465f;
  --ml-field-line:#626b86;
  --ml-text:#edf0fa;
  --ml-muted:#b7bfd4;
  --ml-accent:#91dfcb;
  --ml-action:#43c4ad;
  --ml-action-text:#10201f;
  --ml-action-hover:#75dbc6;
  --ml-good:#91dfcb;
  --ml-warn:#e9c487;
  --ml-danger:#ffa7b5;
  --ml-radius:6px;
  --ml-card-radius:8px;
  --ml-control-radius:4px;
  color:var(--ml-text);
  font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums;
  line-height:1.45;
  color-scheme:dark;
}
:is(${THEME_ROOTS}) [hidden],
#${PLANNER_ID}[hidden],
.${TOKEN_CTRL_CLS} [hidden]{display:none!important;}
:is(#${PLANNER_ID},#${AUTO_CTRL_ID},#${PREVIEW_ID},#${ROOM_LOG_ID},#${ROOM_DIST_ID},.mwi-lab-float),
#${PLANNER_ID} *{box-sizing:border-box;}
:is(${THEME_ROOTS}) :is(button,input,select){font:inherit;box-sizing:border-box;}
:is(${THEME_ROOTS}) :is(button,select,summary){cursor:pointer;}
:is(${THEME_ROOTS},.mwi-labyrinth-calc-prefill-toggle) :focus-visible{outline:2px solid var(--ml-accent);outline-offset:2px;}
:is(${THEME_ROOTS}) ::selection{background:#34685e;color:#fff;}
:is(${THEME_ROOTS},.mwi-labyrinth-calc-prefill-toggle) input{accent-color:var(--ml-action);caret-color:var(--ml-accent);}
:is(${THEME_ROOTS}) :is(input[type="number"],select){height:34px;min-width:0;max-width:100%;padding:5px 8px;border:1px solid var(--ml-field-line);border-radius:var(--ml-control-radius);background:var(--ml-inset);color:var(--ml-text);font-size:13px;line-height:1.4;}
:is(${THEME_ROOTS}) input:invalid{border-color:var(--ml-danger);}
:is(${THEME_ROOTS}) input::placeholder{color:var(--ml-muted);opacity:1;}
:is(#${PLANNER_ID},#${AUTO_CTRL_ID},#${ROOM_LOG_ID},#${ROOM_DIST_ID},.mwi-lab-float) button{min-height:32px;height:auto;padding:6px 10px;border:1px solid var(--ml-line);border-radius:var(--ml-control-radius);background:var(--ml-hover);color:var(--ml-text);font-size:12px;font-weight:600;line-height:1.4;white-space:normal;box-shadow:none;transition:background-color .15s ease,border-color .15s ease;}
:is(#${PLANNER_ID},#${AUTO_CTRL_ID},#${ROOM_LOG_ID},#${ROOM_DIST_ID},.mwi-lab-float) button:hover:not(:disabled){background:var(--ml-hover-active);border-color:var(--ml-field-line);}
:is(#${PLANNER_ID},#${AUTO_CTRL_ID},#${ROOM_LOG_ID},#${ROOM_DIST_ID},.mwi-lab-float) button:active:not(:disabled){background:var(--ml-inset);}
:is(${THEME_ROOTS}) :is(button,input,select):disabled{opacity:.55;cursor:default;}
:is(#${PLANNER_ID},#${AUTO_CTRL_ID}) button:disabled{cursor:wait;}

/* 地图容器与主规划面板 */
.mwi-labyrinth-map-group{display:flex!important;justify-content:safe center!important;align-items:flex-start!important;gap:20px!important;width:100%;box-sizing:border-box;overflow-x:auto;}
.mwi-labyrinth-map-group > [class*="LabyrinthPanel_roomGrid"]{flex:none;margin:0!important;}
.mwi-labyrinth-map-group > #${PLANNER_ID}{position:static!important;flex:0 0 270px;width:270px;max-width:100%;margin:0;}
.mwi-labyrinth-map-group[data-mwi-labyrinth-stacked="true"]{flex-direction:column;align-items:safe center!important;}
.mwi-labyrinth-map-group[data-mwi-labyrinth-stacked="true"] > #${PLANNER_ID}{flex:none;}

#${PLANNER_ID}{position:fixed;z-index:25;width:270px;max-width:calc(100vw - 16px);padding:0;background:var(--ml-surface);border:1px solid var(--ml-line);border-radius:var(--ml-radius);text-align:left;font-size:12px;box-shadow:none;}
#${PLANNER_ID}[data-mwi-lab-floating="true"]{position:fixed;max-height:calc(100vh - 16px);display:flex;flex-direction:column;}
#${PLANNER_ID}[data-mwi-lab-floating="true"] .mwi-lab-content{overflow:auto;min-height:0;}
#${PLANNER_ID} .mwi-lab-launcher{position:relative;display:flex;align-items:center;justify-content:space-between;gap:4px;width:100%;height:42px;min-height:42px;padding:10px;border:0;background:transparent;color:inherit;text-align:left;cursor:grab;touch-action:none;user-select:none;}
#${PLANNER_ID} .mwi-lab-launcher button{touch-action:manipulation;}
#${PLANNER_ID}[data-mwi-lab-dragging="true"] .mwi-lab-launcher{cursor:grabbing;}
#${PLANNER_ID} .mwi-lab-launcher-head{display:flex;align-items:center;gap:6px;min-width:0;}
#${PLANNER_ID} .mwi-lab-launcher strong{font-size:14px;font-weight:700;color:#fff;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-map-zoom{display:flex;align-items:center;margin:0 0 0 auto;flex-shrink:0;background:var(--ml-card);border:1px solid #343852;border-radius:20px;padding:1px 3px;height:23px;gap:0;}
#${PLANNER_ID} .mwi-lab-zoom-label{display:none;}
#${PLANNER_ID} .mwi-lab-map-zoom button{background:transparent;border:0;border-radius:12px;color:#9da6be;font-size:12px;height:19px;line-height:19px;padding:0 3px;min-width:17px;min-height:0;}
#${PLANNER_ID} .mwi-lab-map-zoom button:nth-of-type(2){font-weight:500;color:#cbd5e1;min-width:40px;padding:0;}
#${PLANNER_ID} button.mwi-lab-panel-collapse{display:flex;align-items:center;justify-content:center;flex:0 0 24px;width:24px;height:24px;min-height:24px;padding:4px;background:transparent;border:0;color:var(--ml-muted);}
#${PLANNER_ID} .mwi-lab-panel-collapse svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;}
#${PLANNER_ID} .mwi-lab-panel-collapse[aria-expanded="false"] svg{transform:rotate(180deg);}
#${PLANNER_ID} .mwi-lab-content{padding:0 10px 10px;max-height:none;overflow:visible;display:flex;flex-direction:column;gap:8px;}
#${PLANNER_ID} .mwi-lab-route-section{display:flex;flex-direction:column;gap:8px;}
#${PLANNER_ID} .mwi-lab-route-section p{margin:0;overflow-wrap:anywhere;}
#${PLANNER_ID} .mwi-lab-route-section p:empty{display:none;}
#${PLANNER_ID} .mwi-lab-card{background:var(--ml-card);border:1px solid var(--ml-card-line);border-radius:var(--ml-card-radius);padding:8px;}
#${PLANNER_ID} .mwi-lab-route-card{display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:6px;min-height:0;padding:7px 8px;}
#${PLANNER_ID} .mwi-lab-route-card label{margin:0;}
#${PLANNER_ID} .mwi-lab-route-top{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;}
#${PLANNER_ID} .mwi-lab-segmented{display:flex;align-items:center;background:#24283f;border-radius:6px;padding:2px;gap:0;}
#${PLANNER_ID} .mwi-lab-pill-toggle{position:relative;display:flex;align-items:center;cursor:pointer;margin:0;padding:4px 10px;line-height:16px;border-radius:4px;font-size:12px;font-weight:600;color:#9da6be;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-pill-toggle input,
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;}
#${PLANNER_ID} .mwi-lab-pill-toggle:focus-within,
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle:focus-within{outline:2px solid var(--ml-accent);outline-offset:2px;}
#${PLANNER_ID} .mwi-lab-pill-toggle[data-checked="true"]{background:var(--ml-action);color:var(--ml-action-text);}
#${PLANNER_ID} .mwi-lab-floor-setting{display:flex;align-items:center;gap:5px;font-size:12px;color:#9da6be;margin:0;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-floor-setting input{appearance:textfield;width:40px;height:24px;text-align:center;font-size:13px;font-weight:700;background:#24283f;border:1px solid #383d5d;border-radius:4px;padding:0;}
#${PLANNER_ID} input::-webkit-inner-spin-button{appearance:none;}
#${PLANNER_ID} .mwi-lab-strategy-group{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));width:100%;background:#24283f;border-radius:6px;padding:2px;gap:2px;}
#${PLANNER_ID} button.mwi-lab-strategy-btn{min-width:0;min-height:22px;height:22px;padding:0 6px;border:0;border-radius:4px;background:transparent;color:#9da6be;font-size:11px;font-weight:600;line-height:22px;white-space:nowrap;}
#${PLANNER_ID} button.mwi-lab-strategy-btn[aria-checked="true"]{background:var(--ml-action);color:var(--ml-action-text);}
#${PLANNER_ID} .mwi-lab-display-error,
#${PLANNER_ID} .mwi-lab-marks-error{color:var(--ml-danger);font-size:11px;margin:0;}
#${PLANNER_ID} .mwi-lab-muted{color:var(--ml-muted);font-size:11px;margin:0;}
#mwi-labyrinth-live-room-slot{display:flex;flex-direction:column;gap:6px;}
#mwi-labyrinth-live-room-slot:empty{display:none;}

/* 配套工具入口与浮层 */
#${PLANNER_ID} button.mwi-lab-companion-trigger{min-width:0;min-height:0;width:20px;height:20px;padding:0;border:0;border-radius:4px;background:transparent;color:#9da6be;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;}
#${PLANNER_ID} button.mwi-lab-companion-trigger:hover:not(:disabled),
#${PLANNER_ID} button.mwi-lab-companion-trigger[data-open="true"]{background:var(--ml-hover);border:0;color:var(--ml-accent);}
#${PLANNER_ID} button.mwi-lab-companion-trigger:active:not(:disabled){background:var(--ml-inset);}
#${PLANNER_ID} .mwi-lab-companion-trigger-svg{width:13px;height:13px;display:block;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none;}
#${PLANNER_ID} .mwi-lab-companion-popover{position:absolute;top:calc(100% - 2px);left:8px;right:8px;z-index:30;border:1px solid var(--ml-field-line);border-radius:var(--ml-radius);background:var(--ml-surface);color:var(--ml-text);font-size:12px;line-height:1.45;text-align:left;}
#${PLANNER_ID} .mwi-lab-companion-popover-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:var(--ml-header);border-bottom:1px solid var(--ml-line);border-radius:calc(var(--ml-radius) - 1px) calc(var(--ml-radius) - 1px) 0 0;}
#${PLANNER_ID} .mwi-lab-companion-title{font-size:12px;font-weight:650;color:var(--ml-text);}
#${PLANNER_ID} button.mwi-lab-companion-close{min-width:0;min-height:0;width:22px;height:22px;padding:0;border:1px solid transparent;border-radius:4px;background:transparent;color:var(--ml-muted);font-size:15px;font-weight:400;line-height:1;display:inline-flex;align-items:center;justify-content:center;}
#${PLANNER_ID} button.mwi-lab-companion-close:hover:not(:disabled){background:#56323b;color:#ffdce2;border-color:#74414b;}
#mwi-labyrinth-companion-dialog{width:300px;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-popover-body{padding:8px 10px;display:flex;flex-direction:column;gap:8px;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-name{font-size:12px;font-weight:650;color:var(--ml-text);margin:0 0 2px;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-desc{margin:0;font-size:11px;line-height:1.45;color:var(--ml-muted);}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;flex-wrap:wrap;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) a.mwi-lab-companion-open{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--ml-line);border-radius:var(--ml-control-radius);background:var(--ml-inset);color:var(--ml-accent);font-size:11px;font-weight:600;text-decoration:none;white-space:nowrap;transition:background-color .15s ease,border-color .15s ease;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) a.mwi-lab-companion-open:hover{background:var(--ml-hover);border-color:var(--ml-accent);}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) button.mwi-lab-companion-config-toggle{min-width:0;min-height:0;height:auto;padding:2px 4px;border:0;background:transparent;color:var(--ml-muted);font-size:11px;font-weight:400;line-height:1.4;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) button.mwi-lab-companion-config-toggle:hover:not(:disabled){background:transparent;border:0;color:var(--ml-text);}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-config{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding-top:6px;border-top:1px solid var(--ml-line);}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) input.mwi-lab-companion-url{width:100%;height:26px;min-width:0;padding:3px 6px;border:1px solid var(--ml-field-line);border-radius:var(--ml-control-radius);background:var(--ml-inset);color:var(--ml-text);font-size:11px;line-height:1.4;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-config-actions{display:flex;align-items:center;gap:6px;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) button.mwi-lab-companion-action{min-width:0;min-height:24px;height:24px;padding:0 8px;font-size:11px;font-weight:500;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-config-error{margin:0;font-size:11px;color:var(--ml-danger);overflow-wrap:anywhere;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) .mwi-lab-companion-foot{padding-top:7px;border-top:1px solid var(--ml-line);font-size:11px;line-height:1.45;color:var(--ml-muted);}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) a.mwi-lab-companion-sublink{color:var(--ml-accent);text-decoration:none;font-weight:500;}
:is(#${PLANNER_ID},#mwi-labyrinth-companion-dialog) a.mwi-lab-companion-sublink:hover{text-decoration:underline;}

/* 收益规划面板（三档斗篷倾向 / 未知格 / 多方案对比 / 队列分段 / 宝箱边际账本） */
#${PLANNER_ID} .mwi-lab-deep-panel{display:flex;flex-direction:column;gap:6px;padding:7px 8px;border:1px solid var(--ml-card-line);border-radius:var(--ml-card-radius);background:var(--ml-card);}
#${PLANNER_ID} .mwi-lab-deep-pref{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;padding:2px;border-radius:6px;background:#24283f;}
#${PLANNER_ID} button.mwi-lab-deep-pref-btn{min-width:0;min-height:22px;height:22px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:#9da6be;font-size:11px;font-weight:600;line-height:22px;white-space:nowrap;}
#${PLANNER_ID} button.mwi-lab-deep-pref-btn[aria-checked="true"]{background:var(--ml-action);color:var(--ml-action-text);}
#${PLANNER_ID} .mwi-lab-deep-warn{margin:0;padding:4px 6px;border-radius:5px;background:rgba(255,167,181,.12);border:1px solid rgba(255,167,181,.35);color:var(--ml-danger);font-size:11px;line-height:1.3;}
#${PLANNER_ID} .mwi-lab-deep-unknown{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:5px;background:#1e2236;border:1px solid #2e3350;font-size:11px;line-height:1.3;}
#${PLANNER_ID} .mwi-lab-deep-unknown-main{font-weight:600;color:#e6ecfa;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-deep-unknown-sub{color:#9da6be;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${PLANNER_ID} .mwi-lab-deep-table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px;}
#${PLANNER_ID} .mwi-lab-deep-table th{padding:0 2px 4px;border-bottom:1px solid #282c42;color:#8c95b0;font-weight:500;text-align:right;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-deep-table td{padding:5px 2px;border-bottom:1px solid rgba(40,44,66,.65);color:#d7dcec;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${PLANNER_ID} .mwi-lab-deep-table tbody tr:last-child td{border-bottom:0;padding-bottom:1px;}
#${PLANNER_ID} .mwi-lab-deep-table th:first-child,#${PLANNER_ID} .mwi-lab-deep-table td:first-child{text-align:left;width:36%;padding-left:5px;}
#${PLANNER_ID} .mwi-lab-deep-table th:nth-child(2),#${PLANNER_ID} .mwi-lab-deep-table td:nth-child(2){width:18%;}
#${PLANNER_ID} .mwi-lab-deep-table th:nth-child(3),#${PLANNER_ID} .mwi-lab-deep-table td:nth-child(3){width:14%;}
#${PLANNER_ID} .mwi-lab-deep-table th:nth-child(4),#${PLANNER_ID} .mwi-lab-deep-table td:nth-child(4){width:13%;}
#${PLANNER_ID} .mwi-lab-deep-table th:nth-child(5),#${PLANNER_ID} .mwi-lab-deep-table td:nth-child(5){width:19%;padding-right:4px;}
#${PLANNER_ID} .mwi-lab-deep-table tbody tr[data-clickable="true"]{cursor:pointer;}
#${PLANNER_ID} .mwi-lab-deep-table tbody tr[data-clickable="true"]:hover{background:rgba(145,216,228,.08);}
#${PLANNER_ID} .mwi-lab-deep-table tr[data-selected="true"]{background:rgba(67,196,173,.14);}
#${PLANNER_ID} .mwi-lab-deep-table tr[data-selected="true"] td:first-child{box-shadow:inset 2px 0 0 var(--ml-action);color:var(--ml-text);font-weight:700;}
#${PLANNER_ID} .mwi-lab-deep-table tr[data-selected="true"] td:nth-child(2){color:var(--ml-accent);font-weight:700;}
#${PLANNER_ID} .mwi-lab-deep-table tr[data-reachable="false"] td{color:#7c849f;}
#${PLANNER_ID} .mwi-lab-deep-segments{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:4px;border-top:1px solid #282c42;font-size:10.5px;color:#9da6be;line-height:1.35;}
#${PLANNER_ID} .mwi-lab-deep-segments b{color:#d7efe8;font-weight:600;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-deep-ledger{display:flex;flex-direction:column;gap:2px;padding-top:4px;border-top:1px solid #282c42;font-size:10.5px;line-height:1.35;}
#${PLANNER_ID} .mwi-lab-deep-ledger-item{display:flex;align-items:baseline;justify-content:space-between;gap:6px;color:#8c95b0;}
#${PLANNER_ID} .mwi-lab-deep-ledger-item[data-included="true"]{color:#d7efe8;}
#${PLANNER_ID} .mwi-lab-deep-ledger-coord{color:#efc778;font-weight:600;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-deep-ledger-reason{text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}

/* 探照灯规划卡片与地图覆层 */
#${PLANNER_ID} .mwi-lab-beacons{margin:0;padding:0;border:0;font-size:12px;}
#${PLANNER_ID} .mwi-lab-beacon-card{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:52px;}
#${PLANNER_ID} .mwi-lab-beacon-info{display:flex;flex-direction:column;gap:3px;min-width:0;}
#${PLANNER_ID} .mwi-lab-beacons header{display:flex;align-items:center;justify-content:flex-start;gap:6px;margin:0;}
#${PLANNER_ID} .mwi-lab-beacons header strong{font-size:12px;font-weight:650;color:var(--ml-text);}
#${PLANNER_ID} .mwi-lab-beacons header small{font-size:11px;font-weight:500;color:var(--ml-warn);background:#483c30;padding:1px 5px;border-radius:4px;line-height:1.3;}
#${PLANNER_ID} .mwi-lab-beacon-info .mwi-lab-beacon-preview{font-size:12px;font-weight:650;color:var(--ml-accent);margin:0;line-height:1.3;}
#${PLANNER_ID} .mwi-lab-beacon-actions{display:flex;align-items:center;margin:0;}
#${PLANNER_ID} .mwi-lab-beacon-stepper{display:flex;align-items:center;background:#24283f;border:1px solid #383d5d;border-radius:6px;height:28px;overflow:hidden;gap:0;}
#${PLANNER_ID} .mwi-lab-beacon-stepper button{border:0;border-radius:0;background:transparent;color:#cbd5e1;font-size:13px;font-weight:500;padding:0;width:22px;min-width:22px;height:26px;min-height:0;}
#${PLANNER_ID} input.mwi-lab-beacon-quantity{width:26px;height:26px;min-width:0;border:0;background:transparent;color:#fff;font-size:13px;font-weight:700;text-align:center;padding:0;appearance:textfield;}
#${PLANNER_ID} .mwi-lab-beacon-stepper[data-unlocked="true"]{border-color:var(--ml-warn);}
#${PLANNER_ID} .mwi-lab-beacon-quantity[data-overstock="true"]{color:var(--ml-warn);}
#${PLANNER_ID} .mwi-lab-beacon-stepper button[data-limit="true"]{background:#483c30;color:var(--ml-warn);}
#${PLANNER_ID} .mwi-lab-beacon-error{color:var(--ml-danger);font-size:11px;}
.mwi-lab-beacon-pin{position:absolute!important;box-sizing:border-box!important;pointer-events:none!important;z-index:2;font:600 10px/16px system-ui!important;background:#c5d6e9!important;color:#243448!important;border:0!important;border-radius:50%!important;padding:0!important;width:16px!important;height:16px!important;text-align:center;}
#mwi-labyrinth-beacon-hover{position:absolute!important;box-sizing:border-box!important;z-index:3;pointer-events:none!important;margin:0!important;padding:0!important;width:32px!important;min-width:32px!important;max-width:32px!important;height:20px!important;min-height:20px!important;max-height:20px!important;grid-area:auto!important;justify-self:start!important;align-self:start!important;border:0!important;border-radius:4px!important;background:#c5d8e9!important;color:#23364a!important;font:650 12px/20px system-ui!important;text-align:center!important;white-space:nowrap!important;}
#mwi-labyrinth-beacon-hover[hidden]{display:none!important;}
[data-mwi-lab-beacon-fill]{background-color:#486b7d!important;}

/* 地图标记卡片与网格画布覆层 */
#${PLANNER_ID} .mwi-lab-marks{display:flex;flex-direction:column;gap:7px;transition:border-color .15s ease,background-color .15s ease;}
#${PLANNER_ID} .mwi-lab-marks[data-editing="true"]{border-color:var(--ml-action);background:#161d2b;}
#${PLANNER_ID} .mwi-lab-marks-head{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:24px;}
#${PLANNER_ID} .mwi-lab-marks-title{display:flex;align-items:center;gap:5px;min-width:0;flex:1;}
#${PLANNER_ID} .mwi-lab-marks-title strong{font-size:12px;font-weight:650;color:var(--ml-text);white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-marks-count{font-size:11px;font-weight:500;color:var(--ml-accent);background:#24283f;padding:1px 5px;border-radius:4px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${PLANNER_ID} .mwi-lab-marks-count[data-empty="true"]{color:#9da6be;}
#${PLANNER_ID} .mwi-lab-marks-actions{display:flex;align-items:center;gap:4px;flex-shrink:0;}
#${PLANNER_ID} button.mwi-lab-marks-eye{min-width:24px;width:24px;min-height:24px;height:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;background:#24283f;border:1px solid #353a57;border-radius:4px;color:#cbd5e1;}
#${PLANNER_ID} button.mwi-lab-marks-eye svg{width:13px;height:13px;display:block;}
#${PLANNER_ID} button.mwi-lab-marks-eye[data-visible="true"]:not(:disabled){border-color:var(--ml-action);color:var(--ml-accent);}
#${PLANNER_ID} button.mwi-lab-marks-eye[data-visible="false"]{opacity:.55;}
#${PLANNER_ID} button.mwi-lab-marks-toggle{min-height:24px;height:24px;padding:0 8px;border-radius:4px;font-size:11px;font-weight:650;white-space:nowrap;background:#24283f;border:1px solid #454d6e;color:var(--ml-text);}
#${PLANNER_ID} button.mwi-lab-marks-toggle[aria-pressed="true"]{background:var(--ml-action);border-color:transparent;color:var(--ml-action-text);}
#${PLANNER_ID} button.mwi-lab-marks-toggle[aria-pressed="true"]:hover:not(:disabled){background:var(--ml-action-hover);border-color:transparent;}
#${PLANNER_ID} .mwi-lab-marks-body{display:flex;flex-direction:column;gap:7px;padding-top:7px;border-top:1px solid #2b3048;}
#${PLANNER_ID} .mwi-lab-marks-tools{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;}
#${PLANNER_ID} button.mwi-lab-marks-tool{min-height:27px;height:27px;padding:0 4px;border-radius:5px;border:1px solid #353a57;background:#24283f;color:#cbd5e1;font-size:11px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:4px;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-marks-tool-icon{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}
#${PLANNER_ID} .mwi-lab-marks-tool-icon svg{width:12px;height:12px;display:block;}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"]{background:#223b3b;border-color:var(--ml-action);color:var(--ml-accent);}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"][data-tone="gold"]{background:#3a3220;border-color:#efc778;color:#efc778;}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"][data-tone="orange"]{background:#3d2a1c;border-color:#ffad66;color:#ffad66;}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"][data-tone="sky"]{background:#1c3347;border-color:#7dd3fc;color:#7dd3fc;}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"][data-tone="rose"]{background:#3d1f2a;border-color:#fb7185;color:var(--ml-danger);}
#${PLANNER_ID} button.mwi-lab-marks-tool[data-active="true"][data-tone="purple"]{background:#2e2244;border-color:#c084fc;color:#d8b4fe;}
#${PLANNER_ID} .mwi-lab-marks-route-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:5px;background:#121422;border:1px solid #2a2f47;font-size:11px;color:#9da6be;}
#${PLANNER_ID} .mwi-lab-marks-slots{display:flex;align-items:center;gap:4px;}
#${PLANNER_ID} button.mwi-lab-marks-slot{min-height:21px;height:21px;padding:0 7px;border-radius:4px;font-size:11px;font-weight:600;background:var(--ml-card);border:1px solid #353a57;color:#9da6be;}
#${PLANNER_ID} button.mwi-lab-marks-slot[data-slot="primary"][data-active="true"]{background:#1d3a46;border-color:#91d8e4;color:#91d8e4;}
#${PLANNER_ID} button.mwi-lab-marks-slot[data-slot="alt"][data-active="true"]{background:#2e2244;border-color:#c084fc;color:#d8b4fe;}
#${PLANNER_ID} .mwi-lab-marks-utils{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;}
#${PLANNER_ID} .mwi-lab-marks-range-toggle{display:inline-flex;align-items:center;gap:5px;margin:0;color:var(--ml-muted);cursor:pointer;white-space:nowrap;}
#${PLANNER_ID} .mwi-lab-marks-range-toggle input{width:13px;height:13px;margin:0;}
#${PLANNER_ID} .mwi-lab-marks-util-buttons{display:flex;align-items:center;gap:4px;}
#${PLANNER_ID} button.mwi-lab-marks-util{min-height:22px;height:22px;padding:0 7px;border-radius:4px;font-size:11px;font-weight:600;background:#24283f;border:1px solid #353a57;color:#cbd5e1;}
#${PLANNER_ID} button.mwi-lab-marks-clear{color:var(--ml-danger);}
#${PLANNER_ID} button.mwi-lab-marks-clear:hover:not(:disabled){background:#492832;border-color:#74414b;}
#${PLANNER_ID} .mwi-lab-marks-summary{display:flex;flex-direction:column;gap:2px;padding:5px 7px;border-radius:5px;background:#121422;border:1px solid #2a2f47;font-size:11px;color:var(--ml-muted);}
#${PLANNER_ID} .mwi-lab-marks-summary-row{display:flex;align-items:center;justify-content:space-between;gap:6px;}
#${PLANNER_ID} .mwi-lab-marks-summary b{font-weight:650;}
#${PLANNER_ID} .mwi-lab-marks-c-primary{color:#91d8e4;}
#${PLANNER_ID} .mwi-lab-marks-c-alt{color:#d8b4fe;}
#${PLANNER_ID} .mwi-lab-marks-c-shroud{color:#ffad66;}
#${PLANNER_ID} .mwi-lab-marks-c-beacon{color:#7dd3fc;}
#${PLANNER_ID} .mwi-lab-marks-c-warn{color:var(--ml-danger);}
#${PLANNER_ID} .mwi-lab-marks-hint{margin:0;font-size:11px;color:#8e97b2;line-height:1.35;}

/* 经典迷宫网格路线与标记覆层 */
[data-mwi-lab-grid="true"]{position:relative!important;}
[data-mwi-lab-grid="true"] > [data-room-x][data-room-y]{position:relative;}
[data-mwi-lab-marking="true"]{outline:2px solid #43c4ad!important;outline-offset:-2px!important;}
.mwi-lab-route{position:absolute;left:3px;right:3px;bottom:2px;height:14px;border:0;border-bottom:3px dashed #91d8e4;pointer-events:none;z-index:2;box-sizing:border-box;}
.mwi-lab-route[data-known="true"]{border-bottom-style:solid;}
.mwi-lab-route b{position:absolute;right:0;bottom:1px;padding:0 2px;color:#91d8e4;background:#161722;font:700 10px/11px sans-serif;}
.mwi-lab-route[data-treasure="true"]{border-color:#efc778;}
.mwi-lab-route[data-treasure="true"] b{color:#efc778;}
.mwi-lab-route[data-force="true"]{border-color:#ffad66;border-bottom-style:double;border-bottom-width:4px;}
.mwi-lab-route[data-force="true"] b{color:#ffad66;}
.mwi-lab-mark-svg{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;pointer-events:none!important;z-index:5!important;overflow:visible!important;grid-area:auto!important;}
.mwi-lab-mark-hover-svg{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;pointer-events:none!important;z-index:6!important;overflow:visible!important;grid-area:auto!important;}
.mwi-lab-mark-shield{position:absolute!important;inset:0!important;z-index:12!important;pointer-events:auto!important;cursor:crosshair!important;touch-action:none!important;grid-area:auto!important;background:transparent!important;}
.mwi-lab-mark-shield:not([data-tool="path"]){cursor:pointer!important;}
.mwi-lab-mark-hover{position:absolute!important;inset:0!important;border-radius:3px!important;border:2px dashed currentColor!important;background:rgba(255,255,255,.06)!important;pointer-events:none!important;z-index:7!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-hover-beacon{position:absolute!important;inset:0!important;border-radius:3px!important;background:rgba(125,211,252,.1)!important;border:1px dashed rgba(125,211,252,.45)!important;pointer-events:none!important;z-index:3!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-beacon{position:absolute!important;inset:0!important;border-radius:3px!important;background:rgba(125,211,252,.15)!important;border:1px dashed rgba(125,211,252,.6)!important;pointer-events:none!important;z-index:3!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-veil{position:absolute!important;inset:0!important;border-radius:3px!important;background:repeating-linear-gradient(-45deg,rgba(10,11,18,.55),rgba(10,11,18,.55) 5px,rgba(38,16,24,.5) 5px,rgba(38,16,24,.5) 10px)!important;pointer-events:none!important;z-index:4!important;grid-area:auto!important;}
.mwi-lab-mark-ring{position:absolute!important;inset:0!important;border-radius:3px!important;pointer-events:none!important;z-index:4!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-badge{position:absolute!important;top:15px!important;right:2px!important;width:17px!important;height:17px!important;border-radius:4px!important;display:flex!important;align-items:center!important;justify-content:center!important;background:rgba(18,20,32,.92)!important;border:1.5px solid currentColor!important;pointer-events:none!important;z-index:8!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-badge svg{width:11px!important;height:11px!important;display:block!important;}
.mwi-lab-mark-badge[data-done="true"]{opacity:.45!important;}
.mwi-lab-mark-step{position:absolute!important;top:15px!important;left:2px!important;min-width:15px!important;height:15px!important;padding:0 3px!important;border-radius:999px!important;display:flex!important;align-items:center!important;justify-content:center!important;font:800 9px/1 system-ui,sans-serif!important;pointer-events:none!important;z-index:8!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-step[data-slot="primary"]{background:#91d8e4!important;color:#102026!important;}
.mwi-lab-mark-step[data-slot="alt"]{background:#c084fc!important;color:#1c102b!important;}
.mwi-lab-mark-step[data-done="true"]{opacity:.45!important;text-decoration:line-through!important;}
.mwi-lab-mark-menu{position:absolute!important;z-index:20!important;display:flex!important;align-items:center!important;gap:3px!important;padding:4px!important;border-radius:6px!important;background:#202336!important;border:1px solid #525978!important;grid-area:auto!important;pointer-events:auto!important;}
.mwi-lab-mark-menu[hidden]{display:none!important;}
.mwi-lab-mark-menu button{width:24px!important;height:24px!important;min-width:24px!important;min-height:24px!important;padding:0!important;margin:0!important;border-radius:4px!important;border:1px solid #454d6e!important;background:#2a2f47!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;cursor:pointer!important;font:600 11px/1 system-ui,sans-serif!important;}
.mwi-lab-mark-menu button:hover{background:#3a4161!important;border-color:#727ca3!important;}
.mwi-lab-mark-menu button svg{width:13px!important;height:13px!important;display:block!important;}
.mwi-lab-mark-menu button[data-clear="true"]{color:var(--ml-danger)!important;background:#3a222b!important;border-color:#6e3a4a!important;}
.mwi-lab-mark-menu button[data-clear="true"]:hover{background:#522c39!important;}

/* 格子胜率徽章、原生角标隐藏与顶部实时速率 */
.${BADGE_CLS}{position:absolute;right:1px;bottom:1px;z-index:9;max-width:calc(100% - 2px);max-height:24%;padding:1px 3px;border-radius:3px;box-sizing:border-box;display:flex;flex-direction:row;align-items:baseline;justify-content:flex-end;gap:2px;white-space:nowrap;background:rgba(0,0,0,.35);color:#fff;text-shadow:0 1px 1px rgba(0,0,0,.55);pointer-events:none;user-select:none;}
.${BADGE_CLS}__chance{font-size:9px;font-weight:700;line-height:1;flex:0 0 auto;}
.${BADGE_CLS}__eta{font-size:8px;font-weight:600;line-height:1;opacity:.95;flex:0 0 auto;}
[data-room-x][data-room-y] [class*="LabyrinthPanel_roomEntered"],
[data-room-x][data-room-y] [class*="LabyrinthPanel_roomFailCount"],
[data-room-x][data-room-y] [class*="LabyrinthPanel_roomProgress"],
[data-room-x][data-room-y] [class*="LabyrinthPanel_progressBar"],
[data-room-x][data-room-y] [class*="LabyrinthPanel_progress"]{display:none!important;}
[data-room-x][data-room-y][class*="LabyrinthPanel_clearedRoom"] > .${BADGE_CLS}{display:none;}
.${LIVE_RATE_CLS}{display:inline-block;margin-left:6px;max-width:calc(100% - 6px);overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;font-size:.875rem;font-weight:500;line-height:1.2;color:#fff;white-space:nowrap;text-shadow:0 1px 1px rgba(0,0,0,.35);}
.${LIVE_RATE_CLS}[data-restart-advice="restart"]{font-weight:650;}

/* 房间计算停靠槽、主按钮与实时房间卡 */
#${PLANNER_ID} #${CALC_DOCK_ID}{position:static;border:0;margin:0;padding:0;}
#${CONTROL_ID}{position:relative;z-index:2;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;width:100%;padding:0;border:0;background:transparent;box-shadow:none;user-select:none;}
#${PLANNER_ID} .${CONTROL_CLS}__button{grid-column:1/-1;width:100%;height:32px;min-height:32px;border:0;border-radius:var(--ml-card-radius);background:var(--ml-action);color:var(--ml-action-text);font-size:12px;font-weight:700;text-align:center;padding:0;}
#${PLANNER_ID} .${CONTROL_CLS}__button:hover:not(:disabled){background:var(--ml-action-hover);}
#${PLANNER_ID} .${CONTROL_CLS}__log-toggle,
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle{position:relative;display:flex;align-items:center;justify-content:center;margin:0;min-height:28px;height:28px;border-radius:var(--ml-radius);background:#24283f;border:1px solid var(--ml-card-line);color:var(--ml-text);font-size:12px;font-weight:600;padding:0 6px;transition:background-color .15s ease,border-color .15s ease;}
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle:hover:not(:has(:disabled)){background:var(--ml-hover-active);border-color:var(--ml-field-line);}
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle:active:not(:has(:disabled)){background:var(--ml-inset);}
#${PLANNER_ID} .${CONTROL_CLS}__distribution-toggle:has(:disabled){opacity:.55;cursor:default;}
#${CONTROL_ID} > .${CONTROL_CLS}__progress{grid-column:1/-1;width:100%;margin:0;display:flex;flex-direction:column;gap:3px;}
#${CONTROL_ID} .${CONTROL_CLS}__track{width:100%;height:3px;background:var(--ml-inset);border-radius:2px;overflow:hidden;}
#${CONTROL_ID} .${CONTROL_CLS}__bar{width:0%;height:100%;background:var(--ml-action);}
#${CONTROL_ID} .${CONTROL_CLS}__text{font-size:11px;line-height:1.45;color:var(--ml-muted);white-space:normal;overflow-wrap:anywhere;}

#${LIVE_CARD_ID}{margin:0 0 8px;padding:8px;border-radius:var(--ml-card-radius);border:1px solid var(--ml-card-line);background:var(--ml-card);color:var(--ml-text);font-size:12px;line-height:1.4;max-width:100%;}
#${LIVE_CARD_ID}[data-advice="restart"]{border-color:rgba(233,196,135,.55);background:linear-gradient(180deg,rgba(233,196,135,.09),rgba(233,196,135,.03)),var(--ml-card);}
#${LIVE_CARD_ID}:is([data-advice="low-confidence"],[data-advice="death-dominated"],[data-advice="dryad"],[data-advice="stale"],[data-advice="mismatch"]){border-color:#3f4565;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__head{display:flex;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__title{font-size:12px;font-weight:650;color:var(--ml-text);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__pill{flex:0 0 auto;max-width:100%;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;background:rgba(145,223,203,.14);color:var(--ml-accent);white-space:nowrap;}
#${LIVE_CARD_ID}[data-advice="restart"] .mwi-labyrinth-calc-live-card__pill{background:rgba(233,196,135,.2);color:var(--ml-warn);}
#${LIVE_CARD_ID}:is([data-advice="warmup"],[data-advice="unavailable"],[data-advice="low-confidence"],[data-advice="death-dominated"],[data-advice="dryad"],[data-advice="stale"],[data-advice="mismatch"]) .mwi-labyrinth-calc-live-card__pill{background:#24283f;color:var(--ml-muted);}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__metrics{display:flex;flex-wrap:nowrap;align-items:baseline;justify-content:space-between;gap:6px;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__chance{font-size:15px;font-weight:700;color:var(--ml-accent);white-space:nowrap;}
#${LIVE_CARD_ID}[data-advice="restart"] .mwi-labyrinth-calc-live-card__chance{color:var(--ml-warn);}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__fresh{font-size:11px;color:#9da6be;white-space:nowrap;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__eta{font-size:11px;color:#9da6be;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__reason{font-size:11px;color:var(--ml-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__actions{margin:0 0 7px;padding:0 0 7px;border-bottom:1px solid #262a40;display:flex;flex-direction:column;gap:5px;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__action-row{display:flex;align-items:center;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn{width:100%;min-width:0;min-height:28px;height:28px;padding:0 10px;border-radius:var(--ml-radius);border:1px solid #383d5d;background:#24283f;color:var(--ml-text);font-size:12px;font-weight:600;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn:hover:not(:disabled){background:var(--ml-hover);border-color:#555e82;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn[data-emphasis="primary"]{border-color:rgba(233,196,135,.6);background:rgba(233,196,135,.18);color:#f4d69c;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn[data-emphasis="primary"]:hover:not(:disabled){background:rgba(233,196,135,.26);border-color:rgba(233,196,135,.8);}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn:disabled{opacity:.6;cursor:not-allowed;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__action-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__cancel-btn{flex:0 0 auto;margin-left:auto;min-height:20px;height:20px;padding:0 7px;border-radius:4px;border:1px solid #383d5d;background:#24283f;color:var(--ml-muted);font-size:11px;font-weight:500;line-height:1;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__cancel-btn:hover{background:var(--ml-hover);color:var(--ml-text);border-color:#555e82;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__action-hint{flex:1 1 auto;min-width:0;font-size:11px;color:var(--ml-muted);line-height:1.35;overflow-wrap:anywhere;}
#${LIVE_CARD_ID} .mwi-labyrinth-calc-live-card__action-hint[data-warn="true"]{color:var(--ml-warn);}

/* 自动化推荐工具栏、经验目标与原生表格列对齐 */
#${AUTO_CTRL_ID}{container-type:inline-size;container-name:mwi-lab-recommend;min-width:0;width:100%;max-width:920px;display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:0;margin:0 0 6px;border:0;background:transparent;font-size:12px;}
#${AUTO_CTRL_ID} input[type="number"]{height:26px;padding:2px 6px;background:transparent;font-size:12px;text-align:right;appearance:textfield;}
#${AUTO_CTRL_ID} input[type="number"]::-webkit-inner-spin-button,
#${AUTO_CTRL_ID} input[type="number"]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
#${AUTO_CTRL_ID} button{min-height:26px;height:26px;padding:0 7px;font-size:12px;line-height:1;white-space:nowrap;}
#${AUTO_CTRL_ID} button:not(.mwi-labyrinth-calc-experience-stop,.mwi-labyrinth-calc-companion-dismiss){min-width:74px;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-auto-primary{background:var(--ml-action);color:var(--ml-action-text);border-color:transparent;font-weight:700;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-auto-primary:hover:not(:disabled){background:var(--ml-action-hover);border-color:transparent;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-auto-primary:active:not(:disabled){background:var(--ml-accent);border-color:transparent;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-experience-stop{color:var(--ml-danger);border-color:rgba(255,167,181,.45);}
.mwi-labyrinth-calc-auto-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:3px 6px;padding:3px 0 4px;border-bottom:1px solid var(--ml-line);}
.mwi-labyrinth-calc-auto-title-group{display:inline-flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;}
.mwi-labyrinth-calc-auto-heading h3{font-size:13px;margin:0;font-weight:650;color:var(--ml-text);}
#${AUTO_CTRL_ID} a.mwi-labyrinth-calc-companion-inline{font-size:11px;font-weight:500;color:var(--ml-muted);text-decoration:none;white-space:nowrap;transition:color .15s ease;}
#${AUTO_CTRL_ID} a.mwi-labyrinth-calc-companion-inline:hover{color:var(--ml-accent);}
.mwi-labyrinth-calc-auto-actions{display:flex;align-items:center;flex-wrap:wrap;gap:5px 8px;min-width:0;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-curve-precision{display:inline-flex;align-items:center;gap:4px;margin:0;font-size:11px;color:var(--ml-muted);cursor:pointer;white-space:nowrap;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-curve-action{font-size:11px;min-height:24px;padding:2px 8px;border-radius:var(--ml-control-radius);border:1px solid var(--ml-field-line);background:var(--ml-raised);color:var(--ml-text);white-space:nowrap;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-curve-action[data-stage="ready"]{border-color:rgba(134,239,172,.45);color:#bbf7d0;}
#${AUTO_CTRL_ID} [data-curve-full-precision]{width:14px;min-width:14px;height:14px;margin:0;}
.mwi-labyrinth-calc-auto-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 6px;padding:4px 0;}
.mwi-labyrinth-calc-auto-method{display:flex;align-items:center;gap:4px;min-width:0;}
.mwi-labyrinth-calc-auto-target{display:flex;flex-direction:row;align-items:center;gap:4px;min-width:0;}
.mwi-labyrinth-calc-auto-toolbar .mwi-labyrinth-calc-auto-target > span{font-size:12px;color:var(--ml-muted);white-space:nowrap;}
.mwi-labyrinth-calc-auto-toolbar input[type="number"]{width:50px;flex:0 0 50px;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-auto-status{margin:0;padding:4px 0 0;border-top:1px solid var(--ml-line);font-size:11px;color:var(--ml-accent);overflow-wrap:anywhere;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-companion-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;padding:5px 0 4px;border-top:1px solid var(--ml-line);font-size:11px;line-height:1.45;color:var(--ml-muted);}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-companion-text{min-width:0;flex:1 1 200px;overflow-wrap:anywhere;}
#${AUTO_CTRL_ID} .mwi-labyrinth-calc-companion-actions{display:inline-flex;align-items:center;gap:8px;flex:0 0 auto;margin-left:auto;}
#${AUTO_CTRL_ID} a.mwi-labyrinth-calc-companion-link{display:inline-flex;align-items:center;height:22px;padding:0 7px;border:1px solid var(--ml-line);border-radius:var(--ml-control-radius);background:transparent;color:var(--ml-accent);font-size:11px;font-weight:600;text-decoration:none;white-space:nowrap;transition:background-color .15s ease,border-color .15s ease;}
#${AUTO_CTRL_ID} a.mwi-labyrinth-calc-companion-link:hover{background:var(--ml-hover);border-color:var(--ml-accent);}
#${AUTO_CTRL_ID} button.mwi-labyrinth-calc-companion-dismiss{min-width:0;min-height:0;height:auto;padding:2px 4px;border:0;background:transparent;color:var(--ml-muted);font-size:11px;font-weight:400;line-height:1.4;}
#${AUTO_CTRL_ID} button.mwi-labyrinth-calc-companion-dismiss:hover:not(:disabled){background:transparent;border-color:transparent;color:var(--ml-text);}
#${AUTO_CTRL_ID} button.mwi-labyrinth-calc-companion-dismiss:active:not(:disabled){background:transparent;}

#mwi-labyrinth-calc-experience-goals{min-width:0;max-width:none;margin:0;padding:4px 0 2px;border-top:1px solid var(--ml-line);font-size:12px;color:var(--ml-text);}
.mwi-labyrinth-calc-experience-heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px 8px;margin-bottom:3px;}
.mwi-labyrinth-calc-experience-heading h4{margin:0;font-size:12px;font-weight:650;color:var(--ml-text);}
.mwi-labyrinth-calc-experience-tools{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;min-width:0;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-scan{display:inline-flex;align-items:center;gap:4px;margin:0;font-size:11px;color:var(--ml-muted);cursor:pointer;white-space:nowrap;}
#mwi-labyrinth-calc-experience-goals :is([data-experience-full-scan],[data-curve-full-precision]){width:14px;min-width:14px;height:14px;margin:0;padding:0;}
#mwi-labyrinth-calc-experience-goals :is([data-experience-save-error],.mwi-labyrinth-calc-experience-save-error){display:flex;align-items:center;flex-wrap:wrap;margin:4px 0 6px;font-size:11px;gap:6px;color:var(--ml-warn);}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-inputs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-group{min-width:0;}
#mwi-labyrinth-calc-experience-goals :is(.mwi-labyrinth-calc-life-goals-heading,.mwi-labyrinth-calc-combat-goals-heading){padding:0 0 2px;margin:0 0 3px;border-bottom:1px solid rgba(65,70,95,.65);font-size:11px;font-weight:600;color:var(--ml-muted);line-height:1.35;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list{display:grid;grid-template-columns:minmax(0,1fr);gap:1px;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list label{display:grid;grid-template-columns:minmax(0,1fr) 54px;align-items:center;gap:4px;min-width:0;padding:0;margin:0;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list input{width:54px;height:20px;padding:0 5px;font-size:12px;border-color:rgba(98,107,134,.45);border-radius:3px;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list input::placeholder{color:rgba(183,191,212,.38);}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list input:not(:placeholder-shown){border-color:#527d73;color:var(--ml-accent);font-weight:600;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list input:focus{border-color:var(--ml-accent);}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-skill{display:flex;align-items:center;gap:5px;min-width:0;font-size:12px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-icon{width:16px;height:16px;flex:0 0 16px;}

.mwi-labyrinth-calc-prefill-toggle{display:flex;align-items:center;gap:6px;max-width:100%;min-height:24px;margin:4px 0 6px;font-size:12px;font-weight:400;line-height:1.35;cursor:pointer;color:var(--ml-muted);}
.mwi-labyrinth-calc-prefill-toggle input{flex:0 0 14px;width:14px;height:14px;margin:0;}
.mwi-labyrinth-calc-prefill-toggle span{min-width:0;overflow-wrap:anywhere;}

div[class*="LabyrinthPanel_automationSection"] table[class*="LabyrinthPanel_automationTable"]{width:100%;max-width:100%;}
table[class*="LabyrinthPanel_automationTable"] :is(thead th,tbody td):nth-child(3){white-space:nowrap;}
.mwi-labyrinth-auto-table :is(td,th){padding:6px 4px!important;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_roomLabel"]{min-width:7rem;white-space:nowrap;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_roomLabel"] > *{flex-shrink:0;}
.mwi-labyrinth-auto-table td:nth-child(2) select{width:5.5rem!important;min-width:0!important;max-width:5.5rem;}
.mwi-labyrinth-auto-table :is(td,th):nth-child(2){width:5.5rem;}
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_MAX_FLOOR_HEADER},
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_MAX_FLOOR_CELL}{width:3.75rem;min-width:3.75rem;max-width:4.5rem;}
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_ESTIMATE_HEADER},
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_ESTIMATE_CELL}{width:5.5rem;min-width:5.5rem;max-width:6.25rem;}
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_RECOMMEND_HEADER},
.mwi-labyrinth-auto-table :is(td,th).${DOM_CLASSES.AUTO_RECOMMEND_CELL}{width:4.5rem;min-width:4.5rem;max-width:5.25rem;}
.mwi-labyrinth-auto-table th{overflow-wrap:normal;word-break:normal;text-wrap:balance;}
.mwi-labyrinth-auto-table :is(${AUTO_COL_CELLS}){text-align:right!important;padding-left:10px!important;padding-right:8px!important;}
.mwi-labyrinth-auto-table th:is(${AUTO_COL_HEADERS}){font-size:13px;font-weight:600;color:inherit;white-space:nowrap;}
.mwi-labyrinth-auto-table td:is(.${DOM_CLASSES.AUTO_MAX_FLOOR_CELL},.${DOM_CLASSES.AUTO_ESTIMATE_CELL},.${DOM_CLASSES.AUTO_RECOMMEND_CELL}){font-size:13px;white-space:nowrap;}
.mwi-labyrinth-auto-table .${DOM_CLASSES.AUTO_ESTIMATE_CHANCE}{font-weight:700;}
.mwi-labyrinth-auto-table .${DOM_CLASSES.AUTO_ESTIMATE_ETA}{font-weight:600;opacity:.92;}
.mwi-labyrinth-auto-table .${DOM_CLASSES.AUTO_ESTIMATE_ETA_DANGER}{color:#ff5a5a;opacity:1;font-weight:700;}
.mwi-labyrinth-auto-table td[data-mwi-labyrinth-calc-recommend-setting]{font-size:15px;color:var(--ml-accent);font-weight:650;}
.mwi-labyrinth-auto-table td.${DOM_CLASSES.AUTO_RECOMMEND_CELL}:not([data-mwi-labyrinth-calc-recommend-setting]){color:var(--ml-muted);white-space:normal;overflow-wrap:anywhere;}
.mwi-labyrinth-auto-table .${DOM_CLASSES.AUTO_RECOMMEND_CELL} > strong{font:inherit;}
.mwi-labyrinth-auto-table tr[data-mwi-labyrinth-adjust] td[data-mwi-labyrinth-calc-recommend-setting]{color:var(--ml-warn);}
.mwi-labyrinth-auto-table tr:has([data-mwi-labyrinth-room-group]) > td{border-top:22px solid var(--ml-inset)!important;}
.mwi-labyrinth-auto-table td[data-mwi-labyrinth-room-group]{position:relative;}
.mwi-labyrinth-auto-table td[data-mwi-labyrinth-room-group]::before{content:attr(data-mwi-labyrinth-room-group);position:absolute;left:6px;top:-19px;white-space:nowrap;font-size:12px;line-height:16px;font-weight:600;color:var(--ml-muted);}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_skipThreshold"]{display:grid!important;grid-template-columns:1.625rem 1.625rem 2rem 2.75rem;gap:.1875rem!important;align-items:center;width:8.5625rem;min-width:8.5625rem;min-height:var(--button-height-small,1.5rem);}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_skipThreshold"] > span{grid-column:1/4;text-align:right;min-width:0;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_skipThreshold"] > button:last-child{grid-column:4;width:2.75rem;min-width:2.75rem;box-sizing:border-box;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_skipThreshold"] > :is([class*="LabyrinthPanel_thresholdButtonContainer"],[class*="LabyrinthPanel_thresholdInputContainer"]){width:100%!important;min-width:0;max-width:none!important;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_skipThreshold"] button,
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_thresholdInputContainer"] input{height:var(--button-height-small,1.5rem)!important;box-sizing:border-box;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_thresholdInputContainer"] input{appearance:textfield;width:100%!important;min-width:0!important;font-size:12px!important;padding-left:1px!important;padding-right:1px!important;}
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_thresholdInputContainer"] input::-webkit-inner-spin-button,
.mwi-labyrinth-auto-table [class*="LabyrinthPanel_thresholdInputContainer"] input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}

/* 通用暗色质感 Tooltip（#mwi-labyrinth-tooltip） */
#${TOOLTIP_ID}{position:fixed;left:-9999px;top:-9999px;z-index:2147483647;max-width:252px;min-width:0;padding:6px 8px;border-radius:7px;border:1px solid rgba(116,130,174,.48);background:rgba(20,23,38,.98);color:#edf0fa;font:11.5px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;box-shadow:0 8px 22px rgba(5,7,14,.52),inset 0 1px 0 rgba(255,255,255,.06);pointer-events:none;user-select:none;box-sizing:border-box;opacity:0;transform:translateY(3px) scale(.985);transition:opacity .11s cubic-bezier(.2,.9,.2,1),transform .11s cubic-bezier(.2,.9,.2,1);--ml-tip-arrow-x:50%;}
#${TOOLTIP_ID}[data-placement="bottom"]{transform:translateY(-3px) scale(.985);}
#${TOOLTIP_ID}[data-open="true"]{opacity:1;transform:translateY(0) scale(1);}
#${TOOLTIP_ID}[data-tone="good"]{border-color:rgba(145,223,203,.42);}
#${TOOLTIP_ID}[data-tone="warn"]{border-color:rgba(233,196,135,.46);}
#${TOOLTIP_ID}[data-tone="danger"]{border-color:rgba(255,167,181,.48);}
#${TOOLTIP_ID}::after{content:"";position:absolute;left:var(--ml-tip-arrow-x);width:7px;height:7px;background:rgba(20,23,38,.98);border-right:1px solid rgba(116,130,174,.48);border-bottom:1px solid rgba(116,130,174,.48);transform:translateX(-50%) rotate(45deg);pointer-events:none;}
#${TOOLTIP_ID}[data-placement="top"]::after{bottom:-4.5px;}
#${TOOLTIP_ID}[data-placement="bottom"]::after{top:-4.5px;transform:translateX(-50%) rotate(225deg);}
#${TOOLTIP_ID}[data-tone="good"]::after{border-color:rgba(145,223,203,.42);}
#${TOOLTIP_ID}[data-tone="warn"]::after{border-color:rgba(233,196,135,.46);}
#${TOOLTIP_ID}[data-tone="danger"]::after{border-color:rgba(255,167,181,.48);}
#${TOOLTIP_ID} .mwi-lab-tip-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}
#${TOOLTIP_ID} .mwi-lab-tip-title{font-size:11.5px;font-weight:700;color:#f3f6ff;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-badge{font-size:10px;font-weight:700;line-height:1.25;padding:1px 5px;border-radius:4px;background:rgba(145,223,203,.14);color:#91dfcb;white-space:nowrap;}
#${TOOLTIP_ID}[data-tone="warn"] .mwi-lab-tip-badge{background:rgba(233,196,135,.15);color:#f3d7a3;}
#${TOOLTIP_ID}[data-tone="danger"] .mwi-lab-tip-badge{background:rgba(255,167,181,.15);color:#ffc2cc;}
#${TOOLTIP_ID} .mwi-lab-tip-rows{display:flex;flex-direction:column;gap:2px;margin-top:4px;padding-top:4px;border-top:1px solid rgba(90,100,140,.28);}
#${TOOLTIP_ID} .mwi-lab-tip-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:10.5px;line-height:1.35;}
#${TOOLTIP_ID} .mwi-lab-tip-row span{color:#9da6be;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-row b{color:#e6ecfa;font-weight:600;text-align:right;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="good"] b{color:#91dfcb;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="warn"] b{color:#f3d7a3;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="danger"] b{color:#ffc2cc;}
#${TOOLTIP_ID} .mwi-lab-tip-note{margin:3px 0 0;font-size:10.5px;line-height:1.38;color:#c7cfe2;white-space:pre-line;overflow-wrap:anywhere;}
#${TOOLTIP_ID} .mwi-lab-tip-plain{font-size:11px;line-height:1.38;color:#e6ecfa;white-space:pre-line;overflow-wrap:anywhere;}
#${TOOLTIP_ID} .mwi-lab-tip-lines{display:flex;flex-direction:column;gap:2px;margin-top:3px;font-size:10.5px;line-height:1.35;color:#c7cfe2;}

/* 房间悬停详情浮窗（#mwi-labyrinth-calc-clear-rate-preview） */
#${PREVIEW_ID}{--ml-surface:#222638;--ml-header:#1c2030;--ml-line:#3d435c;--ml-text:#e8edf7;--ml-muted:#acb6ca;--ml-accent:#8edbc5;--ml-good:#8edbc5;--ml-warn:#edcc8c;--ml-danger:#efa0a8;--ml-chance-good:#b8d88b;--ml-chance-low:#efb58a;position:fixed;z-index:2147483647;display:none;pointer-events:none;width:310px;min-width:0;max-width:calc(100vw - 24px);max-height:calc(100dvh - 16px);overflow:auto;overscroll-behavior:contain;scrollbar-color:var(--ml-field-line) var(--ml-surface);padding:0 12px 10px;border-radius:var(--ml-radius);border:1px solid var(--ml-line);background:var(--ml-surface);font-size:12px;line-height:1.45;}
#${PREVIEW_ID}[data-scrollable="true"]{pointer-events:auto;}
#${PREVIEW_ID}:is([data-layout="skilling"],[data-layout="combat"]){width:320px;padding:0 10px 6px;}
#${PREVIEW_ID} .${PREVIEW_CLS}__title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:14px;font-weight:700;color:var(--ml-text);padding:10px 12px;margin:0 -12px 8px;border-bottom:1px solid var(--ml-line);border-radius:var(--ml-radius) var(--ml-radius) 0 0;background:var(--ml-header);white-space:normal;overflow-wrap:anywhere;}
#${PREVIEW_ID}:is([data-layout="skilling"],[data-layout="combat"]) .${PREVIEW_CLS}__title{position:sticky;top:0;z-index:1;margin:0 -10px;padding:6px 10px;}
#${PREVIEW_ID} .${PREVIEW_CLS}__entered-badge{flex:0 0 auto;padding:1px 6px;border-radius:999px;border:1px solid rgba(251,191,36,.45);background:rgba(251,191,36,.14);color:#fcd34d;font-size:10px;font-weight:600;line-height:1.3;white-space:nowrap;}
#${PREVIEW_ID} .${PREVIEW_CLS}__row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:3px 0;white-space:normal;}
#${PREVIEW_ID}:is([data-layout="skilling"],[data-layout="combat"]) .${PREVIEW_CLS}__row{gap:6px;padding:1px 0;}
#${PREVIEW_ID} .${PREVIEW_CLS}__label{color:var(--ml-muted);flex:1;min-width:0;}
#${PREVIEW_ID} .${PREVIEW_CLS}__value{color:var(--ml-text);font-weight:600;text-align:right;max-width:62%;overflow-wrap:anywhere;}
#${PREVIEW_ID} [data-emphasis="true"] .${PREVIEW_CLS}__value{color:var(--ml-accent);font-size:16px;}
#${PREVIEW_ID} [data-tone="good"] .${PREVIEW_CLS}__value{color:var(--ml-good);}
#${PREVIEW_ID} [data-tone="warn"] .${PREVIEW_CLS}__value{color:var(--ml-warn);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-section{padding:4px 0;border-bottom:1px solid var(--ml-line);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-section:last-child{border-bottom:0;padding-bottom:0;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-section h4{margin:0 0 2px;color:var(--ml-text);font-size:12px;font-weight:600;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary:has(> :only-child){grid-template-columns:1fr;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary .${PREVIEW_CLS}__row{display:flex;flex-direction:column;align-items:flex-start;gap:0;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary .${PREVIEW_CLS}__value{max-width:100%;font-size:17px;font-weight:650;color:var(--ml-text);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-chance-tone="excellent"] .${PREVIEW_CLS}__value{color:var(--ml-good);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-chance-tone="good"] .${PREVIEW_CLS}__value{color:var(--ml-chance-good);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-chance-tone="fair"] .${PREVIEW_CLS}__value{color:var(--ml-warn);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-chance-tone="low"] .${PREVIEW_CLS}__value{color:var(--ml-chance-low);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-chance-tone="poor"] .${PREVIEW_CLS}__value{color:var(--ml-danger);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-experience-tone="good"] .${PREVIEW_CLS}__value{color:var(--ml-good);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-summary [data-experience-tone="warn"] .${PREVIEW_CLS}__value{color:var(--ml-warn);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-life-yield > div{grid-column:2;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-combat-metrics > .mwi-labyrinth-calc-preview-failure{grid-column:1;grid-row:2;font-size:11px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-combat-metrics > .mwi-labyrinth-calc-preview-room-experience{grid-column:2;grid-row:2;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-footer{font-size:11px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-loading{color:var(--ml-muted);font-size:11px;padding:2px 0;}
#${PREVIEW_ID} :is(.mwi-labyrinth-calc-preview-pairs,.mwi-labyrinth-calc-preview-goals){display:grid;grid-template-columns:1fr 1fr;column-gap:12px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrades{display:grid;grid-template-columns:max-content repeat(3,auto);column-gap:8px;overflow-x:auto;pointer-events:auto;}
#${PREVIEW_ID}[data-upgrade-experience="true"] .mwi-labyrinth-calc-preview-upgrades{grid-template-columns:max-content repeat(4,auto);}
#${PREVIEW_ID} :is(.mwi-labyrinth-calc-preview-upgrade,.mwi-labyrinth-calc-preview-upgrade-head){display:grid;grid-column:1/-1;grid-template-columns:subgrid;column-gap:8px;align-items:baseline;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade .${PREVIEW_CLS}__value{max-width:none;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade-head{padding:3px 0;margin-bottom:2px;background:var(--ml-header);color:var(--ml-muted);font-size:10px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade-head > span,
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrades span{white-space:nowrap;overflow-wrap:normal;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade-head > span:not(:first-child),
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-delta{text-align:right;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-requirement{text-align:right;color:var(--ml-muted);overflow-wrap:anywhere;font-size:11px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-delta{color:var(--ml-muted);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-delta[data-direction="up"]{color:var(--ml-good);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-delta[data-direction="down"]{color:var(--ml-danger);}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrades:focus-visible{outline:1px solid var(--ml-accent);outline-offset:-1px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade-experience{text-align:right;font-size:11px;overflow-wrap:anywhere;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-upgrade-experience[data-tone="good"]{color:var(--ml-good);}
#${PREVIEW_ID}[data-layout="combat"] :is(span,.${PREVIEW_CLS}__title){white-space:nowrap;overflow-wrap:normal;}
#${PREVIEW_ID}[data-layout="combat"] .${PREVIEW_CLS}__label{min-width:max-content;}
#${PREVIEW_ID}[data-layout="combat"] .${PREVIEW_CLS}__value{flex-shrink:0;max-width:none;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:12px;width:100%;}
#${PREVIEW_ID}[data-layout="combat"] .mwi-labyrinth-calc-preview-body{grid-template-columns:repeat(2,minmax(max-content,1fr));width:max-content;min-width:100%;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body > .mwi-labyrinth-calc-preview-section{grid-column:1/-1;min-width:0;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body > .mwi-labyrinth-calc-preview-section:has(.mwi-labyrinth-calc-preview-upgrades){contain:inline-size;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body > .mwi-labyrinth-calc-preview-section:not(:has(.mwi-labyrinth-calc-preview-upgrades)),
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body .mwi-labyrinth-calc-preview-group:not(.mwi-labyrinth-calc-preview-upgrades){display:grid;grid-template-columns:subgrid;grid-column:1/-1;column-gap:12px;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body .mwi-labyrinth-calc-preview-weakness,
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body h4,
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body .mwi-labyrinth-calc-preview-summary > :only-child{grid-column:1/-1;}
#${PREVIEW_ID} .mwi-labyrinth-calc-preview-body .mwi-labyrinth-calc-preview-notes > .${PREVIEW_CLS}__row{grid-column:1/-1;}

/* 通用可拖动浮窗（房间日志 / 胜率分布共享） */
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}){position:fixed;z-index:2147483646;padding:0;border:1px solid var(--ml-line);border-radius:var(--ml-radius);background:var(--ml-surface);box-shadow:none;font-size:12px;width:380px;max-width:calc(100vw - 24px);max-height:min(75vh,calc(100dvh - 24px));overflow:auto;overscroll-behavior:contain;scrollbar-color:var(--ml-field-line) var(--ml-surface);pointer-events:auto;user-select:none;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) > div:first-child{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid var(--ml-line);background:var(--ml-header);position:sticky;top:0;z-index:1;cursor:grab;touch-action:none;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID})[data-mwi-lab-dragging="true"] > div:first-child{cursor:grabbing;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) > div:first-child > div:first-child{min-width:0;color:var(--ml-text);font-size:14px;font-weight:650;white-space:normal;overflow:visible;}
.mwi-lab-float__actions{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) button{padding:5px 8px;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) button[class$="__close"]{width:32px;min-width:32px;font-size:18px;line-height:1;padding:0;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) button[class$="__close"]:hover{background:#56323b;color:#ffdce2;border-color:#74414b;}
:is(.mwi-lab-float,#${ROOM_LOG_ID},#${ROOM_DIST_ID}) > div:nth-child(2){padding:10px 12px;max-height:none;overflow:visible;}

#${ROOM_LOG_ID} [class$="__log-list"]{display:flex;flex-direction:column;max-height:none;overflow:visible;gap:0;padding:0;}
#${ROOM_LOG_ID} [class$="__log-item"]{padding:12px 0;margin:0;border:0;border-bottom:1px solid var(--ml-line);border-radius:0;background:none;font-size:12px;line-height:1.5;}
#${ROOM_LOG_ID} [class$="__log-item"]:first-child{padding-top:0;}
#${ROOM_LOG_ID} [class$="__log-item"]:last-child{border-bottom:0;}
#${ROOM_LOG_ID} [class$="__header"]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;font-weight:700;color:var(--ml-text);}
#${ROOM_LOG_ID} [class$="__time"],
#${ROOM_LOG_ID} [class$="__log-meta"]{font-size:11px;color:var(--ml-muted);}
#${ROOM_LOG_ID} [class$="__log-meta"]{margin-bottom:4px;}
#${ROOM_LOG_ID} [class$="__log-incomplete"]{display:inline-flex;align-items:center;border-radius:999px;padding:0 6px;background:rgba(244,124,71,.22);color:#ffba92;font-size:10px;font-weight:700;line-height:1.4;}
#${ROOM_LOG_ID} [class$="__actions"]{display:flex;align-items:center;flex-wrap:wrap;gap:2px;}
#${ROOM_LOG_ID} [class$="__sep"]{opacity:.65;}
#${ROOM_LOG_ID} [class$="__log-action"]{font-weight:700;}
#${ROOM_LOG_ID} [class$="--success"]{color:var(--ml-good);}
#${ROOM_LOG_ID} [class$="--fail"]{color:var(--ml-danger);}
#${ROOM_LOG_ID} [class$="--double"]{color:var(--ml-warn);background:none;-webkit-text-fill-color:currentColor;}
#${ROOM_LOG_ID} [class$="--unknown"]{color:var(--ml-muted);}

#${ROOM_DIST_ID} input{width:64px;}
#${ROOM_DIST_ID} [class$="__distribution-step"]{display:inline-flex;align-items:center;gap:8px;height:auto;min-height:34px;font-size:12px;margin:0 0 10px;}
#${ROOM_DIST_ID} [class$="__meta"]{color:var(--ml-muted);font-size:12px;line-height:1.5;margin:0 0 12px;}
#${ROOM_DIST_ID} [class$="__list"]{display:flex;flex-direction:column;gap:5px;}
#${ROOM_DIST_ID} [class$="__row"]{display:grid;grid-template-columns:78px minmax(0,1fr) 52px;align-items:center;gap:7px;font-size:12px;min-height:24px;}
#${ROOM_DIST_ID} [class$="__row__label"],
#${ROOM_DIST_ID} [class$="__row__value"]{white-space:nowrap;}
#${ROOM_DIST_ID} [class$="__row__value"]{text-align:right;font-weight:700;}
#${ROOM_DIST_ID} [class$="__bar"]{height:8px;overflow:hidden;background:var(--ml-inset);border-radius:2px;}
#${ROOM_DIST_ID} [class$="__bar"] > span{display:block;height:100%;background:var(--ml-action);border-radius:2px;}

/* 代币商店规划浮条与卡片控件 */
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}){position:sticky;bottom:8px;z-index:5;width:fit-content;max-width:100%;margin:12px auto 0;padding:7px 12px;border:1px solid rgba(255,255,255,.12);border-radius:12px;background:rgba(18,21,35,.96);box-shadow:0 8px 24px rgba(0,0,0,.44);font-size:12px;line-height:1.4;color:#edf0fa;font-variant-numeric:tabular-nums;text-align:left;box-sizing:border-box;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) [hidden]{display:none!important;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;min-height:26px;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field{display:inline-flex;align-items:center;gap:6px;color:#96a0bc;font-size:11px;font-weight:500;margin:0;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]{width:78px;height:26px;min-height:0;padding:1px 8px;text-align:right;font-size:12px;font-weight:600;line-height:24px;border:1px solid rgba(255,255,255,.12);border-radius:6px;background:rgba(12,14,24,.72);color:#f3f5fc;box-shadow:inset 0 1px 2px rgba(0,0,0,.35);appearance:textfield;box-sizing:border-box;transition:background-color .15s ease,border-color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]::placeholder{color:#7f8aa8;font-weight:500;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]:hover:not(:disabled){border-color:rgba(255,255,255,.22);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]:focus{outline:none;background:rgba(15,18,30,.92);border-color:rgba(145,223,203,.82);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]::-webkit-inner-spin-button,
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]::-webkit-outer-spin-button{appearance:none;margin:0;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-divider{width:1px;height:14px;background:rgba(255,255,255,.09);flex-shrink:0;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric{display:inline-flex;align-items:baseline;gap:5px;white-space:nowrap;color:#96a0bc;font-size:11px;font-weight:500;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric strong{font-size:14px;font-weight:650;letter-spacing:-.01em;color:#f3f5fc;transition:color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric[data-state="ok"] strong{color:#8ee3cc;text-shadow:0 0 12px rgba(142,227,204,.22);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric[data-state="over"] strong{color:#ff9aa9;text-shadow:0 0 12px rgba(255,154,169,.22);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-end{display:inline-flex;align-items:center;gap:6px;margin-left:auto;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-error{color:#ff9aa9;font-size:11px;font-weight:500;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-link{height:26px;min-height:0;padding:0 10px;border:1px solid rgba(255,255,255,.1);border-radius:999px;background:rgba(255,255,255,.05);color:#b0b9d1;font-size:12px;font-weight:500;line-height:24px;cursor:pointer;transition:background-color .15s ease,color .15s ease,border-color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-link:hover:not(:disabled){color:#f3f5fc;background:rgba(255,255,255,.11);border-color:rgba(255,255,255,.2);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-clear:hover:not(:disabled){color:#ff9aa9;background:rgba(255,154,169,.12);border-color:rgba(255,154,169,.36);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px;padding-top:7px;border-top:1px solid rgba(255,255,255,.07);max-height:98px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.16) transparent;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;height:28px;padding:0 4px 0 10px;border:1px solid rgba(255,255,255,.09);border-radius:999px;background:rgba(255,255,255,.045);font-size:12px;box-sizing:border-box;transition:background-color .15s ease,border-color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-chip:hover{background:rgba(255,255,255,.085);border-color:rgba(145,223,203,.36);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-locate{display:inline-flex;align-items:center;gap:5px;min-width:0;padding:0;border:0;background:transparent;color:#eef1fa;font:inherit;cursor:pointer;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px;font-weight:500;transition:color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-locate:hover .mwi-labyrinth-calc-token-name{color:#91dfcb;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-qty{color:#a8b7e6;font-size:11px;font-weight:500;white-space:nowrap;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-cost{font-size:12px;font-weight:650;color:#8ee3cc;white-space:nowrap;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-chip[data-done="true"] .mwi-labyrinth-calc-token-cost{color:#8c96b2;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-remove{display:grid;place-items:center;width:22px;height:22px;min-height:0;padding:0;border:0;border-radius:999px;background:transparent;color:#8c96b2;cursor:pointer;transition:background-color .15s ease,color .15s ease;}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-remove:hover:not(:disabled){color:#ff9aa9;background:rgba(255,154,169,.16);}
:is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-svg{display:block;width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none;}
.${TOKEN_CTRL_CLS}{position:absolute;top:25px;right:5px;z-index:2;display:inline-flex;align-items:center;height:28px;padding:0;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:rgba(20,23,38,.94);box-shadow:0 2px 6px rgba(0,0,0,.28);box-sizing:border-box;font:12px/1 system-ui,-apple-system,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums;color:#edf0fa;transition:background-color .16s ease,border-color .16s ease;}
.${TOKEN_CTRL_CLS}:hover{background:rgba(26,30,49,.96);border-color:rgba(145,223,203,.54);}
.${TOKEN_CTRL_CLS}[data-planned="true"]{background:linear-gradient(180deg,rgba(31,42,58,.96),rgba(19,24,38,.98));border-color:rgba(145,223,203,.5);}
.${TOKEN_CTRL_CLS}[data-planned="true"]:hover{border-color:rgba(145,223,203,.78);}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-svg{display:block;width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;pointer-events:none;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn{display:grid;place-items:center;width:26px;height:26px;min-width:0;min-height:0;padding:0;margin:0;border:0;border-radius:999px;background:transparent;color:#d6def2;cursor:pointer;box-sizing:border-box;transition:background-color .14s ease,color .14s ease,transform .1s ease;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn:hover:not(:disabled){background:rgba(145,223,203,.18);color:#91dfcb;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn:active:not(:disabled){transform:scale(.88);}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn:disabled{opacity:.32;cursor:default;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn:focus-visible,
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-num:focus-visible{outline:2px solid #91dfcb;outline-offset:-1px;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-num{width:24px;height:26px;min-width:0;min-height:0;padding:0 1px;margin:0;border:0;border-radius:4px;background:transparent;color:#f5f7fd;font:650 12px/26px system-ui,sans-serif;text-align:center;appearance:textfield;box-sizing:border-box;}
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-num::-webkit-inner-spin-button,
.${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-num::-webkit-outer-spin-button{appearance:none;margin:0;}
[data-mwi-labyrinth-token-planned="true"]{box-shadow:inset 0 1px 0 rgba(145,223,203,.24),inset 0 0 24px rgba(145,223,203,.06),0 4px 12px rgba(0,0,0,.22)!important;}
[data-mwi-labyrinth-token-planned="true"]::after{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;background:linear-gradient(135deg,rgba(145,223,203,.72) 0%,rgba(145,223,203,.24) 48%,rgba(145,223,203,.12) 100%);-webkit-mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);-webkit-mask-composite:xor;mask-composite:exclude;pointer-events:none;}
[data-mwi-labyrinth-token-flash="true"]{box-shadow:0 0 0 2px #91dfcb,0 0 18px rgba(145,223,203,.38)!important;}

/* 响应式容器查询与无障碍降动效 */
@container mwi-lab-recommend (min-width:680px){
  #mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 10px;}
}
@container mwi-lab-recommend (max-width:349px){
  .mwi-labyrinth-calc-auto-toolbar{display:grid;grid-template-columns:1fr;gap:5px;}
  .mwi-labyrinth-calc-auto-method{justify-content:space-between;}
  .mwi-labyrinth-calc-auto-target{flex:1;justify-content:space-between;}
  #mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-inputs{grid-template-columns:1fr;gap:6px;}
  #${AUTO_CTRL_ID} .mwi-labyrinth-calc-companion-bar{gap:4px;}
  #${AUTO_CTRL_ID} .mwi-labyrinth-calc-companion-text{flex-basis:100%;}
}
@media(max-width:360px){
  #${PREVIEW_ID} .mwi-labyrinth-calc-preview-life-yield > div{grid-column:1;}
  #${PREVIEW_ID} :is(.mwi-labyrinth-calc-preview-pairs,.mwi-labyrinth-calc-preview-goals){grid-template-columns:1fr;}
}
@media(max-width:600px){
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}){width:100%;bottom:4px;padding:6px 8px;border-radius:10px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-bar{gap:4px 6px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-divider{display:none;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field,
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric{gap:3px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-metric strong{font-size:13px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-field input[type="number"]{width:50px;padding:1px 4px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-link{padding:0 8px;font-size:11px;}
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) .mwi-labyrinth-calc-token-list{max-height:64px;margin-top:5px;padding-top:5px;}
  .${TOKEN_CTRL_CLS}{top:25px;height:30px;}
  .${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-btn{width:28px;height:28px;}
  .${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-svg{width:13px;height:13px;}
  .${TOKEN_CTRL_CLS} .mwi-labyrinth-calc-token-num{height:28px;line-height:28px;font-size:13px;}
}
@media(prefers-reduced-motion:reduce){
  :is(${THEME_ROOTS}) *,
  #${TOOLTIP_ID},
  :is(#${TOKEN_BAR_ID},#${LEGACY_TOKEN_BAR_ID}) *,
  .${TOKEN_CTRL_CLS},
  .${TOKEN_CTRL_CLS} *{transition:none!important;}
}
/* 同屏显示模式：保留 React 原生挂载，仅在地图页同屏呈现房间进度与跳过等级表 */
#${PLANNER_ID} button.mwi-lab-overview-toggle{flex:none;min-height:23px;height:23px;padding:0 6px;line-height:1;font-size:12px;background:#191c2e;border:1px solid #41465f;color:#cbd5e1;white-space:nowrap;}
#${PLANNER_ID} button.mwi-lab-overview-toggle[aria-pressed="true"]{background:#43c4ad;border-color:#43c4ad;color:#10201f;}
${OVERVIEW_ROOT}{position:relative;}
${OVERVIEW_ROOM},${OVERVIEW_SETTINGS}{display:flex!important;box-sizing:border-box;min-height:0;padding:0;flex-direction:column;justify-content:safe center;}
${OVERVIEW_WIDE_ROOM},${OVERVIEW_WIDE} ${OVERVIEW_AUTO_TAB}{position:absolute;top:var(--mwi-overview-top);height:var(--mwi-overview-height);overflow:hidden;}
${OVERVIEW_WIDE_ROOM}{inset-inline:var(--mwi-overview-side);width:auto;pointer-events:none;}
${OVERVIEW_WIDE} ${OVERVIEW_AUTO_TAB}{right:8px;width:18.5rem;}
${OVERVIEW_WIDE} .mwi-labyrinth-map-group:has(> #${PLANNER_ID}){position:relative;}
${OVERVIEW_WIDE} .mwi-labyrinth-map-group::after{content:none!important;}
${OVERVIEW_WIDE} .mwi-labyrinth-map-group > #${PLANNER_ID}{position:absolute!important;left:8px;inset-block:0;height:fit-content;max-height:100%;margin-block:auto;display:flex;flex-direction:column;}
${OVERVIEW_WIDE} .mwi-labyrinth-map-group > #${PLANNER_ID} .mwi-lab-content{min-height:0;overflow:auto;}
${OVERVIEW_ROOM} :is([class*="BattlePanel_infoArea"],[class*="SkillingInstancePanel_infoArea"]){display:none!important;}
${OVERVIEW_ROOM} ${OVERVIEW_BATTLE}{min-height:0;column-gap:var(--mwi-overview-gap,8px);}
${OVERVIEW_ROOM} ${OVERVIEW_BATTLE}::after{display:none;}
${OVERVIEW_ROOM} ${OVERVIEW_BATTLE} > div{pointer-events:auto;scrollbar-width:thin;}
${OVERVIEW_ROOM} :is([class*="SkillingInstancePanel_playerArea"],[class*="SkillingInstancePanel_challengeArea"]){align-items:safe center!important;justify-content:safe center!important;}
${OVERVIEW_ROOM} [class*="SkillingInstancePanel_playerArea"] > div{width:fit-content;min-width:0;height:fit-content;}
${OVERVIEW_SETTINGS} > div[class*="LabyrinthPanel_automationTab"]{min-height:0;max-height:100%;overflow:auto;scrollbar-width:thin;padding:0;}
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_automationContent"]{display:block!important;min-width:0!important;width:100%!important;max-width:18.5rem!important;}
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_automationSection"]{margin:0!important;}
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_automationSection"]:not(:has(> table[class*="LabyrinthPanel_automationTable"])),
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_automationSection"] > :not(table),
${OVERVIEW_SETTINGS} table[class*="LabyrinthPanel_automationTable"] tr > :is(:nth-child(2),:nth-child(n+4)){display:none!important;}
${OVERVIEW_SETTINGS} table[class*="LabyrinthPanel_automationTable"]{width:100%!important;margin:0;}
${OVERVIEW_SETTINGS} table[class*="LabyrinthPanel_automationTable"] :is(th,td){padding:2px 4px!important;font-size:12px;}
${OVERVIEW_SETTINGS} table[class*="LabyrinthPanel_automationTable"] tr > :nth-child(3){width:8.5625rem;text-align:right;}
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_roomLabel"]{font-size:12px!important;}
${OVERVIEW_SETTINGS} [class*="LabyrinthPanel_skipThreshold"]{margin-left:auto;}
${OVERVIEW_COMPACT}{flex-flow:row wrap!important;align-content:flex-start;row-gap:12px;}
${OVERVIEW_COMPACT} > [class*="TabPanel_tabPanel"]:has(> [class*="LabyrinthPanel_labyrinthTab"]){flex:0 0 100%;height:auto;}
${OVERVIEW_COMPACT} ${OVERVIEW_ROOM_TAB},${OVERVIEW_COMPACT} ${OVERVIEW_AUTO_TAB}{flex:1 1 19rem;min-width:0;height:18rem;max-width:100%;}
/* 自动化页容器查询响应式多列排版（零 DOM 搬迁） */
div[class*="LabyrinthPanel_automationTab"]:has(> [class*="LabyrinthPanel_automationContent"] > [class*="LabyrinthPanel_automationSection"] > #${AUTO_CTRL_ID}){container:mwi-lab-automation / inline-size;--ml-setting-label:calc(11 * var(--font-size-base,.875rem));--ml-setting-field:6.25rem;}
@container mwi-lab-automation (width > 0px){
  :is([class*="LabyrinthPanel_settingRow"],[class*="LabyrinthPanel_maxRetryRow"]){column-gap:.5rem!important;}
  :is([class*="LabyrinthPanel_settingRow"],[class*="LabyrinthPanel_maxRetryRow"]) > span:first-child{white-space:nowrap;flex:0 0 var(--ml-setting-label);}
  [class*="LabyrinthPanel_settingRow"] > [class*="Dropdown_dropdown"]{flex:0 0 var(--ml-setting-field);}
  [class*="LabyrinthPanel_settingRow"] > [class*="Dropdown_dropdown"] > *{width:100%;}
}
@container mwi-lab-automation (width < 46rem){
  [class*="LabyrinthPanel_automationContent"]{width:fit-content!important;min-width:min(32rem,100%);max-width:100%!important;}
}
@container mwi-lab-automation (min-width:46rem){
  [class*="LabyrinthPanel_automationContent"]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(4,max-content) auto max-content 1fr;align-items:start;column-gap:clamp(1rem,2cqi,2rem);max-width:58rem!important;}
  [class*="LabyrinthPanel_automationSection"]:has(> #${AUTO_CTRL_ID}){display:contents;}
  [class*="LabyrinthPanel_automationSection"],[class*="LabyrinthPanel_automationSection"]:has(> #${AUTO_CTRL_ID}) > div[class*="LabyrinthPanel_"]{grid-column:1;width:100%;max-width:20rem;justify-self:end;}
  #${AUTO_CTRL_ID}{grid-column:-2;grid-row:1/6;}
  .mwi-labyrinth-calc-prefill-toggle{grid-column:-2;grid-row:6;}
  table.mwi-labyrinth-auto-table{grid-column:1/-1;grid-row:7;justify-self:center;width:32rem!important;margin-top:1rem;}
}
@container mwi-lab-automation (min-width:72rem){
  [class*="LabyrinthPanel_automationContent"]{grid-template-columns:minmax(0,1fr) min-content minmax(0,1fr);max-width:none!important;column-gap:0;}
  [class*="LabyrinthPanel_automationSection"],[class*="LabyrinthPanel_automationSection"]:has(> #${AUTO_CTRL_ID}) > div[class*="LabyrinthPanel_"]{justify-self:center;width:calc(var(--ml-setting-label) + .5rem + var(--ml-setting-field));}
  #${AUTO_CTRL_ID},.mwi-labyrinth-calc-prefill-toggle{justify-self:center;width:min(28rem,100% - 1.5rem);}
  table.mwi-labyrinth-auto-table{grid-column:2;grid-row:1/-1;margin-top:0;}
}
/* 迷宫经验统计弹窗与主界面悬浮投屏 */
#${CONTROL_ID}:has(>.mwi-xp-button){grid-template-columns:minmax(0,.75fr) repeat(2,minmax(0,1fr));}
#${PLANNER_ID} button.mwi-xp-button,button#mwi-labyrinth-calc-xp-history{font-family:inherit;font-size:12px;font-weight:600;white-space:nowrap;background:#24283f;color:#a2eedf;border:1px solid #39565f;border-radius:6px;min-width:0;height:28px;min-height:28px;padding:0 4px;cursor:pointer;}
button#mwi-labyrinth-calc-xp-history{padding:0 10px;margin-inline-start:6px;align-self:center;}
#${PLANNER_ID} button.mwi-xp-button:hover,button#mwi-labyrinth-calc-xp-history:hover{background:#2b484e;}
#mwi-labyrinth-calc-xp{--line:#393f55;--mint:#75e0cb;--blue:#a9c4ff;--dim:#b0bbd2;--surface:#1c2030;color-scheme:dark;box-sizing:border-box;position:fixed;inset:0;margin:auto;width:min(804px,96vw);max-width:96vw;max-height:92vh;max-height:92dvh;background:#151824;color:#ecf1ff;border:1px solid #48506c;box-shadow:0 14px 64px #07081399;border-radius:12px;padding:0;overflow:hidden;font:13px/1.45 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;text-align:left;}
#mwi-labyrinth-calc-xp[open]{display:flex;flex-direction:column;z-index:2147483600;height:fit-content;pointer-events:none;}
#mwi-labyrinth-calc-xp :is(.xp-bar,.xp-confirm,.xp-scroll.xp-overflow){pointer-events:auto;}
#mwi-labyrinth-calc-xp[data-moved]{margin:0;right:auto;bottom:auto;}
#mwi-labyrinth-calc-xp :is(.xp-bar,.xp-summary){display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:12px 16px;}
#mwi-labyrinth-calc-xp .xp-bar{background:#24293e;border-bottom:1px solid var(--line);cursor:grab;user-select:none;touch-action:none;}
#mwi-labyrinth-calc-xp .xp-bar:active{cursor:grabbing;}
#mwi-labyrinth-calc-xp h2{display:flex;align-items:center;gap:7px;font:700 17px/1.4 system-ui;margin:0;color:#f4f6ff;white-space:nowrap;}
#mwi-labyrinth-calc-xp h2:focus{outline:none;}
#mwi-labyrinth-calc-xp h2::before{content:"";width:10px;height:15px;background:radial-gradient(circle,#99a6c3 1px,transparent 1.5px) 0 0/5px 5px;}
#mwi-labyrinth-calc-xp .xp-pickers{display:flex;gap:8px;margin-inline-start:auto;min-width:0;}
#mwi-labyrinth-calc-xp select,#mwi-labyrinth-calc-xp button{display:block;max-width:100%;min-width:0;min-height:29px;height:29px;padding:2px 8px;border:1px solid #48516d;background:#171a28;color:#e9eeff;font:inherit;cursor:pointer;border-radius:5px;}
#mwi-labyrinth-calc-xp .xp-close{width:30px;font-size:19px;padding:0;line-height:1;}
#mwi-labyrinth-calc-xp button:hover{background:#353d59;}
#mwi-labyrinth-calc-xp .xp-danger{color:#ffb5b5;border-color:#794657;background:#362534;font-size:12px;white-space:nowrap;}
#mwi-labyrinth-calc-xp .xp-danger:hover{background:#623348;color:white;}
#mwi-labyrinth-calc-xp .xp-cast-toggle{font-size:12px;color:#90e5d8;border-color:#437572;background:#1c333a;white-space:nowrap;}
#mwi-labyrinth-calc-xp .xp-cast-toggle:hover{background:#284b50;}
#mwi-labyrinth-calc-xp .xp-cast-toggle[aria-pressed="true"]{color:#0c2524;background:#75e0cb;border-color:#75e0cb;}
[class*="LabyrinthPanel_gridContainer"]:has(> #mwi-labyrinth-calc-xp-cast){position:relative;}
[class*="LabyrinthPanel_gridContainer"]:has(> #mwi-labyrinth-calc-xp-cast) > div[class*="LabyrinthPanel_roomGrid"]{margin-top:var(--mwi-xp-gap,0px)!important;}
#mwi-labyrinth-calc-xp-cast{position:absolute;z-index:4;top:0;left:50%;transform:translate(-50%,-100%);pointer-events:none;user-select:none;container-type:inline-size;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));box-sizing:border-box;width:min(386px,calc(100% - 12px));border:1px solid #414960;border-radius:8px;background:#1b2030;padding:9px 0;text-align:center;font:500 12px/1.4 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;color:#bac6de;}
#mwi-labyrinth-calc-xp-cast > div+div{border-left:1px solid #394156;}
#mwi-labyrinth-calc-xp-cast strong{display:block;font-size:clamp(12px,4.45cqi,17px);line-height:1.4;color:#ffd084;white-space:nowrap;}
#mwi-labyrinth-calc-xp-cast > div:first-child strong{color:#75e0cb;}
#mwi-labyrinth-calc-xp .xp-confirm:not([hidden]){display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 14px;background:#2b202e;color:#ffd6d6;font-size:12px;border-bottom:1px solid var(--line);}
#mwi-labyrinth-calc-xp .xp-confirm span{flex:1 1 260px;}
#mwi-labyrinth-calc-xp .xp-summary{gap:4px 12px;font-size:12px;color:var(--dim);}
#mwi-labyrinth-calc-xp .xp-summary strong{font-size:14px;color:var(--mint);}
#mwi-labyrinth-calc-xp .xp-times{margin-inline-start:auto;}
#mwi-labyrinth-calc-xp .xp-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;}
#mwi-labyrinth-calc-xp table{border-spacing:0;border-collapse:separate;width:100%;min-width:655px;table-layout:fixed;background:#181c29;color:inherit;margin:0;font-size:12px;line-height:1.3;}
#mwi-labyrinth-calc-xp :is(th,td){padding:5px 10px;white-space:nowrap;text-align:right;border:0;}
#mwi-labyrinth-calc-xp :is(th,td):first-child{position:sticky;left:0;text-align:left;padding-left:16px;background:inherit;}
#mwi-labyrinth-calc-xp thead{position:sticky;top:0;z-index:2;}
#mwi-labyrinth-calc-xp thead tr{background:#262c41;}
#mwi-labyrinth-calc-xp thead tr:first-child th{padding-top:8px;padding-bottom:2px;font-size:13px;}
#mwi-labyrinth-calc-xp thead th[colspan]{text-align:center;}
#mwi-labyrinth-calc-xp thead tr:nth-child(2){font-size:11px;color:var(--dim);}
#mwi-labyrinth-calc-xp tr>:nth-child(2n),#mwi-labyrinth-calc-xp tr:first-child>th[colspan]{border-left:1px solid var(--line);}
#mwi-labyrinth-calc-xp thead tr.xp-total{background:#212c39;font-size:13px;font-weight:700;}
#mwi-labyrinth-calc-xp .xp-total>*{padding-block:8px;}
#mwi-labyrinth-calc-xp tbody tr{background:#181c29;}
#mwi-labyrinth-calc-xp tbody tr:nth-child(even){background:var(--surface);}
#mwi-labyrinth-calc-xp tbody tr:hover{background:#2a3046;}
#mwi-labyrinth-calc-xp tbody th{font-weight:500;}
#mwi-labyrinth-calc-xp tbody tr:nth-child(11)>*{border-top:2px solid var(--line);}
#mwi-labyrinth-calc-xp :is(.xp-total>:nth-child(2),.xp-total>:nth-child(3),thead tr:first-child>:nth-child(2)){color:var(--mint);}
#mwi-labyrinth-calc-xp :is(.xp-total>:nth-child(4),.xp-total>:nth-child(5),thead tr:first-child>:nth-child(3)){color:var(--blue);}
#mwi-labyrinth-calc-xp thead tr:first-child>:nth-child(4){color:#ffd084;}
#mwi-labyrinth-calc-xp td.xp-muted{color:#808ca9;}
#mwi-labyrinth-calc-xp tbody tr.xp-active{background:#302c30;}
#mwi-labyrinth-calc-xp tbody tr.xp-active th{box-shadow:inset 3px 0 #ffd084;color:#ffd084;font-weight:700;}
#mwi-labyrinth-calc-xp tbody tr.xp-active td:nth-last-child(-n+2){color:#ffd084;background:#41342a;font-weight:700;}
#mwi-labyrinth-calc-xp .xp-foot{padding:9px 16px;border-top:1px solid var(--line);font-size:11px;color:var(--dim);}
#mwi-labyrinth-calc-xp .xp-note{color:#ffd084;}
@media(max-width:794px){
  #mwi-labyrinth-calc-xp .xp-bar{gap:6px;padding:9px;}
  #mwi-labyrinth-calc-xp .xp-pickers{order:2;width:100%;}
  #mwi-labyrinth-calc-xp h2{font-size:15px;}
  #mwi-labyrinth-calc-xp .xp-runs{flex:1;}
  #mwi-labyrinth-calc-xp .xp-close{margin-inline-start:auto;}
  #mwi-labyrinth-calc-xp .xp-times{margin-inline-start:0;}
}
@media(max-width:500px){
  #mwi-labyrinth-calc-xp-cast{font-size:11px;padding:6px 0;}
  #mwi-labyrinth-calc-xp-cast strong{font-size:clamp(12px,5cqi,14px);}
}
@media(max-width:462px){
  #mwi-labyrinth-calc-xp .xp-cast-toggle{order:1;width:100%;}
}
/* 移动端折叠控件与小屏格子胜率徽章自适应 */
button.mwi-lab-mobile-fold{display:none!important;}
@media ${PHONE_MEDIA}{
  ${OVERVIEW_COMPACT} > [class*="TabPanel_tabPanel"]:has(> [class*="LabyrinthPanel_labyrinthTab"]),
  ${OVERVIEW_COMPACT} > [class*="TabPanel_tabPanel"] > [class*="LabyrinthPanel_labyrinthTab"]{display:contents!important;}
  ${OVERVIEW_COMPACT} [class*="LabyrinthPanel_labyrinthTab"] > [class*="LabyrinthPanel_activeRun"]{flex:0 0 100%;min-width:0;}
  ${OVERVIEW_COMPACT}{row-gap:6px;}
  ${OVERVIEW_COMPACT} ${OVERVIEW_AUTO_TAB}{order:1;flex:0 0 100%;height:auto;margin-top:6px;align-items:center;}
  ${OVERVIEW_COMPACT} ${OVERVIEW_AUTO_TAB} > button.mwi-lab-mobile-fold{display:flex!important;align-items:center;justify-content:space-between;flex:none;box-sizing:border-box;width:min(18.5rem,100%);height:34px;padding:0 12px 0 8px;font-size:12px;font-weight:650;border:1px solid var(--ml-line);border-radius:4px;background:var(--ml-surface);color:var(--ml-text);cursor:pointer;}
  ${OVERVIEW_COMPACT} ${OVERVIEW_AUTO_TAB} > div[class*="LabyrinthPanel_automationTab"]{width:min(100%,calc(18.5rem + 12px));max-height:18rem;}
  ${OVERVIEW_COMPACT} ${OVERVIEW_AUTO_TAB} > button.mwi-lab-mobile-fold[aria-expanded="false"] ~ div[class*="LabyrinthPanel_automationTab"]{display:none!important;}
  ${OVERVIEW_COMPACT} ${OVERVIEW_ROOM_TAB}{order:2;flex:0 0 100%;height:auto;}
  ${OVERVIEW_COMPACT} [class*="LabyrinthPanel_labyrinthTab"] > [class*="LabyrinthPanel_bottomArea"]{order:3;flex:0 0 100%;min-width:0;margin-top:0;}
  button.mwi-lab-mobile-fold::after{content:"";width:6px;height:6px;flex:none;border:solid currentColor;border-width:0 2px 2px 0;transform:translateY(-2px) rotate(45deg);}
  button.mwi-lab-mobile-fold[aria-expanded="true"]::after{transform:translateY(2px) rotate(225deg);}
  #${AUTO_CTRL_ID} .mwi-labyrinth-calc-auto-budget{flex-basis:100%;margin-inline-start:0;justify-content:flex-start;}
  #mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-heading{column-gap:0;}
  #mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-heading > h4:has(+ .mwi-lab-mobile-fold){display:none;}
  #mwi-labyrinth-calc-experience-goals button.mwi-lab-mobile-fold{display:inline-flex!important;flex:1 0 auto;align-items:center;justify-content:flex-start;gap:8px;padding:0 8px 0 0;height:40px;border:0;background:transparent;color:var(--ml-text);font-weight:650;cursor:pointer;}
  #mwi-labyrinth-calc-experience-goals:has(.mwi-lab-mobile-fold[aria-expanded="false"]) :is(.mwi-labyrinth-calc-experience-tools,.mwi-labyrinth-calc-experience-inputs){display:none!important;}
  .${BADGE_CLS}{container-type:inline-size;justify-content:center!important;padding:0!important;font-size:min(9px,27cqi)!important;gap:0!important;}
  .${BADGE_CLS} > span{font-size:min(8px,25cqi)!important;transform:scaleX(.75);transform-origin:center;}
}
`;

const THEME_READY_FLAG = "1";
const mountedThemeStyles = new WeakMap();

export function ensureThemeStyle(doc = globalThis.document) {
  if (!doc || typeof doc.createElement !== "function") return null;
  const cached = mountedThemeStyles.get(doc);
  if (cached && cached.isConnected && cached.dataset?.mwiThemeReady === THEME_READY_FLAG) {
    return cached;
  }
  const host = doc.head || doc.documentElement;
  if (!host) return null;
  let style = doc.getElementById?.(THEME_STYLE_ID) || null;
  if (!style) {
    style = doc.createElement("style");
    style.id = THEME_STYLE_ID;
    style.textContent = THEME_CSS;
    if (style.dataset) style.dataset.mwiThemeReady = THEME_READY_FLAG;
    host.append(style);
  } else if (style.dataset?.mwiThemeReady !== THEME_READY_FLAG) {
    style.textContent = THEME_CSS;
    if (style.dataset) style.dataset.mwiThemeReady = THEME_READY_FLAG;
  }
  mountedThemeStyles.set(doc, style);
  return style;
}

export function removeThemeStyle(doc = globalThis.document) {
  if (doc) mountedThemeStyles.delete(doc);
  doc?.getElementById?.(THEME_STYLE_ID)?.remove?.();
}
