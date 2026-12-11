import test from "node:test";
import assert from "node:assert/strict";
import {measureFrame, buildInspection, reviewInspection} from "./inspection.js";

function rectangle(x = 15, y = 10, dx = 65, dy = 50) {
  const width = 120, height = 110;
  const data = new Uint8Array(width * height);
  for (let row = y; row < y + dy; row++) data.fill(255, row * width + x, row * width + x + dx);
  return {width, height, data};
}
const square = [[1, 1], [51, 1], [51, 51], [1, 51]];
function frame(bottom, oblique = bottom, timeMs = 0) {
  return measureFrame({timeMs, masks: {bottom, oblique}, calibration: {bottom: square, oblique: square}});
}
const observations = {quality: "clear", sex: "male", appendageCount: 8, shapeVote: "red_king", spineVote: "red_king"};
const profile = {metric: "width", thresholdMm: 60, boundaryMm: 1};
function inspect({bottom = rectangle(), oblique = bottom, frames, profile: rule = profile, observations: obs = observations} = {}) {
  return buildInspection({id: "specimen-test", frames: frames || Array.from({length: 5}, (_, i) => frame(bottom, oblique, i * 100)), profile: rule, observations: obs});
}

test("measures raster extent using a 50 mm plane in a perspective view", () => {
  const project = (u, v) => [(45 + 1.5*u + .18*v) / (1 + .002*v), (30 + 1.4*v) / (1 + .002*v)];
  const corners = [[0,0], [50,0], [50,50], [0,50]].map(([u, v]) => project(u, v));
  const mask = {width: 200, height: 170, data: new Uint8Array(200 * 170 * 4)};
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      const sx = x + .5, sy = y + .5;
      const v = (sy - 30) / (1.4 - .002*sy);
      const u = (sx * (1 + .002*v) - 45 - .18*v) / 1.5;
      if (u >= 0 && u <= 64 && v >= 0 && v <= 48) {
        const k = 4*(y*mask.width+x);
        mask.data.fill(255, k, k+4);
      }
    }
  }
  const info = measureFrame({timeMs: 0, masks: {oblique: mask}, calibration: {oblique: corners}});
  assert.equal(info.oblique.valid, true);
  assert.ok(Math.abs(info.oblique.widthMm - 64) < 1.5);
  assert.ok(Math.abs(info.oblique.lengthMm - 48) < 1.5);
  assert.equal(info.bottom.error, "mask_unavailable");
});

test("clipped silhouettes and degenerate calibration cannot authorize a release", () => {
  assert.equal(inspect({bottom: rectangle(0)}).decision, "review");
  assert.equal(measureFrame({masks:{bottom:rectangle()},calibration:{bottom:[[0,0],[1,0],[2,0],[3,0]]}}).bottom.error, "invalid_reference");
  assert.equal(inspect({frames: Array(5).fill(frame(rectangle()))}).decision, "review");
});

test("temporal median rejects a transient glitch and the 2 mm rule is strict", () => {
  const regular = rectangle();
  const series = [65,65,65,65,90].map((w, i) => frame(regular, rectangle(15,10,w), i * 100));
  assert.equal(inspect({frames:series}).decision, "release");
  assert.equal(inspect({oblique:rectangle(15,10,67)}).decision, "release");
  assert.equal(inspect({oblique:rectangle(15,10,68)}).decision, "review");
});

test("known negatives, uncertain votes, damaged-snow guard and size boundary stay distinct", () => {
  assert.equal(inspect({observations:{...observations, shapeVote:"snow"}}).decision, "review");
  assert.equal(inspect({observations:{...observations, sex:"unknown"}}).decision, "review");
  assert.equal(inspect({observations:{...observations, sex:"female"}}).decision, "reject");
  assert.equal(inspect({observations:{quality:"clear", appendageCount:10, shapeVote:"snow"}}).decision, "reject");
  assert.equal(inspect({bottom:rectangle(15,10,65,60)}).decision, "review");
  assert.equal(inspect({profile:{...profile,thresholdMm:66}}).decision, "review");
  assert.equal(inspect({profile:{...profile,thresholdMm:67}}).decision, "reject");
  assert.equal(inspect({profile:{...profile,metric:"length",thresholdMm:48}}).decision, "release");
  assert.equal(inspect({observations:{}}).decision, "review");
});

test("human disposition preserves automatic evidence and is idempotent", () => {
  const original = inspect({observations:{}});
  const event = {decision:"reject",operator:"operator 01",note:"腹甲受遮擋"};
  const result = reviewInspection(original,event);
  assert.equal(result.decision, "review");
  assert.equal(result.finalDecision, "reject");
  assert.equal(original.finalDecision, null);
  assert.equal(result.reviewEvents.length, 1);
  assert.deepEqual(result.frames, original.frames);
  assert.equal(reviewInspection(result,event), result);
  assert.throws(() => reviewInspection(result,{...event,decision:"release"}));
});
