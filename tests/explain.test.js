import { test } from "node:test";
import assert from "node:assert/strict";
import { Chess } from "../vendor/chess.js";
import { expectedPoints, flipScore } from "../js/classify.js";
import {
  buildWalkSteps,
  captureOffers,
  explainMove,
  forkTargets,
  hangingPieces,
  lineMaterial,
  lineText,
  replayLine,
} from "../js/explain.js";

/** Build the {move, ...} record the app passes in, from a position and a UCI move. */
function moveRecord(fenBefore, uci, moveNumber) {
  const c = new Chess(fenBefore);
  const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return {
    san: m.san,
    uci,
    from: m.from,
    to: m.to,
    color: m.color,
    piece: m.piece,
    captured: m.captured || null,
    flags: m.flags,
    fenBefore,
    fenAfter: c.fen(),
    moveNumber: moveNumber ?? 1,
  };
}

function review(classification, extra = {}) {
  const bestScore = extra.bestScore || { cp: 30 };
  const playedScore = extra.playedScore || { cp: 20 };
  const bestEP = expectedPoints(bestScore);
  const playedEP = expectedPoints(playedScore);
  return {
    classification,
    bestEP,
    playedEP,
    epLoss: Math.max(0, bestEP - playedEP),
    secondEP: null,
    isEngineBest: false,
    bestUci: "e2e4",
    bestPv: ["e2e4", "e7e5"],
    bestScore,
    playedScore,
    materialOffer: 0,
    ...extra,
  };
}

const allText = (exp) => [exp.headline, exp.summary, ...exp.paragraphs, ...exp.facts.map((f) => f.text)].join("\n");

// --- Fixtures --------------------------------------------------------------

// Blunder demo: 1. e4 e5 2. Qh5 Nc6 3. Qxe5+?? Nxe5
const blunderFen = (() => {
  const c = new Chess();
  for (const san of ["e4", "e5", "Qh5", "Nc6"]) c.move(san);
  return c.fen();
})();

// Byrne vs Fischer, 17...Be6!! (Black to move)
const fischerFen = "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17";
const fischerPv = "g4e6 c5b6 e6c4 f1g1 c3e2 g1f1 e2d4 f1g1 d4c2".split(" ");

function blunderExplanation() {
  const move = moveRecord(blunderFen, "h5e5", 3);
  const bestScore = { cp: 40 };
  const playedScore = { cp: -820 };
  return explainMove({
    move,
    review: review("blunder", { bestUci: "g1f3", bestPv: ["g1f3", "g8f6"], bestScore, playedScore }),
    linesBefore: [{ score: bestScore, pv: ["g1f3", "g8f6"] }],
    linesAfter: [{ score: flipScore(playedScore), pv: ["c6e5", "g1f3"] }],
    prevClassification: "good",
    names: { mover: "White", opponent: "Black" },
  });
}

function fischerExplanation() {
  const move = moveRecord(fischerFen, "g4e6", 17);
  const bestScore = { cp: 40 };
  const playedScore = { cp: 30 };
  return explainMove({
    move,
    review: review("brilliant", {
      isEngineBest: true,
      bestUci: "g4e6",
      bestPv: fischerPv,
      bestScore,
      playedScore,
      materialOffer: 6,
      secondEP: expectedPoints({ cp: -250 }),
    }),
    linesBefore: [
      { score: bestScore, pv: fischerPv },
      { score: { cp: -250 }, pv: ["g4d7"] },
    ],
    linesAfter: [{ score: flipScore(playedScore), pv: fischerPv.slice(1) }],
    prevClassification: "good",
    names: { mover: "Fischer", opponent: "Byrne" },
  });
}

// --- Board facts -----------------------------------------------------------

test("forkTargets finds a real knight fork and nothing for a quiet move", () => {
  const fork = forkTargets("r3k3/2N5/8/8/8/8/8/4K3 b - - 0 1", "c7", "w");
  assert.ok(fork, "Nc7+ attacks king and rook");
  assert.deepEqual(fork.targets.map((t) => t.square).sort(), ["a8", "e8"]);
  assert.equal(forkTargets("r3k3/8/8/8/8/8/2N5/4K3 w - - 0 1", "c2", "w"), null);
});

test("hangingPieces flags an attacked, undefended piece and a piece attacked by a cheaper one", () => {
  // White queen on e5 attacked by the c6 knight; nothing defends it.
  const c = new Chess(blunderFen);
  c.move("Qxe5+");
  const hung = hangingPieces(c.fen(), "w");
  assert.equal(hung.length, 1);
  assert.equal(hung[0].type, "q");
  assert.equal(hung[0].square, "e5");
  assert.equal(hung[0].reason, "undefended");
  // The start position has nothing en prise.
  assert.deepEqual(hangingPieces(new Chess().fen(), "w"), []);
});

test("captureOffers sees the queen Fischer offers and the cheapest recapture", () => {
  const c = new Chess(fischerFen);
  c.move("Be6");
  const offers = captureOffers(c.fen(), "b");
  assert.equal(offers[0].san, "Bxb6");
  assert.equal(offers[0].captured, "q");
  assert.equal(offers[0].recaptureSan, "axb6");
  assert.equal(offers[0].netLoss, 6);
});

test("replayLine stops at an illegal move instead of throwing, and lineText numbers moves", () => {
  const { steps } = replayLine(new Chess().fen(), ["e2e4", "e7e5", "a1a8", "g1f3"]);
  assert.equal(steps.length, 2);
  assert.equal(lineText(steps), "1. e4 e5");
  const black = replayLine(fischerFen, ["g4e6", "c5b6"]).steps;
  assert.equal(lineText(black), "17... Be6 18. Bxb6");
  assert.deepEqual(replayLine("not a fen", ["e2e4"]).steps, []);
});

test("lineMaterial counts settled captures and ignores an exchange the line left unfinished", () => {
  const c = new Chess(blunderFen);
  c.move("Qxe5+");
  const settled = replayLine(c.fen(), ["c6e5"]).steps;
  assert.equal(lineMaterial(c.fen(), settled, "w").net, -9, "queen lost, nothing recaptures");
  // Be6 Bxb6 and then the line stops: axb6 is pending, so nothing is counted.
  const open = replayLine(fischerFen, ["g4e6", "c5b6"]).steps;
  const m = lineMaterial(fischerFen, open, "b");
  assert.equal(m.net, 0);
});

// --- Explanations ----------------------------------------------------------

test("Blunder: names the refutation, the hung queen, the material and the better move", () => {
  const exp = blunderExplanation();
  const text = allText(exp);
  assert.match(exp.headline, /^Blunder/);
  assert.match(text, /Nxe5/, "mentions the refutation");
  assert.match(text, /queen on e5/, "mentions the hung queen");
  assert.match(text, /no defender/);
  assert.match(text, /loses about 8 points/);
  assert.match(text, /Better was Nf3/);
  assert.equal(exp.replySan, "Nxe5");
  assert.equal(exp.bestSan, "Nf3");
  // Evidence numbers come from the engine data we passed in.
  assert.equal(exp.numbers.winBefore, Math.round(expectedPoints({ cp: 40 }) * 100));
  assert.ok(exp.numbers.winChange < -40);
});

test("Blunder: arrows are played / best / threat and the walk-through lines are correct", () => {
  const exp = blunderExplanation();
  assert.deepEqual(
    exp.arrows.map((a) => a.kind),
    ["best", "played", "threat"]
  );
  const [best, played, threat] = exp.arrows;
  assert.deepEqual([best.from, best.to], ["g1", "f3"]);
  assert.deepEqual([played.from, played.to], ["h5", "e5"]);
  assert.deepEqual([threat.from, threat.to], ["c6", "e5"]);
  assert.equal(exp.defaultLine, "played");
  assert.deepEqual(exp.lines.map((l) => l.id), ["played", "best"]);
  assert.deepEqual(exp.lines[0].ucis, ["h5e5", "c6e5", "g1f3"]);
  assert.equal(exp.lines[0].startFen, blunderFen);
});

test("Brilliant: explains the verified sacrifice and does not draw a separate 'played' arrow", () => {
  const exp = fischerExplanation();
  const text = allText(exp);
  assert.match(exp.headline, /^Brilliant/);
  assert.match(text, /Bxb6/);
  assert.match(text, /queen on b6/);
  assert.match(text, /axb6/);
  assert.match(text, /net offer of 6 points/);
  assert.deepEqual(exp.arrows.map((a) => a.kind), ["best", "threat"]);
  assert.equal(exp.defaultLine, "best");
  assert.equal(exp.lines.length, 1);
  assert.equal(exp.moveLabel, "17...Be6");
});

test("Great: reports the runner-up and the win-chance gap from the engine data", () => {
  const bestScore = { cp: 150 };
  const second = { cp: -400 };
  const move = moveRecord(new Chess().fen(), "e2e4");
  const exp = explainMove({
    move,
    review: review("great", { isEngineBest: true, bestUci: "e2e4", bestScore, playedScore: bestScore, secondEP: expectedPoints(second) }),
    linesBefore: [
      { score: bestScore, pv: ["e2e4", "e7e5"] },
      { score: second, pv: ["d2d4"] },
    ],
    linesAfter: [{ score: flipScore(bestScore), pv: ["e7e5"] }],
    names: { mover: "White", opponent: "Black" },
  });
  const text = allText(exp);
  assert.match(exp.headline, /^Great/);
  assert.match(text, /next-best alternative, d4/);
  assert.match(text, /from 63% to 19%/);
});

test("Miss: ties the missed chance to the opponent's previous mistake and the best move", () => {
  const bestScore = { cp: 500 };
  const playedScore = { cp: 40 };
  const move = moveRecord(new Chess().fen(), "a2a3");
  const exp = explainMove({
    move,
    review: review("miss", { bestUci: "e2e4", bestPv: ["e2e4", "e7e5"], bestScore, playedScore }),
    linesBefore: [{ score: bestScore, pv: ["e2e4", "e7e5"] }],
    linesAfter: [{ score: flipScore(playedScore), pv: ["e7e5"] }],
    prevClassification: "blunder",
    names: { mover: "White", opponent: "Black" },
  });
  const text = allText(exp);
  assert.match(exp.headline, /^Miss/);
  assert.match(text, /Black's previous move was a blunder/);
  assert.match(text, /e4/);
  assert.match(text, /86%/);
});

test("Mate scores from the engine are reported, and mating moves say so", () => {
  const move = moveRecord(blunderFen, "h5e5", 3);
  const exp = explainMove({
    move,
    review: review("blunder", { bestScore: { cp: 40 }, playedScore: { mate: -2 } }),
    linesBefore: [{ score: { cp: 40 }, pv: ["g1f3"] }],
    linesAfter: [{ score: { mate: 2 }, pv: ["c6e5"] }],
    names: { mover: "White", opponent: "Black" },
  });
  assert.match(allText(exp), /forced mate against White in 2/);
  assert.match(allText(exp), /faces a forced mate in 2/);

  const mate = moveRecord("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "a1a8", 1);
  const mexp = explainMove({
    move: mate,
    review: review("best", { isEngineBest: true, bestUci: "a1a8", bestPv: ["a1a8"], bestScore: { mate: 1 }, playedScore: { cp: 0 } }),
    linesBefore: [{ score: { mate: 1 }, pv: ["a1a8"] }],
    linesAfter: [],
    names: { mover: "White", opponent: "Black" },
  });
  assert.match(allText(mexp), /delivers checkmate/);
  assert.equal(mexp.arrows.find((a) => a.kind === "threat"), undefined);
});

test("Every classification produces clean text with arrows and no broken values", () => {
  const classes = ["brilliant", "great", "best", "excellent", "good", "book", "inaccuracy", "mistake", "miss", "blunder"];
  const start = new Chess().fen();
  const move = moveRecord(start, "a2a3");
  for (const cls of classes) {
    const exp = explainMove({
      move,
      review: review(cls, { bestScore: { cp: 300 }, playedScore: { cp: 60 }, secondEP: 0.3 }),
      linesBefore: [
        { score: { cp: 300 }, pv: ["e2e4", "e7e5"] },
        { score: { cp: 100 }, pv: ["d2d4"] },
      ],
      linesAfter: [{ score: { cp: -60 }, pv: ["e7e5", "g1f3"] }],
      prevClassification: cls === "miss" ? "mistake" : "best",
      names: { mover: "White", opponent: "Black" },
    });
    const text = allText(exp);
    assert.equal(exp.classification, cls);
    assert.ok(exp.headline.length > 5, cls);
    assert.ok(exp.summary.length > 20, cls);
    assert.ok(exp.arrows.length >= 2, `${cls} has arrows`);
    assert.ok(exp.lines.length >= 1, `${cls} has a line to walk through`);
    assert.doesNotMatch(text, /undefined|NaN|null|\[object/, `${cls}: ${text}`);
  }
});

test("Book moves say they are a known opening move", () => {
  const exp = explainMove({
    move: moveRecord(new Chess().fen(), "e2e4"),
    review: review("book", { isEngineBest: true, bestScore: { cp: 30 }, playedScore: { cp: 30 } }),
    linesBefore: [{ score: { cp: 30 }, pv: ["e2e4", "e7e5"] }],
    linesAfter: [{ score: { cp: -30 }, pv: ["e7e5"] }],
    names: { mover: "White", opponent: "Black" },
  });
  assert.match(exp.summary, /opening/i);
});

test("No invented tactics: a quiet move never claims forks, sacrifices, hanging pieces or mates", () => {
  for (const cls of ["best", "excellent", "good", "inaccuracy"]) {
    const exp = explainMove({
      move: moveRecord(new Chess().fen(), "e2e4"),
      review: review(cls, { isEngineBest: cls === "best", bestUci: cls === "best" ? "e2e4" : "d2d4", bestPv: cls === "best" ? ["e2e4", "e7e5"] : ["d2d4", "d7d5"] }),
      linesBefore: [{ score: { cp: 30 }, pv: ["d2d4", "d7d5"] }],
      linesAfter: [{ score: { cp: -20 }, pv: ["e7e5", "g1f3"] }],
      names: { mover: "White", opponent: "Black" },
    });
    // (The honest "could not tie this to ... fork" fallback sentence is allowed to name the words.)
    const text = allText(exp).replace(/I could not tie this to a single capture, check or fork\./, "");
    assert.doesNotMatch(text, /fork|sacrific|en prise|no defender|checkmate|forced mate|hang/i, cls);
    assert.equal(exp.facts.filter((f) => ["fork", "hanging", "sacrifice", "mate"].includes(f.kind)).length, 0, cls);
  }
});

test("An inaccuracy with no verifiable tactic says so instead of making one up", () => {
  const exp = explainMove({
    move: moveRecord(new Chess().fen(), "a2a3"),
    review: review("inaccuracy", { bestScore: { cp: 60 }, playedScore: { cp: -20 } }),
    linesBefore: [{ score: { cp: 60 }, pv: ["e2e4", "e7e5"] }],
    linesAfter: [{ score: { cp: 20 }, pv: ["e7e5"] }],
    names: { mover: "White", opponent: "Black" },
  });
  assert.match(allText(exp), /could not tie this to a single capture, check or fork/);
});

// --- Walk-through ------------------------------------------------------------

test("buildWalkSteps returns a start position plus one captioned, animatable step per move", () => {
  const exp = fischerExplanation();
  const line = exp.lines[0];
  const steps = buildWalkSteps(line.startFen, line.ucis, { highlightFirst: line.highlightFirst });
  assert.equal(steps.length, line.ucis.length + 1);
  assert.equal(steps[0].fen, fischerFen);
  assert.equal(steps[0].move, null);
  assert.match(steps[0].caption, /Black to move/);
  assert.match(steps[1].caption, /Be6/);
  assert.match(steps[1].caption, /the move being reviewed/);
  assert.match(steps[2].caption, /Bxb6 — White captures the queen on b6/);
  // Each step carries what the board needs to animate it, and the FENs chain.
  for (let i = 1; i < steps.length; i++) {
    const s = steps[i];
    assert.ok(s.move.from && s.move.to && s.move.color && s.move.flags !== undefined);
    assert.equal(s.move.fenBefore, steps[i - 1].fen);
    assert.equal(s.fen, s.move.fenAfter);
    assert.ok(s.caption.length > 10);
  }
  assert.match(steps.at(-1).caption, /End of the engine line/);
});
