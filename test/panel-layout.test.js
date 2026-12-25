const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeLayoutState, clampPanelPoint } = require("../src/ui/planner-panel.js");

test("面板布局只接受明确的折叠状态与有限数值坐标", () => {
  for (const value of [
    null,
    [],
    "broken",
    { collapsed: "true", position: { x: "1", y: 2 } },
    { position: { x: Infinity, y: 0 } }
  ]) {
    assert.deepEqual(normalizeLayoutState(value), { collapsed: false, position: null });
  }
  assert.deepEqual(normalizeLayoutState({ collapsed: true, position: { x: -30, y: 90 }, extra: 1 }), {
    collapsed: true,
    position: { x: -30, y: 90 }
  });
});

test("拖动及恢复位置不会将面板移出可用视口", () => {
  const size = { width: 270, height: 240 };
  const viewport = { width: 390, height: 600 };
  assert.deepEqual(clampPanelPoint({ x: -300, y: -50 }, size, viewport), { x: 8, y: 8 });
  assert.deepEqual(clampPanelPoint({ x: 800, y: 900 }, size, viewport), { x: 112, y: 352 });
  assert.deepEqual(clampPanelPoint({ x: 80, y: 150 }, size, viewport), { x: 80, y: 150 });
  assert.deepEqual(clampPanelPoint({ x: 80, y: 150 }, size, { width: 240, height: 120 }), { x: 8, y: 8 });
});
