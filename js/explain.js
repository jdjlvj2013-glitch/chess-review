/**
 * Plain-English move explanations.
 *
 * Everything here is grounded in two things only:
 *   1. the engine data the app already computes (scores, principal
 *      variations, the 2nd-best alternative), and
 *   2. facts that chess.js can verify on the actual board (captures, checks,
 *      attacked/undefended pieces, forks, material along a line).
 *
 * Nothing is claimed unless it was checked. When no concrete tactic explains
 * an engine preference the text says so instead of inventing one.
 *
 * This module has no DOM access so it can be unit-tested in Node.
 */
import { Chess } from "../vendor/chess.js";
import {
  CLASS_META,
  EP_LEVEL,
  PIECE_VALUE,
  expectedPoints,
  flipScore,
  formatScore,
  materialNet,
} from "./classify.js";

export const PIECE_NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
export const MAX_LINE_PLIES = 10;

const other = (c) => (c === "w" ? "b" : "w");
const sideName = (c) => (c === "w" ? "White" : "Black");
const pieceName = (t) => PIECE_NAMES[t] || "piece";
const pct = (ep) => `${Math.round(ep * 100)}%`;
const pts = (n) => `${n} point${Math.abs(n) === 1 ? "" : "s"}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const valueOf = (t) => (t === "k" ? 100 : PIECE_VALUE[t] || 0);

function uciParts(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined };
}

function signedPct(delta) {
  const v = Math.round(delta * 100);
  return `${v > 0 ? "+" : ""}${v} point${Math.abs(v) === 1 ? "" : "s"}`;
}
const halfMoves = (n) => `${n} half-move${n === 1 ? "" : "s"}`;

/** Score from the mover's point of view -> White's point of view. */
function toWhite(score, color) {
  if (!score) return null;
  return color === "w" ? score : flipScore(score);
}

/**
 * Play a UCI line from `fen`. Stops quietly at the first illegal move so a
 * bad or truncated engine line can never throw. Each step carries everything
 * the board needs to animate it.
 */
export function replayLine(fen, ucis, maxPlies = MAX_LINE_PLIES) {
  const steps = [];
  let chess;
  try {
    chess = new Chess(fen);
  } catch {
    return { steps, truncated: false };
  }
  const list = (ucis || []).slice(0, maxPlies);
  for (const uci of list) {
    const { from, to, promotion } = uciParts(uci);
    const moveNumber = chess.moveNumber();
    const fenBefore = chess.fen();
    let mv;
    try {
      mv = chess.move({ from, to, promotion });
    } catch {
      mv = null;
    }
    if (!mv) break;
    const enPassant = mv.flags.includes("e");
    steps.push({
      uci,
      san: mv.san,
      from: mv.from,
      to: mv.to,
      color: mv.color,
      piece: mv.piece,
      captured: mv.captured || null,
      promotion: mv.promotion || null,
      flags: mv.flags,
      enPassant,
      capturedSquare: enPassant ? mv.to[0] + mv.from[1] : mv.captured ? mv.to : null,
      moveNumber,
      fenBefore,
      fenAfter: chess.fen(),
      check: chess.isCheck(),
      mate: chess.isCheckmate(),
    });
  }
  return { steps, truncated: (ucis || []).length > list.length };
}

/** "17... Be6 18. Qxc3 Qxc5" style text for a replayed line. */
export function lineText(steps, maxPlies = 8) {
  const parts = [];
  steps.slice(0, maxPlies).forEach((s, i) => {
    if (s.color === "w") parts.push(`${s.moveNumber}. ${s.san}`);
    else parts.push(i === 0 ? `${s.moveNumber}... ${s.san}` : s.san);
  });
  if (steps.length > maxPlies) parts.push("…");
  return parts.join(" ");
}

/**
 * Pieces of `color` that are en prise on this board: attacked by the other
 * side and either undefended, or attacked by something worth less. This is
 * attack geometry from chess.js (pins are not considered).
 */
export function hangingPieces(fen, color) {
  const out = [];
  let chess;
  try {
    chess = new Chess(fen);
  } catch {
    return out;
  }
  const enemy = other(color);
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color || sq.type === "k") continue;
      const attackers = chess.attackers(sq.square, enemy);
      if (!attackers.length) continue;
      const defenders = chess.attackers(sq.square, color);
      const attackerPieces = attackers.map((a) => ({ square: a, type: chess.get(a).type }));
      const cheapest = Math.min(...attackerPieces.map((a) => valueOf(a.type)));
      const value = valueOf(sq.type);
      if (!defenders.length) {
        out.push({ square: sq.square, type: sq.type, attackers: attackerPieces, reason: "undefended" });
      } else if (cheapest < value) {
        out.push({ square: sq.square, type: sq.type, attackers: attackerPieces, reason: "cheaper-attacker" });
      }
    }
  }
  out.sort((a, b) => valueOf(b.type) - valueOf(a.type));
  return out;
}

/** Pieces of `color` that were en prise before a move and are not any more. */
export function rescuedPieces(fenBefore, fenAfter, color, from, to) {
  const before = hangingPieces(fenBefore, color);
  if (!before.length) return [];
  const after = new Set(hangingPieces(fenAfter, color).map((h) => h.square));
  return before.filter((h) => !after.has(h.square === from ? to : h.square));
}

/**
 * Every capture the side to move at `fen` has against `moverColor`, with the
 * cheapest recapture checked by actually playing it. Sorted by net material
 * the mover would lose (captured value minus the recaptured piece's value).
 */
export function captureOffers(fen, moverColor) {
  const out = [];
  let chess;
  try {
    chess = new Chess(fen);
  } catch {
    return out;
  }
  if (chess.turn() === moverColor) return out;
  for (const m of chess.moves({ verbose: true })) {
    if (!m.captured) continue;
    const before = materialNet(chess, moverColor);
    chess.move(m);
    let recapture = null;
    const recaps = chess.moves({ verbose: true }).filter((r) => r.to === m.to && r.captured);
    recaps.sort((a, b) => valueOf(a.piece) - valueOf(b.piece));
    if (recaps.length) recapture = recaps[0];
    let after;
    if (recapture) {
      chess.move(recapture);
      after = materialNet(chess, moverColor);
      chess.undo();
    } else {
      after = materialNet(chess, moverColor);
    }
    chess.undo();
    out.push({
      san: m.san,
      from: m.from,
      to: m.to,
      captured: m.captured,
      capturer: m.piece,
      recaptureSan: recapture ? recapture.san : null,
      recapturePiece: recapture ? recapture.piece : null,
      netLoss: before - after,
    });
  }
  out.sort((a, b) => b.netLoss - a.netLoss || valueOf(b.captured) - valueOf(a.captured));
  return out;
}

/**
 * Does the piece of `color` standing on `square` attack two or more enemy
 * pieces that are worth winning (the king, something more valuable than the
 * forking piece, or something undefended)? Returns the targets, or null.
 */
export function forkTargets(fen, square, color) {
  let chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const forker = chess.get(square);
  if (!forker || forker.color !== color || forker.type === "k") return null;
  const enemy = other(color);
  const targets = [];
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== enemy) continue;
      if (!chess.attackers(sq.square, color).includes(square)) continue;
      const defended = chess.attackers(sq.square, enemy).length > 0;
      // A fork target is the king, something worth more than the forking
      // piece, or an undefended piece (not a mere pawn).
      const worth =
        sq.type === "k" ||
        valueOf(sq.type) > valueOf(forker.type) ||
        (!defended && valueOf(sq.type) >= 3);
      if (worth) targets.push({ square: sq.square, type: sq.type });
    }
  }
  return targets.length >= 2 ? { forker: forker.type, square, targets } : null;
}

/**
 * Material change for `color` along a line, from the first position to the
 * end of the line. Trailing captures that can still be recaptured are
 * dropped so a line cut off in the middle of an exchange is not reported as
 * a loss (or gain) that a recapture would have undone.
 */
export function lineMaterial(fen, steps, color) {
  let start;
  try {
    start = materialNet(new Chess(fen), color);
  } catch {
    return null;
  }
  const use = steps.slice();
  // A capture the other side can answer on the same square is an exchange
  // that the line (cut off by the engine) never finished, so leave it out.
  // A capture that cannot be recaptured is settled and stays in.
  while (use.length) {
    const last = use[use.length - 1];
    if (!last.captured || last.mate) break;
    let recapturable = false;
    try {
      recapturable = new Chess(last.fenAfter).moves({ verbose: true }).some((m) => m.to === last.to && m.captured);
    } catch {
      recapturable = true;
    }
    if (!recapturable) break;
    use.pop();
  }
  if (!use.length) return { net: 0, plies: 0, captures: [], mate: false };
  const end = new Chess(use[use.length - 1].fenAfter);
  return {
    net: materialNet(end, color) - start,
    plies: use.length,
    captures: use.filter((s) => s.captured).map((s) => s.san),
    mate: Boolean(use[use.length - 1].mate),
  };
}

function materialSentence(mat, subject, steps) {
  if (!mat || !mat.plies || mat.net === 0) return null;
  const n = Math.abs(mat.net);
  const verb = mat.net > 0 ? "wins" : "loses";
  const shown = steps.slice(0, mat.plies);
  return `Along the engine's line (${lineText(shown, 8)}), ${subject} ${verb} about ${pts(n)} of material within ${halfMoves(mat.plies)}.`;
}

function listPieces(items) {
  const names = items.map((t) => `the ${pieceName(t.type)} on ${t.square}`);
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function moveBits(step) {
  const bits = [];
  if (step.flags.includes("k")) bits.push("castles kingside");
  else if (step.flags.includes("q")) bits.push("castles queenside");
  if (step.captured) {
    bits.push(
      step.enPassant
        ? `captures a pawn en passant on ${step.capturedSquare}`
        : `captures the ${pieceName(step.captured)} on ${step.to}`
    );
  }
  if (step.promotion) bits.push(`promotes to a ${pieceName(step.promotion)}`);
  if (step.mate) bits.push("delivers checkmate");
  else if (step.check) bits.push("gives check");
  return bits;
}

function standing(score, ep, name) {
  if (score && score.mate != null && score.mate > 0) return `${name} has a forced mate in ${score.mate}`;
  if (score && score.mate != null && score.mate < 0) return `${name} faces a forced mate in ${Math.abs(score.mate)}`;
  if (ep >= 0.9) return `${name} is completely winning`;
  if (ep >= 0.75) return `${name} is winning`;
  if (ep >= 0.6) return `${name} is clearly better`;
  if (ep >= 0.52) return `${name} is slightly better`;
  if (ep >= 0.48) return `the position is about equal`;
  if (ep >= 0.4) return `${name} is slightly worse`;
  if (ep >= 0.25) return `${name} is clearly worse`;
  if (ep >= 0.1) return `${name} is losing`;
  return `${name} is completely lost`;
}

function materialTally(fen) {
  try {
    const net = materialNet(new Chess(fen), "w");
    if (net === 0) return "Material is even.";
    return `${net > 0 ? "White" : "Black"} is up ${pts(Math.abs(net))} in material.`;
  } catch {
    return "";
  }
}

/**
 * Captions for a walk-through of `ucis` from `startFen`. Step 0 is the
 * starting position; step k is the board after the k-th move.
 */
export function buildWalkSteps(startFen, ucis, { headline = "", highlightFirst = false, names = {} } = {}) {
  const { steps } = replayLine(startFen, ucis);
  let first;
  try {
    first = new Chess(startFen).turn();
  } catch {
    first = "w";
  }
  const nm = (c) => (c === "w" ? names.white || "White" : names.black || "Black");
  const out = [
    {
      index: 0,
      fen: startFen,
      move: null,
      caption: `${headline ? headline + " " : ""}Start: ${nm(first)} to move. ${materialTally(startFen)}`.trim(),
    },
  ];
  steps.forEach((s, i) => {
    const bits = moveBits(s);
    let text = `${s.moveNumber}${s.color === "w" ? "." : "..."} ${s.san} — ${nm(s.color)} ${bits.length ? bits.join(" and ") : `moves the ${pieceName(s.piece)} to ${s.to}`}.`;
    // Only mention pieces this move newly put in danger.
    const hungBefore = new Set(hangingPieces(s.fenBefore, s.color).map((h) => (h.square === s.from ? s.to : h.square)));
    const hang = hangingPieces(s.fenAfter, s.color).filter((h) => !s.mate && !hungBefore.has(h.square));
    if (hang.length) {
      const h = hang[0];
      const att = [...new Set(h.attackers.map((a) => pieceName(a.type)))].join(" or ");
      text += ` The ${pieceName(h.type)} on ${h.square} is now ${h.reason === "undefended" ? "attacked with no defender" : "attacked by a cheaper piece"} (${att}).`;
    }
    text += ` ${materialTally(s.fenAfter)}`;
    if (highlightFirst && i === 0) text += " ← the move being reviewed.";
    if (i === steps.length - 1) text += " (End of the engine line.)";
    out.push({ index: i + 1, fen: s.fenAfter, move: s, caption: text.trim() });
  });
  return out;
}

function altSan(fen, line) {
  if (!line || !line.pv || !line.pv.length) return null;
  const { steps } = replayLine(fen, [line.pv[0]], 1);
  return steps[0] || null;
}

/**
 * Build the explanation for one move.
 *
 * @param {object} input
 * @param {object} input.move       {san, uci, from, to, color, piece, captured, flags, fenBefore, fenAfter, moveNumber}
 * @param {object} input.review     classification result plus bestUci, bestPv, bestScore, playedScore, materialOffer
 * @param {Array}  input.linesBefore engine lines for the position before the move [{score, pv}]
 * @param {Array}  input.linesAfter  engine lines for the position after the move (opponent to move)
 * @param {string|null} input.prevClassification classification of the opponent's previous move
 * @param {{mover:string, opponent:string}} input.names
 */
export function explainMove(input) {
  const { move, review } = input;
  const linesBefore = input.linesBefore || [];
  const linesAfter = input.linesAfter || [];
  const prevClass = input.prevClassification || null;
  const color = move.color;
  const P = input.names?.mover || sideName(color);
  const O = input.names?.opponent || sideName(other(color));
  const cls = review.classification;
  const meta = CLASS_META[cls] || { label: cls, color: "#888" };
  const moveLabel = `${move.moveNumber}${color === "w" ? "." : "..."}${move.san}`;
  const checkmated = /#$/.test(move.san);

  const bestEP = review.bestEP ?? expectedPoints(review.bestScore);
  const playedScore = checkmated ? { mate: 1 } : review.playedScore;
  const playedEP = checkmated ? 1 : review.playedEP ?? expectedPoints(playedScore);
  const delta = playedEP - bestEP;
  const loss = review.epLoss ?? Math.max(0, bestEP - playedEP);

  // --- lines -------------------------------------------------------------
  const bestUci = review.bestUci || linesBefore[0]?.pv?.[0] || "";
  const bestPvUcis = review.bestPv?.length ? review.bestPv : linesBefore[0]?.pv || (bestUci ? [bestUci] : []);
  const bestLine = replayLine(move.fenBefore, bestPvUcis);
  const bestStep = bestLine.steps[0] && bestLine.steps[0].uci === bestUci ? bestLine.steps[0] : null;
  const isBest = Boolean(review.isEngineBest || (bestUci && bestUci === move.uci));
  const afterPv = linesAfter[0]?.pv || [];
  const replyLine = replayLine(move.fenAfter, checkmated ? [] : afterPv);
  const reply = replyLine.steps[0] || null;
  const playedLine = replayLine(move.fenBefore, [move.uci, ...(checkmated ? [] : afterPv)]);
  const afterScoreOpp = linesAfter[0]?.score || null; // opponent's point of view

  const facts = [];
  const paragraphs = [];
  const addFact = (kind, text) => {
    if (text && !facts.some((f) => f.text === text)) facts.push({ kind, text });
  };

  // --- numbers -----------------------------------------------------------
  const evBeforeW = formatScore(toWhite(review.bestScore, color), { whitePov: true });
  const evAfterW = checkmated
    ? "checkmate"
    : formatScore(toWhite(playedScore, color), { whitePov: true });
  const numbers = {
    evalBefore: evBeforeW,
    evalAfter: evAfterW,
    winBefore: Math.round(bestEP * 100),
    winAfter: Math.round(playedEP * 100),
    winChange: Math.round(delta * 100),
  };
  addFact(
    "eval",
    `Evaluation (White's view): ${evBeforeW} before the move → ${evAfterW} after. ${P}'s win chance goes ${pct(bestEP)} → ${pct(playedEP)} (${signedPct(delta)}).`
  );

  // --- verified facts about the played move -----------------------------
  const playedBits = moveBits({ ...move, mate: checkmated, check: /[+#]$/.test(move.san), enPassant: move.flags?.includes("e"), capturedSquare: move.capturedSquare || move.to });
  if (playedBits.length) addFact("move", `${moveLabel} ${playedBits.join(" and ")}.`);

  // Only report pieces the move newly put in danger (or that the engine's reply
  // actually takes), not ones that were already attacked before it.
  const hungBefore = new Set(hangingPieces(move.fenBefore, color).map((h) => (h.square === move.from ? move.to : h.square)));
  const hangingAfter = checkmated
    ? []
    : hangingPieces(move.fenAfter, color).filter(
        (h) => !hungBefore.has(h.square) || (reply && reply.captured && reply.to === h.square)
      );
  for (const h of hangingAfter.slice(0, 2)) {
    const att = [...new Set(h.attackers.map((a) => pieceName(a.type)))].join(" or ");
    const takes = reply && reply.captured && reply.to === h.square ? ` The engine's best reply, ${reply.san}, takes it.` : "";
    addFact(
      "hanging",
      h.reason === "undefended"
        ? `After ${move.san}, ${P}'s ${pieceName(h.type)} on ${h.square} is attacked by the ${att} and has no defender.${takes}`
        : `After ${move.san}, ${P}'s ${pieceName(h.type)} on ${h.square} is attacked by the ${att}, which is worth less.${takes}`
    );
  }

  const replyFork = reply ? forkTargets(reply.fenAfter, reply.to, other(color)) : null;
  if (replyFork) {
    addFact("fork", `${reply.san} is a fork: the ${pieceName(replyFork.forker)} on ${reply.to} attacks ${listPieces(replyFork.targets)} at once.`);
  }
  const playedFork = !checkmated ? forkTargets(move.fenAfter, move.to, color) : null;
  if (playedFork) {
    addFact("fork", `${move.san} forks ${listPieces(playedFork.targets)}: the ${pieceName(playedFork.forker)} on ${move.to} attacks ${playedFork.targets.length === 2 ? "both" : "all of them"}.`);
  }

  // Mate scores come straight from the engine.
  if (!checkmated && playedScore && playedScore.mate != null && playedScore.mate < 0) {
    addFact("mate", `The engine finds a forced mate against ${P} in ${Math.abs(playedScore.mate)} after ${move.san}.`);
  } else if (!checkmated && playedScore && playedScore.mate != null && playedScore.mate > 0) {
    addFact("mate", `After ${move.san} ${P} has a forced mate in ${playedScore.mate}.`);
  }
  if (!isBest && review.bestScore && review.bestScore.mate != null && review.bestScore.mate > 0 && bestStep) {
    addFact("mate", `${bestStep.san} would have led to a forced mate in ${review.bestScore.mate}.`);
  }

  // Material along the engine's line, counted from before the move so the
  // move's own capture is included.
  const playedMat = playedLine.steps.length ? lineMaterial(move.fenBefore, playedLine.steps, color) : null;
  const bestMat = bestLine.steps.length ? lineMaterial(move.fenBefore, bestLine.steps, color) : null;
  const matText = isBest
    ? materialSentence(bestMat, P, bestLine.steps)
    : materialSentence(playedMat, P, playedLine.steps);
  if (matText && cls !== "brilliant") addFact("material", matText);

  // Reply facts.
  if (reply) {
    const rbits = moveBits(reply);
    const noteworthy = rbits.length > 0 && (reply.captured || reply.check || reply.mate);
    if (noteworthy) addFact("reply", `${O}'s strongest reply is ${reply.san}, which ${rbits.join(" and ")}.`);
    else addFact("reply", `${O}'s strongest reply, according to the engine, is ${reply.san}.`);
    if (afterScoreOpp && afterScoreOpp.mate != null && afterScoreOpp.mate > 0 && !facts.some((f) => f.kind === "mate")) {
      addFact("mate", `${O} has a forced mate in ${afterScoreOpp.mate} from there.`);
    }
  }

  // --- the best move: what it does ---------------------------------------
  const bestFacts = [];
  const rescuedByPlayed = rescuedPieces(move.fenBefore, move.fenAfter, color, move.from, move.to);
  if (bestStep) {
    bestFacts.push(...moveBits(bestStep));
    const fork = forkTargets(bestStep.fenAfter, bestStep.to, color);
    if (fork) bestFacts.push(`forks ${listPieces(fork.targets)}`);
    // Pieces that were under attack and the best move saves (and the played move did not).
    const rescuedByBest = rescuedPieces(move.fenBefore, bestStep.fenAfter, color, bestStep.from, bestStep.to);
    for (const h of rescuedByBest) {
      if (!isBest && rescuedByPlayed.some((r) => r.square === h.square)) continue;
      bestFacts.push(`saves the ${pieceName(h.type)} on ${h.square}, which was under attack`);
    }
  }

  // --- classification specific text ---------------------------------------
  const offers = checkmated ? [] : captureOffers(move.fenAfter, color);
  const topOffer = offers[0] && offers[0].netLoss >= 3 ? offers[0] : null;
  const bestSanText = bestStep ? bestStep.san : null;
  const bestDescribe = bestFacts.length ? ` — it ${bestFacts.join(", and it ")}` : "";
  const afterStanding = standing(playedScore, playedEP, P);
  let headline;
  let summary;

  const bestLineSentence = bestLine.steps.length
    ? `The engine's line: ${lineText(bestLine.steps, 8)}.`
    : null;

  switch (cls) {
    case "brilliant": {
      headline = `Brilliant — ${move.san} is a sound sacrifice`;
      if (topOffer) {
        const recap = topOffer.recaptureSan
          ? `${P} can win the ${pieceName(topOffer.capturer)} back with ${topOffer.recaptureSan}`
          : `${P} cannot immediately recapture`;
        addFact(
          "sacrifice",
          `After ${move.san}, ${O} can take the ${pieceName(topOffer.captured)} on ${topOffer.to} with ${topOffer.san}; ${recap}. That is a net offer of ${pts(topOffer.netLoss)} of material.`
        );
      }
      summary = `${P} gives up material on purpose${topOffer ? ` (${O} can capture the ${pieceName(topOffer.captured)} on ${topOffer.to})` : ""}, and the engine confirms it is sound: ${afterStanding} afterward (${pct(playedEP)}), ${isBest ? "the engine's top choice" : "nearly as good as the engine's top choice"}.`;
      const m = lineMaterial(move.fenBefore, playedLine.steps.length > 1 ? playedLine.steps : bestLine.steps, color);
      if (m && m.plies) {
        paragraphs.push(
          m.net >= 0
            ? `Following the engine's line for ${halfMoves(m.plies)}, ${P} ends ${m.net === 0 ? "level in" : `${pts(m.net)} up in`} material, so the sacrifice is repaid.`
            : `Following the engine's line for ${halfMoves(m.plies)}, ${P} is still ${pts(-m.net)} down in material, yet the engine rates the position at ${pct(playedEP)} for ${P}, so the compensation comes from the position rather than from material.`
        );
      }
      paragraphs.push("Why it earns “Brilliant”: it offers a piece, it is the best or nearly the best move, and it does not leave the position worse.");
      break;
    }
    case "great": {
      headline = `Great — ${move.san} finds the key move`;
      const second = review.secondEP;
      const alt = altSan(move.fenBefore, linesBefore[1]);
      const reasons = [];
      if (second != null) {
        const gap = bestEP - second;
        if (gap >= EP_LEVEL.onlyGoodGap) {
          reasons.push(
            `it is close to the only good move: the next-best alternative${alt ? `, ${alt.san}` : ""}, would drop ${P} from ${pct(bestEP)} to ${pct(second)}`
          );
        }
        if (second <= EP_LEVEL.losing && playedEP >= 0.45) {
          reasons.push(`it saves a position that would otherwise be lost (alternatives leave ${P} around ${pct(second)})`);
        }
        if (second < EP_LEVEL.winning && playedEP >= EP_LEVEL.winning && playedEP - second >= 0.15) {
          reasons.push(`it turns the position into a winning one (${pct(second)} with the next-best move, ${pct(playedEP)} with this one)`);
        }
      }
      summary = reasons.length
        ? `${P}'s ${move.san} stands out because ${reasons.join("; and ")}.`
        : `${P}'s ${move.san} is the engine's choice and clearly stronger than the alternatives.`;
      if (second != null) addFact("alternative", `Engine's runner-up${alt ? `: ${alt.san}` : ""} → win chance ${pct(second)} for ${P}, versus ${pct(playedEP)} for ${move.san}.`);
      break;
    }
    case "best": {
      headline = isBest ? `Best — ${move.san} is the engine's top move` : `Best — ${move.san} is as good as the engine's top move`;
      summary = `${P} found ${isBest ? "the engine's first choice" : `a move that is essentially equal to the engine's first choice${bestSanText ? ` (${bestSanText})` : ""}`}. Afterward ${afterStanding} (win chance ${pct(bestEP)} → ${pct(playedEP)}).`;
      break;
    }
    case "excellent": {
      headline = `Excellent — ${move.san} is almost the best`;
      summary = `${P}'s ${move.san} gives up only about ${(loss * 100).toFixed(1)} points of win chance compared with the engine's favorite${bestSanText ? ` (${bestSanText})` : ""}.`;
      break;
    }
    case "good": {
      headline = `Good — ${move.san} is fine, but not the best`;
      summary = `${P}'s ${move.san} is a reasonable move that costs about ${(loss * 100).toFixed(1)} points of win chance${bestSanText ? `; the engine preferred ${bestSanText}` : ""}.`;
      if (bestFacts.length) paragraphs.push(`${bestSanText} was slightly stronger${bestDescribe}.`);
      break;
    }
    case "book": {
      headline = `Book — ${move.san} is a known opening move`;
      summary = `${move.san} follows well-known opening theory (it is in the app's small opening book), so it is not judged against the engine.`;
      break;
    }
    case "miss": {
      headline = `Miss — ${P} let a winning chance slip`;
      summary = `${O}'s previous move was a ${prevClass || "mistake"}, which gave ${P} a chance to take a winning position (${pct(bestEP)} with ${bestSanText || "the best move"}). ${move.san} lets it go: ${afterStanding} now (${pct(playedEP)}).`;
      if (bestFacts.length) paragraphs.push(`${bestSanText} was the punishing move${bestDescribe}.`);
      break;
    }
    case "inaccuracy":
    case "mistake":
    case "blunder": {
      const word = cls;
      headline = `${cap(word)} — ${move.san} ${cls === "blunder" ? "throws away the advantage" : cls === "mistake" ? "gives ground" : "is slightly off"}`;
      summary = `${P}'s ${move.san} drops win chance from ${pct(bestEP)} to ${pct(playedEP)} (${signedPct(delta)}); ${afterStanding} afterward.`;
      break;
    }
    default:
      headline = `${meta.label} — ${move.san}`;
      summary = `${P} played ${move.san}.`;
  }

  if (checkmated) summary = `${P}'s ${move.san} delivers checkmate, so the game is over.`;

  // Concrete reasons for a weaker move: only what was verified above.
  if (["inaccuracy", "mistake", "blunder", "miss"].includes(cls)) {
    const reasons = [];
    if (facts.some((f) => f.kind === "mate" && /against/.test(f.text))) reasons.push("it allows a forced mate");
    if (reply && reply.mate) reasons.push(`${reply.san} is checkmate`);
    const hung = facts.find((f) => f.kind === "hanging");
    if (hung) reasons.push("it leaves a piece under attack (see below)");
    if (replyFork) reasons.push("it allows a fork");
    if (playedMat && playedMat.net <= -1) reasons.push(`the engine's line leaves ${P} ${pts(-playedMat.net)} down in material`);
    const oppChecks = replyLine.steps.filter((st) => st.color !== color && st.check);
    if (oppChecks.length >= 2) {
      reasons.push(`in the engine's line ${O} gets to give check ${oppChecks.length} times (${oppChecks.map((c) => c.san).join(", ")})`);
    }
    if (reasons.length) {
      paragraphs.push(`Why it goes wrong: ${reasons.join("; ")}.`);
    } else {
      paragraphs.push(
        `I could not tie this to a single capture, check or fork. The engine simply prefers ${bestSanText || "another move"}, so the difference is positional (piece activity, king safety or structure) rather than one tactic I can verify.`
      );
    }
    if (bestSanText) {
      let better = `Better was ${bestSanText}`;
      if (bestFacts.length) better += bestDescribe;
      better += ".";
      if (bestMat && bestMat.net > 0 && bestMat.plies) {
        better += ` ${materialSentence(bestMat, P, bestLine.steps)}`;
      } else if (bestLineSentence) {
        better += ` ${bestLineSentence}`;
      }
      if (cls !== "miss" || !paragraphs.some((p) => p.includes("punishing move"))) paragraphs.push(better);
    }
  }

  // Positive moves: say what they accomplish if we verified something.
  if (["best", "excellent", "good", "great", "brilliant"].includes(cls) && rescuedByPlayed.length) {
    const r = rescuedByPlayed[0];
    addFact("defends", `It also rescues the ${pieceName(r.type)} on ${r.square}, which was under attack.`);
  }

  if (cls !== "book" && bestLine.steps.length && (isBest || ["great", "brilliant", "best"].includes(cls))) {
    paragraphs.push(`Engine line from this position: ${lineText(bestLine.steps, 8)}`);
  }

  // --- arrows --------------------------------------------------------------
  const arrows = [];
  if (bestUci) {
    const { from, to } = uciParts(bestUci);
    arrows.push({ from, to, kind: "best", label: `Engine's best: ${bestSanText || bestUci}` });
  }
  if (!isBest) arrows.push({ from: move.from, to: move.to, kind: "played", label: `Played: ${move.san}`, color: meta.color });
  if (reply) arrows.push({ from: reply.from, to: reply.to, kind: "threat", label: `${O}'s best reply: ${reply.san}` });

  // --- walk-through lines --------------------------------------------------
  const lines = [];
  const mkLine = (id, label, ucis, highlightFirst) => ({
    id,
    label,
    startFen: move.fenBefore,
    ucis,
    highlightFirst,
  });
  if (!isBest && playedLine.steps.length) {
    lines.push(mkLine("played", `What happens after ${move.san}`, playedLine.steps.map((s) => s.uci), true));
  }
  if (bestLine.steps.length) {
    lines.push(mkLine("best", isBest ? "The engine's line" : `What ${bestSanText || "the best move"} would do`, bestLine.steps.map((s) => s.uci), isBest));
  }

  return {
    classification: cls,
    label: meta.label,
    color: meta.color,
    moveLabel,
    headline,
    summary,
    paragraphs: paragraphs.filter(Boolean),
    facts,
    numbers,
    bestSan: bestSanText,
    replySan: reply ? reply.san : null,
    bestLineText: lineText(bestLine.steps, 8),
    replyLineText: lineText(replyLine.steps, 8),
    arrows,
    lines,
    defaultLine: lines[0] ? lines[0].id : null,
  };
}
