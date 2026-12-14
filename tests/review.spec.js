import { test, expect, devices } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fischerPgn = readFileSync(resolve(root, "games/byrne-fischer-1956.pgn"), "utf8");
const blunderPgn = readFileSync(resolve(root, "games/blunders.pgn"), "utf8");

async function analyzePgn(page, pgn, depth = "14") {
  await page.goto(`/?depth=${depth}`);
  await page.locator("#pgn-input").fill(pgn);
  await page.locator("#analyze-btn").click();
  await expect(page.locator("#review-panel")).toBeVisible();
  await page.waitForFunction(() => window.__chessReview && window.__chessReview.ready, null, {
    timeout: 11 * 60 * 1000,
  });
  return page.evaluate(() => window.__chessReview.getState());
}

test("blunder demo marks Qxe5+ as a blunder", async ({ page }) => {
  const state = await analyzePgn(page, blunderPgn, "12");
  const hang = state.reviews.find((m) => m && m.san === "Qxe5+" && m.color === "w");
  expect(hang, "3. Qxe5+ should be reviewed").toBeTruthy();
  expect(hang.classification).toBe("blunder");
  expect(state.summary.w.counts.blunder).toBeGreaterThanOrEqual(1);
});

test("Byrne vs Fischer 17...Be6 is Brilliant or at least Best/Great", async ({ page }) => {
  const state = await analyzePgn(page, fischerPgn, "14");
  const be6 = state.reviews.find((m) => m && m.san === "Be6" && m.color === "b" && m.moveNumber === 17);
  expect(be6, "17...Be6 should be reviewed").toBeTruthy();
  expect(["brilliant", "great", "best"]).toContain(be6.classification);

  await page.evaluate(() => {
    const recs = window.__chessReview.getState().reviews;
    const i = recs.findIndex((m) => m && m.san === "Be6" && m.color === "b" && m.moveNumber === 17);
    window.__chessReview.goTo(i + 1);
  });
  await expect(page.locator("#class-title .class-name")).toBeVisible();
  await expect(page.locator(".board-badge")).toBeVisible({ timeout: 2000 });
  await expect(page.locator("img[data-piece], .piece[data-piece='bB'], .piece[data-piece='wK']").first()).toBeVisible();
  await expect(page.locator(".piece[data-piece='wK'] img")).toHaveAttribute("src", /cburnett\/wK\.svg/);
  await page.screenshot({ path: resolve(root, "screenshot.png"), fullPage: true });
});

test("Play auto-plays, shows badges, Space pauses, and clicking a move pauses", async ({ page }) => {
  const state0 = await analyzePgn(page, blunderPgn, "12");
  expect(state0.moveCount).toBeGreaterThan(3);
  await page.click("#nav-start");
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().ply)).toBe(0);
  await page.selectOption("#play-speed", "500");
  await page.click("#nav-play");
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(true);
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().ply)).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".board-badge")).toBeVisible();
  await page.keyboard.press("Space");
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(false);
  const mid = await page.evaluate(() => window.__chessReview.getState().ply);
  expect(mid).toBeGreaterThanOrEqual(1);
  await page.click("#nav-play");
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(true);
  await page.locator('.move-san[data-ply="1"]').click();
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(false);
  expect(await page.evaluate(() => window.__chessReview.getState().ply)).toBe(1);
  await expect(page.locator(".board-badge")).toBeVisible();
  // Step backward and forward — badge should remain after the slide.
  await page.click("#nav-next");
  await page.waitForTimeout(350);
  await expect(page.locator(".board-badge")).toBeVisible();
});

async function assertPlaybackDoesNotScrollPage(page) {
  const state0 = await analyzePgn(page, blunderPgn, "12");
  expect(state0.moveCount).toBeGreaterThan(3);
  await page.evaluate(() => window.__chessReview.goTo(0, { instant: true }));
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  });
  await expect.poll(async () => page.evaluate(() => window.scrollY || document.documentElement.scrollTop)).toBe(0);
  await page.selectOption("#play-speed", "500");
  await page.locator("#nav-play").click({ force: true });
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(true);

  const start = Date.now();
  let lastPly = 0;
  while (Date.now() - start < 12000) {
    const { playing, ply, y } = await page.evaluate(() => ({
      playing: window.__chessReview.getState().playing,
      ply: window.__chessReview.getState().ply,
      y: window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0,
    }));
    expect(y, `window scrolled to ${y} at ply ${ply}`).toBe(0);
    lastPly = ply;
    if (!playing && ply >= 1) break;
    await page.waitForTimeout(80);
  }
  expect(lastPly).toBeGreaterThanOrEqual(2);
  const finalY = await page.evaluate(() => window.scrollY || document.documentElement.scrollTop || 0);
  expect(finalY).toBe(0);
}

test.describe("playback does not scroll the page", () => {
  test("desktop: Play keeps window.scrollY at 0", async ({ page }) => {
    await assertPlaybackDoesNotScrollPage(page);
  });
});

function phoneUse(device) {
  return {
    viewport: device.viewport,
    userAgent: device.userAgent,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    deviceScaleFactor: device.deviceScaleFactor,
  };
}

test.describe("playback does not scroll the page on a phone", () => {
  test.use(phoneUse(devices["iPhone 13"]));
  test("iPhone: Play keeps window.scrollY at 0", async ({ page }) => {
    await assertPlaybackDoesNotScrollPage(page);
  });
});

test.describe("playback does not scroll the page on a Pixel", () => {
  test.use(phoneUse(devices["Pixel 7"]));
  test("Pixel: Play keeps window.scrollY at 0", async ({ page }) => {
    await assertPlaybackDoesNotScrollPage(page);
  });
});

function parseFenPieces(fen) {
  const FILES = "abcdefgh";
  const board = fen.split(" ")[0];
  const pieces = [];
  let r = 7;
  let f = 0;
  for (const ch of board) {
    if (ch === "/") {
      r -= 1;
      f = 0;
    } else if (/\d/.test(ch)) {
      f += Number(ch);
    } else {
      const color = ch === ch.toUpperCase() ? "w" : "b";
      pieces.push({ square: FILES[f] + (r + 1), type: ch.toLowerCase(), color, piece: color + ch.toUpperCase() });
      f += 1;
    }
  }
  return pieces;
}

async function assertPiecesMatchFen(page, label) {
  await page.evaluate(() => window.__chessReview.whenSettled());
  const result = await page.evaluate(() => {
    const fen = window.__chessReview.getDisplayFen();
    const ply = window.__chessReview.getState().ply;
    const FILES = "abcdefgh";
    const board = fen.split(" ")[0];
    const expected = [];
    let r = 7;
    let f = 0;
    for (const ch of board) {
      if (ch === "/") {
        r -= 1;
        f = 0;
      } else if (/\d/.test(ch)) {
        f += Number(ch);
      } else {
        const color = ch === ch.toUpperCase() ? "w" : "b";
        expected.push({ square: FILES[f] + (r + 1), color, type: ch.toLowerCase() });
        f += 1;
      }
    }
    const dom = window.__chessReview.getDomPieces();
    return { fen, ply, expected, dom };
  });
  const live = result.dom.filter((p) => !p.capturing);
  const bySquare = new Map();
  for (const p of live) {
    expect(p.square, `${label} ply ${result.ply}: piece without a square`).toBeTruthy();
    expect(bySquare.has(p.square), `${label} ply ${result.ply}: two pieces on ${p.square}`).toBe(false);
    bySquare.set(p.square, p);
  }
  expect(live.length, `${label} ply ${result.ply}: piece count ${live.length} vs ${result.expected.length}`).toBe(
    result.expected.length
  );
  for (const exp of result.expected) {
    const got = bySquare.get(exp.square);
    expect(got, `${label} ply ${result.ply}: missing ${exp.color}${exp.type} on ${exp.square}`).toBeTruthy();
    expect(got.color).toBe(exp.color);
    expect(got.type).toBe(exp.type);
  }
  expect(result.dom.some((p) => p.capturing), `${label} ply ${result.ply}: captured piece still in the DOM`).toBe(false);
}

test("piece DOM matches FEN after every Byrne vs Fischer ply", async ({ page }) => {
  const state = await analyzePgn(page, fischerPgn, "14");
  const total = state.moveCount;
  expect(total).toBe(82);

  // 1) Auto-play at 0.5s per move.
  await page.evaluate(() => window.__chessReview.goTo(0, { instant: true }));
  await page.evaluate(() => window.__chessReview.whenSettled());
  await page.selectOption("#play-speed", "500");
  await page.locator("#nav-play").click({ force: true });
  for (let ply = 1; ply <= total; ply++) {
    await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().ply)).toBe(ply);
    await assertPiecesMatchFen(page, "play");
  }
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(false);

  // 2) Step forward with arrow keys, including a burst of rapid presses.
  await page.evaluate(() => window.__chessReview.goTo(0, { instant: true }));
  await page.evaluate(() => window.__chessReview.whenSettled());
  await assertPiecesMatchFen(page, "start");
  for (let ply = 1; ply <= 20; ply++) {
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => window.__chessReview.whenSettled());
    expect(await page.evaluate(() => window.__chessReview.getState().ply)).toBe(ply);
    await assertPiecesMatchFen(page, "arrow");
  }
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("ArrowRight");
  }
  await page.evaluate(() => window.__chessReview.whenSettled());
  await assertPiecesMatchFen(page, "rapid");
  const afterBurst = await page.evaluate(() => window.__chessReview.getState().ply);
  expect(afterBurst).toBeGreaterThanOrEqual(50);
  while ((await page.evaluate(() => window.__chessReview.getState().ply)) < total) {
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => window.__chessReview.whenSettled());
    await assertPiecesMatchFen(page, "arrow-finish");
  }
  expect(await page.evaluate(() => window.__chessReview.getState().ply)).toBe(total);
  await assertPiecesMatchFen(page, "end");

  // 3) Step backward through the whole game, restoring captured pieces.
  for (let ply = total - 1; ply >= 0; ply--) {
    await page.keyboard.press("ArrowLeft");
    await page.evaluate(() => window.__chessReview.whenSettled());
    expect(await page.evaluate(() => window.__chessReview.getState().ply)).toBe(ply);
    await assertPiecesMatchFen(page, "back");
  }
});

test("en passant capture removes the pawn from its own square", async ({ page }) => {
  const pgn = "1. e4 d5 2. e5 f5 3. exf6";
  await analyzePgn(page, pgn, "12");
  await page.evaluate(() => window.__chessReview.goTo(0, { instant: true }));
  for (let ply = 1; ply <= 5; ply++) {
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => window.__chessReview.whenSettled());
    await assertPiecesMatchFen(page, "ep-forward");
  }
  const after = await page.evaluate(() => window.__chessReview.getDomPieces());
  expect(after.find((p) => p.square === "f5")).toBeFalsy();
  expect(after.find((p) => p.square === "f6" && p.color === "w" && p.type === "p")).toBeTruthy();
  await page.keyboard.press("ArrowLeft");
  await page.evaluate(() => window.__chessReview.whenSettled());
  await assertPiecesMatchFen(page, "ep-back");
  const undone = await page.evaluate(() => window.__chessReview.getDomPieces());
  expect(undone.find((p) => p.square === "f5" && p.color === "b" && p.type === "p")).toBeTruthy();
  expect(undone.find((p) => p.square === "e5" && p.color === "w" && p.type === "p")).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Explain / walk-through
// ---------------------------------------------------------------------------

async function plyOf(page, san, moveNumber, color) {
  return page.evaluate(
    ({ san, moveNumber, color }) => {
      const recs = window.__chessReview.getState().reviews;
      return recs.findIndex((m) => m && m.san === san && m.moveNumber === moveNumber && m.color === color) + 1;
    },
    { san, moveNumber, color }
  );
}

async function arrowKinds(page) {
  await page.evaluate(() => window.__chessReview.whenSettled());
  return page.locator(".board-fg .board-arrow").evaluateAll((els) => els.map((e) => e.getAttribute("data-kind")));
}

/** Click through every step of a walk-through, checking the board against the step FEN. */
async function stepWalkForward(page, label) {
  const walk0 = await page.evaluate(() => window.__chessReview.getWalk());
  expect(walk0.active).toBe(true);
  const captions = [walk0.caption];
  for (let i = 1; i < walk0.count; i++) {
    await page.locator("#walk-next").click();
    await assertPiecesMatchFen(page, `${label}-fwd`);
    const w = await page.evaluate(() => window.__chessReview.getWalk());
    expect(w.idx).toBe(i);
    await expect(page.locator("#walk-caption")).toHaveText(w.caption);
    captions.push(w.caption);
  }
  await expect(page.locator("#walk-next")).toBeDisabled();
  expect(new Set(captions).size, "each step has its own caption").toBe(captions.length);
  return { count: walk0.count, captions };
}

async function expectBackInGame(page, ply, label) {
  await page.evaluate(() => window.__chessReview.whenSettled());
  const info = await page.evaluate(() => ({
    walk: window.__chessReview.getWalk(),
    ply: window.__chessReview.getState().ply,
    fen: window.__chessReview.getFen(),
    display: window.__chessReview.getDisplayFen(),
    expected: window.__chessReview.fenAtPly(window.__chessReview.getState().ply),
  }));
  expect(info.walk.active, `${label}: walk closed`).toBe(false);
  expect(info.ply).toBe(ply);
  expect(info.fen).toBe(info.expected);
  expect(info.display).toBe(info.fen);
  await assertPiecesMatchFen(page, `${label}-back-to-game`);
  await expect(page.locator("#walk-bar")).toBeHidden();
  await expect(page.locator(".board-col .nav")).toBeVisible();
}

test("Explain: Fischer's 17...Be6 explains itself, draws arrows, and the walk-through returns to the game", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const state = await analyzePgn(page, fischerPgn, "14");
  const ply = await plyOf(page, "Be6", 17, "b");
  expect(ply).toBeGreaterThan(0);
  const cls = state.reviews[ply - 1].classification;
  // Delivering checkmate is never a blunder (the final Rc2# has no position to evaluate).
  expect(["best", "excellent", "good", "great", "brilliant"]).toContain(state.reviews[state.moveCount - 1].classification);

  // Every move in the game gets a clean explanation with arrows and a line to walk.
  const all = await page.evaluate(() => {
    const r = window.__chessReview;
    const out = [];
    for (let p = 1; p <= r.getState().moveCount; p++) {
      const e = r.getExplanation(p);
      out.push({
        p,
        ok: Boolean(e),
        text: e ? [e.headline, e.summary, ...e.paragraphs, ...e.facts.map((f) => f.text)].join(" ") : "",
        arrows: e ? e.arrows.length : 0,
        lines: e ? e.lines.length : 0,
        cls: e ? e.classification : null,
      });
    }
    return out;
  });
  for (const e of all) {
    expect(e.ok, `explanation exists for ply ${e.p}`).toBe(true);
    expect(e.text.length, `ply ${e.p} has text`).toBeGreaterThan(40);
    expect(e.text, `ply ${e.p} text is clean`).not.toMatch(/undefined|NaN|\[object/);
    expect(e.lines, `ply ${e.p} has a line to walk`).toBeGreaterThanOrEqual(1);
  }
  expect(new Set(all.map((e) => e.cls)).size, "several classifications explained").toBeGreaterThanOrEqual(4);

  // The panel for 17...Be6.
  await page.evaluate((p) => window.__chessReview.goTo(p, { instant: true }), ply);
  await page.evaluate(() => window.__chessReview.whenSettled());
  const headline = page.locator("#explain-headline");
  await expect(headline).toBeVisible();
  await expect(headline).toContainText(new RegExp(cls, "i"));
  const summary = await page.locator("#explain-summary").innerText();
  expect(summary.length).toBeGreaterThan(40);
  await expect(page.locator(".explain-facts li").first()).toBeVisible();
  const text = await page.locator("#explain-body").innerText();
  if (cls === "brilliant") {
    expect(text).toMatch(/sacrific|gives up material/i);
    expect(text).toMatch(/Bxb6/);
  }

  // Arrows: best (green) and the opponent's reply (red); a played arrow appears when it isn't the best move.
  const kinds = await arrowKinds(page);
  expect(kinds).toContain("best");
  expect(kinds).toContain("threat");
  const best = await page.locator(".board-fg .board-arrow[data-kind='best']").getAttribute("data-from");
  expect(best).toBeTruthy();
  await expect(page.locator("#arrow-legend li")).not.toHaveCount(0);
  await page.screenshot({ path: resolve(root, "screenshot-explain.png"), fullPage: true });

  // The arrows toggle falls back to the original single best-move arrow.
  await page.locator("#explain-arrows").uncheck();
  const off = await arrowKinds(page);
  expect(off.every((k) => k === "teal")).toBe(true);
  await page.locator("#explain-arrows").check();
  expect(await arrowKinds(page)).toContain("threat");

  // Walk through.
  const gameFen = await page.evaluate(() => window.__chessReview.getFen());
  await page.locator("#walk-start").click();
  await expect(page.locator("#walk-bar")).toBeVisible();
  await expect(page.locator(".board-col .nav")).toBeHidden();
  await assertPiecesMatchFen(page, "walk-start");
  const w0 = await page.evaluate(() => window.__chessReview.getWalk());
  expect(w0.idx).toBe(0);
  // Step 0 is the position *before* 17...Be6.
  expect(w0.fen).toBe(await page.evaluate((p) => window.__chessReview.fenAtPly(p - 1), ply));
  expect(await arrowKinds(page)).toEqual([]);
  const { count, captions } = await stepWalkForward(page, "fischer");
  expect(count).toBeGreaterThanOrEqual(4);
  expect(captions.join(" ")).toMatch(/Be6/);
  expect(captions.join(" ")).toMatch(/captures the (queen|knight|bishop|rook|pawn) on [a-h][1-8]/);

  // Back through the whole line with arrow keys (including a rapid burst), then forward again.
  for (let i = count - 2; i >= 0; i--) {
    await page.keyboard.press("ArrowLeft");
    await assertPiecesMatchFen(page, "fischer-back");
    expect((await page.evaluate(() => window.__chessReview.getWalk())).idx).toBe(i);
  }
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await assertPiecesMatchFen(page, "fischer-burst");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
  await assertPiecesMatchFen(page, "fischer-burst-back");
  expect((await page.evaluate(() => window.__chessReview.getWalk())).idx).toBe(0);
  // Game ply did not move while walking.
  expect(await page.evaluate(() => window.__chessReview.getState().ply)).toBe(ply);

  await page.locator("#walk-next").click();
  await page.locator("#walk-next").click();
  await page.locator("#walk-exit").click();
  await expectBackInGame(page, ply, "fischer");
  expect(await page.evaluate(() => window.__chessReview.getFen())).toBe(gameFen);
  expect(await arrowKinds(page)).toContain("threat");

  // Clicking a move while walking also returns to the game at that move.
  await page.locator("#walk-start").click();
  await page.locator("#walk-next").click();
  await page.evaluate(() => window.__chessReview.goTo(10, { instant: true }));
  await expectBackInGame(page, 10, "fischer-jump");

  // Play still works afterwards, hides the explain arrows, and never scrolls the page.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.selectOption("#play-speed", "500");
  await page.locator("#nav-play").click();
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().ply)).toBeGreaterThanOrEqual(12);
  expect((await arrowKinds(page)).includes("threat")).toBe(false);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.keyboard.press("Space");
  await expect.poll(async () => page.evaluate(() => window.__chessReview.getState().playing)).toBe(false);
  await assertPiecesMatchFen(page, "after-play");
  expect(errors).toEqual([]);
});

test("Explain: the blunder demo explains Qxe5+ and the walk-through shows the punishment", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await analyzePgn(page, blunderPgn, "12");
  const ply = await plyOf(page, "Qxe5+", 3, "w");
  expect(ply).toBeGreaterThan(0);
  await page.evaluate((p) => window.__chessReview.goTo(p, { instant: true }), ply);
  await page.evaluate(() => window.__chessReview.whenSettled());

  await expect(page.locator("#explain-headline")).toContainText(/Blunder/);
  const text = await page.locator("#explain-body").innerText();
  expect(text).toMatch(/Nxe5/);
  expect(text).toMatch(/queen on e5/);
  expect(text).toMatch(/no defender/);
  expect(text).toMatch(/Better was/);
  const kinds = await arrowKinds(page);
  expect(kinds).toEqual(expect.arrayContaining(["best", "played", "threat"]));
  const threat = page.locator(".board-fg .board-arrow[data-kind='threat']");
  await expect(threat).toHaveAttribute("data-from", "c6");
  await expect(threat).toHaveAttribute("data-to", "e5");
  await expect(page.locator(".board-fg .board-arrow[data-kind='played']")).toHaveAttribute("data-to", "e5");

  // Default walk-through is "what happens after the move": Qxe5+ then Nxe5.
  await expect(page.locator("#walk-line")).toHaveValue("played");
  await page.locator("#walk-start").click();
  await assertPiecesMatchFen(page, "blunder-start");
  await page.locator("#walk-next").click();
  await assertPiecesMatchFen(page, "blunder-1");
  await expect(page.locator("#walk-caption")).toContainText("Qxe5+");
  await expect(page.locator(".board-badge")).toHaveAttribute("data-badge", "blunder");
  await page.locator("#walk-next").click();
  await assertPiecesMatchFen(page, "blunder-2");
  await expect(page.locator("#walk-caption")).toContainText("Nxe5");
  await expect(page.locator("#walk-caption")).toContainText("captures the queen on e5");
  // Walk the "best" alternative instead.
  await page.locator("#walk-exit").click();
  await expectBackInGame(page, ply, "blunder");
  await page.locator("#walk-line").selectOption("best");
  await page.locator("#walk-start").click();
  await expect(page.locator("#walk-label")).toContainText(/would do/);
  await page.locator("#walk-next").click();
  await assertPiecesMatchFen(page, "blunder-best-1");
  await page.locator("#walk-exit").click();
  await expectBackInGame(page, ply, "blunder-best");

  // Good moves are explained too (and use the plain best-move arrow style).
  await page.evaluate(() => window.__chessReview.goTo(2, { instant: true }));
  await expect(page.locator("#explain-headline")).toBeVisible();
  expect((await page.locator("#explain-summary").innerText()).length).toBeGreaterThan(30);
  expect(errors).toEqual([]);
});

test.describe("explain on a phone", () => {
  test.use(phoneUse(devices["iPhone 13"]));
  test("iPhone: walk-through controls stay visible next to the board and nothing overflows", async ({ page }) => {
    await analyzePgn(page, blunderPgn, "12");
    const ply = await plyOf(page, "Qxe5+", 3, "w");
    await page.evaluate((p) => window.__chessReview.goTo(p, { instant: true }), ply);
    await page.locator("#explain-card").scrollIntoViewIfNeeded();
    await expect(page.locator("#explain-headline")).toBeVisible();
    await page.locator("#walk-start").tap();
    await expect(page.locator("#walk-bar")).toBeVisible();
    await assertPiecesMatchFen(page, "phone-start");
    await page.locator("#walk-next").tap();
    await assertPiecesMatchFen(page, "phone-1");
    // The board and the walk bar are both on screen at once.
    const vh = await page.evaluate(() => window.innerHeight);
    const boardBox = await page.locator("#board").boundingBox();
    const barBox = await page.locator("#walk-bar").boundingBox();
    expect(boardBox.y).toBeGreaterThanOrEqual(-1);
    expect(barBox.y).toBeGreaterThan(boardBox.y);
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(vh + 1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: resolve(root, "screenshot-explain-mobile.png") });
    await page.locator("#walk-exit").tap();
    await expectBackInGame(page, ply, "phone");
  });
});

// ---------------------------------------------------------------------------
// Estimated game rating
// ---------------------------------------------------------------------------

test("Game rating renders for both players, with PGN ratings when present", async ({ page }) => {
  const rated = fischerPgn.replace('[White "Donald Byrne"]', '[White "Donald Byrne"]\n[WhiteElo "2320"]\n[BlackElo "2400"]');
  await analyzePgn(page, rated, "12");
  for (const side of ["white", "black"]) {
    await expect(page.locator(`#${side}-rating`)).toHaveText(/^≈ \d{3,4}$/);
    await expect(page.locator(`#${side}-rating-range`)).toHaveText(/^likely \d+–\d+$/);
  }
  await expect(page.locator("#white-rating-actual")).toHaveText("PGN rating: 2320");
  await expect(page.locator("#black-rating-actual")).toHaveText("PGN rating: 2400");
  const ratings = await page.evaluate(() => window.__chessReview.getState().ratings);
  expect(ratings.w.rating).toBeGreaterThanOrEqual(100);
  expect(ratings.b.rating).toBeLessThanOrEqual(3200);
  // Info button explains that it is an estimate.
  await page.locator("[data-rating-info]").first().click();
  await expect(page.locator("#rating-note")).toBeVisible();
  await expect(page.locator("#rating-note")).toContainText(/not chess.com/i);
  await page.locator(".players").screenshot({ path: resolve(root, "screenshot-rating.png") });

  // The blunder demo is short; White hung the queen.
  await analyzePgn(page, blunderPgn, "12");
  const demo = await page.evaluate(() => window.__chessReview.getState().ratings);
  await expect(page.locator("#white-rating-actual")).toBeHidden();
  if (demo.w.rating != null) expect(demo.w.rating).toBeLessThan(1500);
  await expect(page.locator("#white-rating")).toBeVisible();
});

test.describe("game rating on a phone", () => {
  test.use(phoneUse(devices["iPhone 13"]));
  test("iPhone: rating summary fits without horizontal overflow", async ({ page }) => {
    await analyzePgn(page, fischerPgn, "12");
    await expect(page.locator("#white-rating")).toHaveText(/^≈ \d{3,4}$/);
    await expect(page.locator("#black-rating")).toHaveText(/^≈ \d{3,4}$/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const a = await page.locator("#white-rating").boundingBox();
    const b = await page.locator("#black-rating").boundingBox();
    // A long name ("Robert James Fischer") may wrap onto two lines, pushing that card's rating down.
    expect(Math.abs(a.y - b.y)).toBeLessThan(40);
    for (const box of [a, b]) expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    await page.locator(".players").screenshot({ path: resolve(root, "screenshot-rating-mobile.png") });
  });
});
