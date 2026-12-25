// 迷宫助手统一常量与简体中文文案配置

export const ROOM_DURATION_SECONDS = 120;
export const ROOM_ENTRY_SECONDS = 1;
export const BASE_ACTION_SECONDS = 10;
export const BASE_ENHANCING_ACTION_SECONDS = 8;

export const LABYRINTH_COMBAT_ROOM_TYPE = "/labyrinth_room_types/combat";
export const LABYRINTH_SKILLING_ROOM_TYPE = "/labyrinth_room_types/skilling";
export const LABYRINTH_TREASURE_ROOM_TYPE = "/labyrinth_room_types/treasure";
export const LABYRINTH_DESCEND_ROOM_TYPE = "/labyrinth_room_types/descend";

export const DEFAULT_COMBAT_SIM_SEED = 88421001;
export const DEFAULT_COMBAT_SIM_TRIALS = 2500;
export const DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS = 2500;
export const HOVER_UPGRADE_COMBAT_SIM_TRIALS = 1000;
export const MIN_COMBAT_SIM_TRIALS = 1;
export const MAX_COMBAT_SIM_TRIALS = 3000;
export const COMBAT_ONE_SECOND_NS = 1e9;
export const COMBAT_SLOT_COUNT = 5;
export const COMBAT_MIN_ROOM_LEVEL = 20;
export const COMBAT_MODEL_SIGNATURE = "mwi-labyrinth-unified-v2";
export const COMBAT_UPGRADE_ON_HOVER = true;

export const DEFAULT_AUTOMATION_TARGET_WIN_RATE = 70;
export const DEFAULT_AUTOMATION_TARGET_SECONDS = 300;
export const MAX_AUTOMATION_TARGET_SECONDS = 100000;
export const AUTOMATION_RECOMMEND_MIN_DELTA = -300;
export const AUTOMATION_RECOMMEND_MAX_DELTA = 300;
export const AUTOMATION_RECOMMEND_COMBAT_TRIALS = Math.max(
  MIN_COMBAT_SIM_TRIALS,
  Math.min(MAX_COMBAT_SIM_TRIALS, Math.floor(3600 / ROOM_DURATION_SECONDS))
);
export const AUTOMATION_RECOMMEND_ACCEPTABLE_DIFF = 0.005;
export const AUTOMATION_ESTIMATE_DEFAULT_SKIP_THRESHOLD = 100;

export const RESTART_OPERATION_DELAY_SECONDS = 2;
export const ROOM_LOG_MAX_SESSIONS = 30;
export const ROOM_LOG_ACTION_OUTCOME_SUCCESS = "success";
export const ROOM_LOG_ACTION_OUTCOME_FAIL = "fail";
export const ROOM_LOG_ACTION_OUTCOME_DOUBLE = "double";
export const ROOM_LOG_ACTION_OUTCOME_UNKNOWN = "unknown";

export const ROOM_DISTRIBUTION_DEFAULT_STEP = 25;
export const ROOM_DISTRIBUTION_MIN_STEP = 5;
export const ROOM_DISTRIBUTION_MAX_STEP = 100;
export const ROOM_DISTRIBUTION_LEVEL_SPAN = 20;

export const LABYRINTH_STAT_UPGRADE_MAX_LEVEL = 12;
export const LABYRINTH_UPGRADE_STEP_RATIO = 0.01;
export const LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO = 0.005;
export const SPECIAL_TALISMAN_MODIFIER_GROUP_HRID = "/talisman_modifier_groups/special";

export const LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED = "/labyrinth_upgrades/skill_action_speed";
export const LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY = "/labyrinth_upgrades/skilling_efficiency";
export const LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS = "/labyrinth_upgrades/skilling_success";
export const LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS = "/labyrinth_upgrades/skilling_double_progress";
export const LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE = "/labyrinth_upgrades/combat_damage";
export const LABYRINTH_UPGRADE_KEY_ATTACK_SPEED = "/labyrinth_upgrades/attack_speed";
export const LABYRINTH_UPGRADE_KEY_CAST_SPEED = "/labyrinth_upgrades/cast_speed";
export const LABYRINTH_UPGRADE_KEY_CRITICAL_RATE = "/labyrinth_upgrades/critical_rate";
export const LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE = "/labyrinth_upgrades/labyrinth_experience";

export const LABYRINTH_UPGRADE_KEYS = Object.freeze([
  LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED,
  LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY,
  LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS,
  LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS,
  LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE,
  LABYRINTH_UPGRADE_KEY_ATTACK_SPEED,
  LABYRINTH_UPGRADE_KEY_CAST_SPEED,
  LABYRINTH_UPGRADE_KEY_CRITICAL_RATE,
  LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE
]);

export const COMBAT_STAT_UPGRADES = Object.freeze([
  Object.freeze({
    key: LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE,
    buff: "/buff_uniques/labyrinth_upgrade_combat_damage",
    zh: "战斗伤害"
  }),
  Object.freeze({
    key: LABYRINTH_UPGRADE_KEY_ATTACK_SPEED,
    buff: "/buff_uniques/labyrinth_upgrade_attack_speed",
    zh: "攻击速度"
  }),
  Object.freeze({
    key: LABYRINTH_UPGRADE_KEY_CAST_SPEED,
    buff: "/buff_uniques/labyrinth_upgrade_cast_speed",
    zh: "施法速度"
  }),
  Object.freeze({
    key: LABYRINTH_UPGRADE_KEY_CRITICAL_RATE,
    buff: "/buff_uniques/labyrinth_upgrade_critical_rate",
    zh: "暴击率"
  })
]);

export const SIMULATOR_SUPPORTED_EQUIPMENT_TYPES = new Set([
  "/equipment_types/head",
  "/equipment_types/body",
  "/equipment_types/legs",
  "/equipment_types/feet",
  "/equipment_types/hands",
  "/equipment_types/main_hand",
  "/equipment_types/two_hand",
  "/equipment_types/off_hand",
  "/equipment_types/pouch",
  "/equipment_types/back",
  "/equipment_types/neck",
  "/equipment_types/earrings",
  "/equipment_types/ring",
  "/equipment_types/charm",
  "/equipment_types/belt"
]);

export const LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES = Object.freeze([
  { key: "milking", skillHrid: "/skills/milking" },
  { key: "foraging", skillHrid: "/skills/foraging" },
  { key: "woodcutting", skillHrid: "/skills/woodcutting" },
  { key: "cheesesmithing", skillHrid: "/skills/cheesesmithing" },
  { key: "crafting", skillHrid: "/skills/crafting" },
  { key: "tailoring", skillHrid: "/skills/tailoring" },
  { key: "cooking", skillHrid: "/skills/cooking" },
  { key: "brewing", skillHrid: "/skills/brewing" },
  { key: "alchemy", skillHrid: "/skills/alchemy" },
  { key: "enhancing", skillHrid: "/skills/enhancing" }
]);

export const LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES = Object.freeze([
  { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer" },
  { key: "pyre_hunter", monsterHrid: "/monsters/pyre_hunter" },
  { key: "frost_sniper", monsterHrid: "/monsters/frost_sniper" },
  { key: "siren", monsterHrid: "/monsters/siren" },
  { key: "salamander", monsterHrid: "/monsters/salamander" },
  { key: "dryad", monsterHrid: "/monsters/dryad" },
  { key: "giant_scorpion", monsterHrid: "/monsters/giant_scorpion" },
  { key: "giant_mantis", monsterHrid: "/monsters/giant_mantis" },
  { key: "cyclops", monsterHrid: "/monsters/cyclops" },
  { key: "mimic", monsterHrid: "/monsters/mimic" }
]);

export const LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY = Object.freeze({
  milking: "挤奶",
  foraging: "采摘",
  woodcutting: "伐木",
  cheesesmithing: "奶酪锻造",
  crafting: "制作",
  tailoring: "缝纫",
  cooking: "烹饪",
  brewing: "冲泡",
  alchemy: "炼金",
  enhancing: "强化"
});

export const LABYRINTH_MONSTER_NAME_ZH_MAP = Object.freeze({
  "/monsters/shadow_archer": "暗影弓手",
  "/monsters/pyre_hunter": "火焰猎手",
  "/monsters/frost_sniper": "霜冻狙击手",
  "/monsters/siren": "海妖",
  "/monsters/salamander": "火蜥蜴",
  "/monsters/dryad": "树精",
  "/monsters/giant_scorpion": "巨蝎",
  "/monsters/giant_mantis": "巨螳螂",
  "/monsters/cyclops": "独眼巨人",
  "/monsters/mimic": "宝箱怪"
});

export const LABYRINTH_MONSTER_NAME_ZH_BY_TAIL = Object.freeze({
  shadow_archer: "暗影弓手",
  pyre_hunter: "火焰猎手",
  frost_sniper: "霜冻狙击手",
  siren: "海妖",
  salamander: "火蜥蜴",
  dryad: "树精",
  giant_scorpion: "巨蝎",
  giant_mantis: "巨螳螂",
  cyclops: "独眼巨人",
  mimic: "宝箱怪"
});

export const LABYRINTH_ABILITY_NAME_ZH_MAP = Object.freeze({
  "/abilities/critical_aura": "暴击光环",
  "/abilities/elusiveness": "闪避",
  "/abilities/rain_of_arrows": "箭雨",
  "/abilities/penetrating_shot": "贯穿射击",
  "/abilities/steady_shot": "稳定射击",
  "/abilities/precision": "精确",
  "/abilities/flame_arrow": "烈焰箭",
  "/abilities/silencing_shot": "沉默之箭",
  "/abilities/aqua_arrow": "流水箭",
  "/abilities/quick_shot": "快速射击",
  "/abilities/mystic_aura": "元素光环",
  "/abilities/elemental_affinity": "元素增幅",
  "/abilities/frost_surge": "冰霜爆裂",
  "/abilities/mana_spring": "法力喷泉",
  "/abilities/water_strike": "流水冲击",
  "/abilities/firestorm": "火焰风暴",
  "/abilities/smoke_burst": "烟爆灭影",
  "/abilities/fireball": "火球",
  "/abilities/guardian_aura": "守护光环",
  "/abilities/toxic_pollen": "剧毒粉尘",
  "/abilities/natures_veil": "自然菌幕",
  "/abilities/life_drain": "生命吸取",
  "/abilities/entangle": "缠绕",
  "/abilities/fierce_aura": "物理光环",
  "/abilities/berserk": "狂暴",
  "/abilities/impale": "透骨之刺",
  "/abilities/puncture": "破甲之刺",
  "/abilities/penetrating_strike": "贯心之刺",
  "/abilities/cleave": "分裂斩",
  "/abilities/maim": "血刃斩",
  "/abilities/crippling_slash": "致残斩",
  "/abilities/toughness": "坚韧",
  "/abilities/sweep": "重扫",
  "/abilities/stunning_blow": "重锤",
  "/abilities/fracturing_impact": "碎裂冲击",
  "/abilities/speed_aura": "速度光环",
  "/abilities/frenzy": "狂速"
});

export const COMBAT_SKILL_HRID_BY_KEY = Object.freeze({
  stamina: "/skills/stamina",
  intelligence: "/skills/intelligence",
  attack: "/skills/attack",
  melee: "/skills/melee",
  defense: "/skills/defense",
  ranged: "/skills/ranged",
  magic: "/skills/magic"
});

export const COMBAT_LEVEL_SKILL_HRID = "/skills/combat";

// 存储键统一前缀
export const STORAGE_KEYS = Object.freeze({
  AUTO_TARGET_WIN_RATE: "mwi-labyrinth:calculator:auto_target_win_rate",
  AUTO_TARGET_SECONDS: "mwi-labyrinth:calculator:auto_target_seconds",
  UPGRADE_LEVELS: "mwi-labyrinth:calculator:upgrades:v1",
  ROOM_LOG: "mwi-labyrinth:calculator:skilling_room_logs_v1",
  ROOM_LOG_POSITION: "mwi-labyrinth:calculator:skilling_room_logs_position_v1",
  ROOM_DISTRIBUTION_POSITION: "mwi-labyrinth:calculator:room_distribution_position_v1",
  ROOM_RESULTS: "mwi-labyrinth:calculator:room-results:v1",
  RECOMMENDATION_RESULTS: "mwi-labyrinth:calculator:recommendation-results:v1",
  EXPERIENCE_TARGETS: "mwi-labyrinth:calculator:experience-targets:v1",
  RECOMMENDATION_PREFILL: "mwi-labyrinth:recommendation-prefill:v1",
  COMBAT_CONCURRENCY: "mwi-labyrinth:combat-concurrency:v1",
  ROUTE_DISPLAY: "mwi-labyrinth:route-display:v2",
  BEACON_COUNT: "mwi-labyrinth:beacon-count:v1",
  PANEL_LAYOUT: "mwi-labyrinth:panel-layout:v1",
  ANNOTATIONS: "mwi-labyrinth:annotations:v1",
  COMPANION_HOST_PREF: "mwi-labyrinth:companion-host:v1"
});

// DOM ID 与类名常量
export const DOM_IDS = Object.freeze({
  THEME_STYLE: "mwi-labyrinth-theme-style",
  PLANNER_PANEL: "mwi-labyrinth-planner",
  CALC_DOCK: "mwi-labyrinth-calc-dock",
  CONTROL: "mwi-labyrinth-calc-clear-rate-control",
  LIVE_ACTION_RATE: "mwi-labyrinth-calc-live-action-rate",
  QUICK_RESTART_HEADER: "mwi-labyrinth-calc-quick-restart-header",
  PREVIEW_TOOLTIP: "mwi-labyrinth-calc-clear-rate-preview",
  ROOM_LOG_FLOAT: "mwi-labyrinth-calc-room-log-floating",
  ROOM_DISTRIBUTION_FLOAT: "mwi-labyrinth-calc-room-distribution-floating",
  AUTO_ESTIMATE_CONTROL: "mwi-labyrinth-calc-auto-estimate-control",
  TOKEN_BAR: "mwi-labyrinth-token-bar"
});

export const DOM_CLASSES = Object.freeze({
  BADGE: "mwi-labyrinth-calc-clear-rate-badge",
  CONTROL: "mwi-labyrinth-calc-clear-rate-control",
  LIVE_ACTION_RATE: "mwi-labyrinth-calc-live-action-rate",
  PREVIEW_TOOLTIP: "mwi-labyrinth-calc-clear-rate-preview",
  AUTO_ESTIMATE_CONTROL: "mwi-labyrinth-calc-auto-estimate-control",
  AUTO_MAX_FLOOR_HEADER: "mwi-labyrinth-calc-auto-floor-header",
  AUTO_MAX_FLOOR_CELL: "mwi-labyrinth-calc-auto-floor-cell",
  AUTO_ESTIMATE_HEADER: "mwi-labyrinth-calc-auto-estimate-header",
  AUTO_ESTIMATE_CELL: "mwi-labyrinth-calc-auto-estimate-cell",
  AUTO_ESTIMATE_CHANCE: "mwi-labyrinth-calc-auto-estimate-cell__chance",
  AUTO_ESTIMATE_ETA: "mwi-labyrinth-calc-auto-estimate-cell__eta",
  AUTO_ESTIMATE_ETA_DANGER: "mwi-labyrinth-calc-auto-estimate-cell__eta--danger",
  AUTO_RECOMMEND_HEADER: "mwi-labyrinth-calc-auto-recommend-header",
  AUTO_RECOMMEND_CELL: "mwi-labyrinth-calc-auto-recommend-cell",
  ROOM_LOG_FLOAT: "mwi-labyrinth-calc-room-log-floating",
  ROOM_DISTRIBUTION_FLOAT: "mwi-labyrinth-calc-room-distribution-floating"
});

export const ETA_INFINITE_TEXT = "∞";
export const PANEL_REFRESH_POLL_MS = 1000;
export const PANEL_REFRESH_DEBOUNCE_MS = 120;
export const AUTO_RECALC_DEBOUNCE_MS = 600;
export const SIMULATOR_BRIDGE_SOURCE = "mwi-labyrinth-calc-clear-rate-overlay";
export const SIMULATOR_BRIDGE_VERSION = 1;

export const UI_TEXT = Object.freeze({
  pending: "待计算",
  tokenExpected: "代币期望",
  experiencePerAction: "每次经验",
  experiencePerRoom: "每场经验",
  experiencePerHour: "每小时经验",
  skillingBoxExpected: "生活紫盒期望",
  combatBoxExpected: "战斗紫盒期望",
  refiningChestExpected: "精炼宝箱期望",
  skillingRoomPreview: "生活试炼",
  combatRoomPreview: "战斗房间",
  treasureRoomPreview: "宝箱房间预览",
  floorExitPreview: "楼层出口预览",
  floorRewardPreviewFmt: "第 {floor} 层通关奖励",
  roomPreview: "房间预览",
  unknown: "未知",
  failureDefense: "防御不足",
  failureDamage: "伤害不足",
  targetEnhancement: "目标强化",
  successRate: "成功率",
  challengeSuccess: "挑战成功率加成",
  doubleProgress: "双倍进度",
  challengeDouble: "挑战双倍进度加成",
  twoMinuteActions: "2分钟次数",
  actionDuration: "单次时长",
  needSpeedForOneMoreAction: "多1次行动需速度",
  workPower: "工作能力",
  needEfficiencyForOneLessProgress: "减1次进度需效率",
  nextLevelClearChance: "等级",
  efficiencyTierClearChance: "效率",
  speedTierClearChance: "速度",
  nextSkillingSuccessClearChance: "专业成功率",
  nextSkillingDoubleProgressClearChance: "专业双倍进度",
  alreadyOptimal: "已最优",
  operation: "操作",
  rightClickOpenSimulator: "右键优化这间房的配装",
  failureReason: "失败原因",
  automationPreview: "自动化预览",
  status: "状态",
  level: "等级",
  maxFloor: "最高层",
  chanceEta: "胜率/耗时",
  targetWinRate: "胜率 %",
  recommendDelta: "按胜率推荐",
  recommendBySeconds: "按耗时推荐",
  targetSeconds: "耗时 秒",
  targetSecondsHint: "预计通关耗时上限（秒，含失败场次）",
  recommendSettingLevel: "推荐等级",
  skipLevel: "跳过等级",
  skipLevelLong: "跳过如果高出等级",
  combatTrials: "战斗场数",
  calcChance: "计算胜率",
  calculating: "计算中...",
  calcMaze: "计算迷宫",
  automationListNotFound: "请先打开迷宫自动化页",
  noCalculableRooms: "无可计算房间",
  missingClientData: "缺少客户端数据",
  preparing: "准备中...",
  calculatingProgressFmt: "计算中 {current}/{total}",
  skipRoom: "跳过",
  calcFailed: "计算失败",
  calcDone: "计算完成",
  roomLog: "日志",
  roomLogTitleFmt: "房间日志",
  roomLogEmpty: "完成房间挑战后显示记录",
  roomLogIncomplete: "不完整",
  roomLogModeSkilling: "技能",
  roomLogModeEnhancing: "强化",
  roomLogModeCombat: "战斗",
  roomLogActionGap: "行动记录缺失",
  roomLogRateFmt: "成功率 {success}% / 双倍 {double}%",
  roomLogWorkFmt: "工作能力 {value}",
  roomLogExpFmt: "经验 {value}",
  roomLogExpUnknown: "未记录",
  roomLogProgressFmt: "进度 {current}% / {target}%",
  roomLogEnhFmt: "强化 +{current}/+{target}",
  roomLogDurationFmt: "{seconds} 秒",
  roomLogClear: "清空",
  roomLogClose: "关闭",
  roomDistribution: "胜率分布",
  roomDistributionStep: "分档",
  roomDistributionTitleFmt: "胜率分布 · {floor} 层",
  roomDistributionWaiting: "点击“计算迷宫”生成分布",
  roomDistributionCalculatingFmt: "正在计算 {current}/{total}",
  roomDistributionMetaFmt: "Lv.{min}～{max} · 有效样本 {valid}/{total} · 失败 {failed}",
  roomDistributionTrialsFmt: "战斗完成 {trials} 场",
  roomDistributionNoSamples: "没有有效样本",
  skippedRooms: "已跳过房间",
  noSupplies: "未携带补给箱",
  partialSkipped: "部分房间已跳过",
  missingCoffeeCrate: "咖啡箱",
  missingFoodCrate: "食物箱",
  missingTeaCrate: "茶叶箱",
  missingCrateFmt: "未携带{crates}",
  progressFmt: "进度 {percent}%",
  notInLabyrinth: "不在迷宫",
  noLabyrinthData: "无迷宫数据",
  cellsNotFound: "未找到格子",
  noNewTiles: "无新增地块",
  roomFmt: "房间 {current}/{total}",
  combatFmt: "战斗 {current}/{total}",
  combatUpgradeFmt: "升级收益 {current}/{total}",
  autoNewTiles: "发现新地块，自动计算",
  readGameDataFailed: "无法读取游戏数据，请刷新页面后重试。",
  exportableCombatRoomNotFound: "未识别到可导出的战斗房间。",
  skippedCannotExport: "该房间当前设置会跳过，无法导出模拟器。",
  simulatorExportNoLoadout: "未读到这间房的配装，请在游戏中查看后再试。",
  liveEnhFmt: "胜率 {chance}% · +{current}/+{target} · 剩 {left} 次",
  liveBasicFmt: "胜率 {chance}% · 剩 {left} 次",
  liveSuccessFmt: "成功率 {chance}%",
  liveDoubleFmt: "双倍 {chance}%",
  liveActionsFmt: "已行动 {current}/{total}",
  liveEnhTitleFmt: "强化 +{current}/+{target}",
  liveProgressFmt: "进度 {current}/{target}",
  waitingOptimization: "(等待优化)"
});

export function t(key, vars) {
  const template = UI_TEXT[key] ?? key;
  if (!vars || typeof vars !== "object") return template;
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : ""
  );
}

export function normalizeCombatSimTrials(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_COMBAT_SIM_TRIALS;
  return Math.max(MIN_COMBAT_SIM_TRIALS, Math.min(MAX_COMBAT_SIM_TRIALS, n));
}

export function normalizeAutomationTargetWinRate(value) {
  let n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_AUTOMATION_TARGET_WIN_RATE;
  if (n >= 0 && n <= 1) n *= 100;
  return Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
}

export function normalizeAutomationTargetSeconds(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_AUTOMATION_TARGET_SECONDS;
  return Math.min(MAX_AUTOMATION_TARGET_SECONDS, n);
}
