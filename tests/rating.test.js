import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boundedCp,
  confidenceHalfWidth,
  eloFromGame,
  eloFromLoss,
  estimateRating,
  moveWeight,
  parseEloHeader,
} from "../js/rating.js";

const mv = (color, best, played, classification = "good", extra = {}) => ({
  color,
  classification,
  bestScore: typeof best === "number" ? { cp: best } : best,
  playedScore: typeof played === "number" ? { cp: played } : played,
  ...extra,
});
const repeat = (n, m) => Array.from({ length: n }, () => ({ ...m }));

test("curve matches the published calibration points", () => {
  // 5189 − 849·ln(ACPL): band medians from the source (ACPL in cp).
  assert.ok(Math.abs(eloFromLoss(113) - 1175) < 3); // 1000–1199 band
  assert.ok(Math.abs(eloFromLoss(77) - 1501) < 3); // 1400–1599
  assert.ok(Math.abs(eloFromLoss(51) - 1851) < 3); // 1800–1999
  assert.ok(Math.abs(eloFromLoss(21) - 2604) < 3); // 2200–2399
  assert.ok(eloFromLoss(5) > eloFromLoss(50) && eloFromLoss(50) > eloFromLoss(200));
});

test("short games pull high estimates toward 1500, never low ones up", () => {
  const high = eloFromGame(21, 10);
  assert.ok(high < eloFromLoss(21) && high > 1500);
  assert.ok(eloFromGame(21, 60) > high);
  assert.equal(eloFromGame(150, 6), eloFromLoss(150));
});

test("evaluations are bounded to ±1000 and mates count as ±1000", () => {
  assert.equal(boundedCp({ cp: 5000 }), 1000);
  assert.equal(boundedCp({ cp: -5000 }), -1000);
  assert.equal(boundedCp({ mate: 3 }), 1000);
  assert.equal(boundedCp({ mate: -2 }), -1000);
  assert.equal(boundedCp({ cp: 42 }), 42);
});

test("advantage weighting: level/behind 1, easy moves ahead count less, sloppy ones more", () => {
  assert.equal(moveWeight(-100, 10), 1);
  assert.equal(moveWeight(0, 300), 1);
  assert.ok(moveWeight(300, 10) < 0.5 && moveWeight(300, 10) >= 0.3);
  assert.equal(moveWeight(5000, 10), 0.3);
  assert.ok(moveWeight(500, 200) > 1 && moveWeight(500, 200) <= 2);
});

test("strong play rates high, weak play rates low, and the result is clamped", () => {
  const strong = estimateRating(repeat(30, mv("w", 20, 10)), "w");
  const weak = estimateRating(repeat(30, mv("w", 20, -180)), "w");
  assert.ok(strong.rating > 2400, `strong ${strong.rating}`);
  assert.ok(weak.rating < 1100, `weak ${weak.rating}`);
  assert.ok(strong.rating <= 3200 && weak.rating >= 100);
  const perfect = estimateRating(repeat(40, mv("w", 20, 20)), "w");
  assert.equal(perfect.rating, 3200);
  const awful = estimateRating(repeat(40, mv("w", 900, -1000)), "w");
  assert.ok(awful.rating >= 100 && awful.rating < 400);
});

test("book moves and already-decided positions are excluded; only the chosen side counts", () => {
  const reviews = [
    ...repeat(5, mv("w", 30, -500, "book")),
    ...repeat(12, mv("w", 20, 0)),
    ...repeat(4, mv("w", 1000, 1000)), // decided before and after: skipped
    ...repeat(12, mv("b", 20, -400)),
  ];
  const w = estimateRating(reviews, "w");
  assert.equal(w.moves, 12);
  assert.equal(w.bookMoves, 5);
  assert.equal(w.decidedMoves, 4);
  assert.ok(Math.abs(w.averageLoss - 20) < 1e-9);
  const b = estimateRating(reviews, "b");
  assert.equal(b.moves, 12);
  assert.ok(b.rating < w.rating);
});

test("too few judged moves gives no rating; short games get a wider range", () => {
  const few = estimateRating(repeat(3, mv("w", 20, 0)), "w");
  assert.equal(few.rating, null);
  const short = estimateRating(repeat(6, mv("w", 20, -100)), "w");
  const long = estimateRating(repeat(40, mv("w", 20, -100)), "w");
  assert.ok(short.rating != null && long.rating != null);
  assert.ok(short.halfWidth > long.halfWidth);
  assert.ok(long.halfWidth >= 150 && short.halfWidth <= 800);
  assert.ok(confidenceHalfWidth(0) === 800);
  assert.ok(short.low >= 100 && short.high <= 3200);
});

test("PGN Elo headers are parsed, junk ignored", () => {
  assert.equal(parseEloHeader("2315"), 2315);
  assert.equal(parseEloHeader("1800?"), 1800);
  assert.equal(parseEloHeader(""), null);
  assert.equal(parseEloHeader("?"), null);
  assert.equal(parseEloHeader(undefined), null);
});
