"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readRowRecommendationForPrefill } = require("../src/ui/automation-view.js");
const { adaptRecommendationForPrefill, parsePrefillSettingText } = require("../src/features/results-store.js");

function row(text, token = "ready:62:100:65", count = 1, rich = false) {
  const cell = {
    textContent: rich ? `${text} 91.7 K/h 已检查 Lv.1–400` : text,
    querySelector: () => (rich ? { textContent: text } : null),
    getAttribute: (name) =>
      name.endsWith("token")
        ? token
        : name.endsWith("setting")
          ? token.startsWith("ready:") || token.startsWith("[")
            ? text
            : null
          : "milking"
  };
  return { querySelectorAll: () => Array(count).fill(cell) };
}

test("直接使用显示设置等级，不对推荐值再次加一，支持零和负数", () => {
  for (const [text, value] of [
    ["+63", "63"],
    ["0", "0"],
    ["-12", "-12"],
    ["999", "999"],
    ["-999", "-999"]
  ]) {
    assert.equal(readRowRecommendationForPrefill(row(text)).value, value);
  }
});

test("缺失、计算中、非整数、越界或重复推荐列不预填", () => {
  for (const text of ["", "--", "计算中", "63.5", "1e2", "+1000", "-1000", "63级", "Infinity"]) {
    assert.equal(readRowRecommendationForPrefill(row(text)), null);
  }
  assert.equal(readRowRecommendationForPrefill(row("+63", "status:pending")), null);
  assert.equal(readRowRecommendationForPrefill(row("+63", "ready:62", 0)), null);
  assert.equal(readRowRecommendationForPrefill(row("+63", "ready:62", 2)), null);
});

test("经验推荐只取等级，不将 K/h 或扫描范围误作等级", () => {
  assert.equal(readRowRecommendationForPrefill(row("+63", '["experience","ready"]', 1, true)).value, "63");
  assert.equal(readRowRecommendationForPrefill(row("未达标", '["experience","error"]', 1, true)), null);
  assert.equal(readRowRecommendationForPrefill(row("+63", "")), null);
});

test("adaptRecommendationForPrefill 与 parsePrefillSettingText 统一适配胜率/耗时/经验三种推荐", () => {
  assert.deepEqual(adaptRecommendationForPrefill({ status: "ready", basis: "winRate", levelDelta: 62 }), {
    basis: "winRate",
    levelDelta: 62,
    setting: 63,
    text: "+63",
    value: "63"
  });
  assert.deepEqual(adaptRecommendationForPrefill({ status: "ready", basis: "seconds", levelDelta: -1 }), {
    basis: "seconds",
    levelDelta: -1,
    setting: 0,
    text: "0",
    value: "0"
  });
  assert.deepEqual(adaptRecommendationForPrefill({ status: "ready", basis: "experience", levelDelta: -13 }), {
    basis: "experience",
    levelDelta: -13,
    setting: -12,
    text: "-12",
    value: "-12"
  });
  assert.equal(adaptRecommendationForPrefill({ status: "error", levelDelta: 10 }), null);
  assert.equal(adaptRecommendationForPrefill({ status: "ready", levelDelta: 999 }), null);
  assert.equal(parsePrefillSettingText("+63", "+64"), null);
  assert.deepEqual(parsePrefillSettingText("+63", "+63"), { value: "63", numeric: 63, text: "+63" });
});
