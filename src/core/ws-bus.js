// 统一被动 WebSocket 消息观察总线：
// - 收端单点劫持 MessageEvent.prototype.data，WeakSet 去重，按需单次 JSON.parse 后精确按 type 分发；
// - 发端白名单匹配迷宫动作指令，仅被动观察，绝不修改或主动发送任何请求；
// - 销毁时仅在原型描述符仍是本实例安装版本时恢复，不覆盖后续第三方钩子。

const OUTBOUND_ALLOWLIST_RE =
  /"type"\s*:\s*"(update_labyrinth_path|use_labyrinth_beacon|use_labyrinth_shroud|advance_labyrinth_floor|escape_labyrinth|labyrinth_move|labyrinth_enter_room|labyrinth_use_shroud|labyrinth_use_beacon|labyrinth_descend|labyrinth_flee|labyrinth_abandon|start_labyrinth|new_character_action|cancel_character_action|move_character_action_to_front)"/;

const FAST_TYPE_ANCHORED_RE = /^\{\s*"type"\s*:\s*"([^"]+)"/;
const FAST_TYPE_HEAD_RE = /"type"\s*:\s*"([^"]+)"/;

function extractFastType(raw) {
  const head = raw.length > 96 ? raw.slice(0, 96) : raw;
  const match = FAST_TYPE_ANCHORED_RE.exec(head) || FAST_TYPE_HEAD_RE.exec(head);
  return match ? match[1] : "";
}

export function createWsBus({
  targetWindow = globalThis.window || globalThis,
  getGameState = null,
  peekGameState = null
} = {}) {
  const inboundByType = new Map();
  const inboundWildcard = new Set();
  const disabledTypes = new Set();
  const typeGates = new Map();
  const outboundListeners = new Set();
  const seenEvents = new WeakSet();

  let installedInbound = false;
  let originalDataDescriptor = null;
  let installedDataGetter = null;

  let installedOutbound = false;
  let originalWsSend = null;
  let installedWsSend = null;
  let destroyed = false;

  function isTypeActive(type) {
    if (!type || disabledTypes.has(type)) return false;
    const gate = typeGates.get(type);
    if (gate) {
      try {
        return Boolean(gate(type));
      } catch {
        return false;
      }
    }
    return true;
  }

  function dispatchInbound(raw) {
    if (destroyed || typeof raw !== "string" || raw.length < 12 || raw.charCodeAt(0) !== 123) return;
    if (inboundWildcard.size === 0) {
      const fastType = extractFastType(raw);
      if (!fastType || !inboundByType.has(fastType) || !isTypeActive(fastType)) return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const type = typeof msg?.type === "string" ? msg.type : "";
    const typedSet = type && isTypeActive(type) ? inboundByType.get(type) : null;
    if ((!typedSet || typedSet.size === 0) && inboundWildcard.size === 0) return;

    // 单包至多获取一次状态快照，供同帧多个监听者复用，避免多次遍历 React Fiber
    let cachedState;
    let stateFetched = false;
    const readState = () => {
      if (!stateFetched) {
        stateFetched = true;
        try {
          cachedState = getGameState?.() ?? null;
        } catch {
          cachedState = null;
        }
      }
      return cachedState;
    };

    const packet = { type, msg, raw, getState: readState };
    if (typedSet) {
      for (const fn of typedSet) {
        try {
          fn(packet);
        } catch {
          /* 单订阅者异常不得影响其他模块或宿主页面 */
        }
      }
    }
    if (inboundWildcard.size > 0) {
      for (const fn of inboundWildcard) {
        try {
          fn(packet);
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  function dispatchOutbound(raw) {
    if (
      destroyed ||
      outboundListeners.size === 0 ||
      typeof raw !== "string" ||
      raw.length < 12 ||
      raw.charCodeAt(0) !== 123
    ) {
      return;
    }
    const head = raw.length > 128 ? raw.slice(0, 128) : raw;
    if (!OUTBOUND_ALLOWLIST_RE.test(head)) return;
    // 普通非迷宫动作直接零解析跳过，避免日常采集/制造/战斗切换触碰 JSON.parse 与游戏状态
    if (raw.includes('"new_character_action"') && !raw.includes("labyrinth") && !raw.includes("\\u")) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
    let cachedState;
    let stateFetched = false;
    const readState = () => {
      if (!stateFetched) {
        stateFetched = true;
        try {
          cachedState = getGameState?.() ?? null;
        } catch {
          cachedState = null;
        }
      }
      return cachedState;
    };
    const readPeekState = () => {
      if (stateFetched) return cachedState;
      try {
        return peekGameState ? (peekGameState() ?? null) : null;
      } catch {
        return null;
      }
    };
    const packet = { type: msg.type, msg, raw, getState: readState, peekState: readPeekState };
    for (const fn of outboundListeners) {
      try {
        fn(packet);
      } catch {
        /* 忽略 */
      }
    }
  }

  function installInbound() {
    if (installedInbound || destroyed) return;
    const MsgEvent = targetWindow?.MessageEvent || globalThis.MessageEvent;
    if (!MsgEvent?.prototype) return;
    const desc = Object.getOwnPropertyDescriptor(MsgEvent.prototype, "data");
    if (!desc || typeof desc.get !== "function" || !desc.configurable) return;

    originalDataDescriptor = desc;
    const origGetter = desc.get;
    installedDataGetter = function mwiLabyrinthWsDataGetter() {
      const value = origGetter.call(this);
      if (!destroyed && typeof value === "string" && !seenEvents.has(this)) {
        if (
          this?.target &&
          typeof targetWindow?.WebSocket === "function" &&
          !(this.target instanceof targetWindow.WebSocket)
        ) {
          return value;
        }
        seenEvents.add(this);
        dispatchInbound(value);
      }
      return value;
    };
    Object.defineProperty(MsgEvent.prototype, "data", {
      configurable: true,
      enumerable: desc.enumerable,
      get: installedDataGetter,
      set: desc.set
    });
    installedInbound = true;
  }

  function installOutbound() {
    if (installedOutbound || destroyed) return;
    const WS = targetWindow?.WebSocket || globalThis.WebSocket;
    if (!WS?.prototype || typeof WS.prototype.send !== "function") return;
    originalWsSend = WS.prototype.send;
    installedWsSend = function mwiLabyrinthWsSend(data) {
      const result = originalWsSend.call(this, data);
      if (!destroyed && typeof data === "string") {
        dispatchOutbound(data);
      }
      return result;
    };
    WS.prototype.send = installedWsSend;
    installedOutbound = true;
  }

  function onMessage(types, listener) {
    if (typeof listener !== "function") return () => {};
    installInbound();
    if (types === "*" || !types) {
      inboundWildcard.add(listener);
      return () => inboundWildcard.delete(listener);
    }
    const list = Array.isArray(types) ? types : [types];
    for (const type of list) {
      let set = inboundByType.get(type);
      if (!set) {
        set = new Set();
        inboundByType.set(type, set);
      }
      set.add(listener);
    }
    return () => {
      for (const type of list) {
        const set = inboundByType.get(type);
        if (set) {
          set.delete(listener);
          if (set.size === 0) inboundByType.delete(type);
        }
      }
    };
  }

  function onSend(listener) {
    if (typeof listener !== "function") return () => {};
    installOutbound();
    outboundListeners.add(listener);
    return () => outboundListeners.delete(listener);
  }

  function setTypeEnabled(types, enabled) {
    const list = Array.isArray(types) ? types : [types];
    for (const type of list) {
      if (!type) continue;
      if (enabled) disabledTypes.delete(type);
      else disabledTypes.add(type);
    }
  }

  function setTypeGate(types, predicate) {
    const list = Array.isArray(types) ? types : [types];
    for (const type of list) {
      if (!type) continue;
      if (typeof predicate === "function") typeGates.set(type, predicate);
      else typeGates.delete(type);
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    inboundByType.clear();
    inboundWildcard.clear();
    disabledTypes.clear();
    typeGates.clear();
    outboundListeners.clear();

    if (installedInbound && originalDataDescriptor) {
      const MsgEvent = targetWindow?.MessageEvent || globalThis.MessageEvent;
      if (MsgEvent?.prototype) {
        const current = Object.getOwnPropertyDescriptor(MsgEvent.prototype, "data");
        if (current && current.get === installedDataGetter) {
          Object.defineProperty(MsgEvent.prototype, "data", originalDataDescriptor);
        }
      }
      installedInbound = false;
      originalDataDescriptor = null;
      installedDataGetter = null;
    }

    if (installedOutbound && originalWsSend) {
      const WS = targetWindow?.WebSocket || globalThis.WebSocket;
      if (WS?.prototype && WS.prototype.send === installedWsSend) {
        WS.prototype.send = originalWsSend;
      }
      installedOutbound = false;
      originalWsSend = null;
      installedWsSend = null;
    }
  }

  return Object.freeze({
    onMessage,
    onSend,
    setTypeEnabled,
    setTypeGate,
    injectInboundForTest: dispatchInbound,
    injectOutboundForTest: dispatchOutbound,
    destroy
  });
}
