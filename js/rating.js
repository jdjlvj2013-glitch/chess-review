/**
 * Estimated "game rating" for each player.
 *
 * chess.com's Game Rating formula is not public, so this is a transparent
 * estimate built on a published calibration:
 *
 *   Elo = 5189 - 849 * ln(ACPL)      (ACPL in centipawns, at least 1)
 *
 * Source: F. Bianco, "I estimated chess players' elo from one game — then
 * calibrated it on 14,307 rated games" (Pragma Chess, Oct 2026,
 * https://dev.to/francescobianco/i-estimated-chess-players-elo-from-one-game-then-calibrated-it-on-14307-rated-games-go9,
 * code app/PlayStrength.cpp, MIT). The curve was fitted through the typical
 * average centipawn loss of each rating band of Lichess rated games (2013,
 * ratings 800–2343, server [%eval]), e.g. 1000–1199 ≈ 113 cp, 1800–1999 ≈ 51 cp,
 * 2200–2399 ≈ 21 cp. The same article reports that one game's ACPL correlates
 * only ~0.36 with the player's rating, so the number is rough.
 *
 * The same source's corrections are applied:
 *   - evaluations are bounded to ±1000 cp, so a mate does not swamp the average;
 *   - moves played in a position that was decided (beyond ±1000) both before and
 *     after the move are not judged;
 *   - moves are weighted by the advantage the mover had: when ahead, a good move
 *     (< 50 cp lost) counts less, 1 / (1 + (adv / 100)²), never under 0.3; when
 *     ahead, a mistake counts more, 1 + adv / 1000, up to 2; level or behind,
 *     every move counts once;
 *   - short games: an estimate above 1500 is pulled toward 1500 by
 *     moves / (moves + 12) (a few good moves may simply be easy ones; blunders
 *     are evidence, so estimates at or below 1500 are not pulled up);
 *   - fewer than 4 judged moves: no estimate (the source used 8; lowered so short
 *     games such as the blunder demo still get a clearly uncertain estimate).
 *
 * Differences here: book moves (the app's opening book) are excluded, the loss
 * of a move is measured against the engine's best move in the position before
 * it (same as the evaluation drop), and the result is clamped to 100–3200.
 *
 * Confidence range: a rough heuristic. Base ±350 points (one game, "some
 * hundreds of points either way"), scaled by sqrt(24 / judged moves) so short
 * games get a wider range, kept between ±150 and ±800.
 */

export const RATING_MIN = 100;
export const RATING_MAX = 3200;
export const EVAL_BOUND = 1000;
export const MIN_JUDGED_MOVES = 4; // below this the sample is too small to say anything
export const PRIOR_MOVES = 12;
export const AVERAGE_ELO = 1500;
const GOOD_MOVE = 50;
const LEAST_EASY_WEIGHT = 0.3;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Score {cp} or {mate} (mover's view) as centipawns bounded to ±1000. */
export function boundedCp(score) {
  if (!score) return 0;
  if (score.mate != null) {
    if (score.mate === 0) return 0;
    return score.mate > 0 ? EVAL_BOUND : -EVAL_BOUND;
  }
  return clamp(Number(score.cp) || 0, -EVAL_BOUND, EVAL_BOUND);
}

/** Weight of a move from the advantage (cp, mover's view) before it and its loss. */
export function moveWeight(advantage, loss) {
  if (advantage <= 0) return 1;
  if (loss < GOOD_MOVE) return Math.max(LEAST_EASY_WEIGHT, 1 / (1 + (advantage / 100) ** 2));
  return 1 + advantage / 1000;
}

export function eloFromLoss(averageLoss) {
  return 5189 - 849 * Math.log(Math.max(averageLoss, 1));
}

export function eloFromGame(averageLoss, moves) {
  const elo = eloFromLoss(averageLoss);
  if (elo <= AVERAGE_ELO) return elo;
  const weight = moves / (moves + PRIOR_MOVES);
  return AVERAGE_ELO + (elo - AVERAGE_ELO) * weight;
}

export function confidenceHalfWidth(moves) {
  if (!moves) return 800;
  return Math.round(clamp(350 * Math.sqrt(24 / moves), 150, 800));
}

/**
 * Estimate one side's game rating.
 * @param {Array} reviews reviewed moves ({color, classification, bestScore, playedScore})
 * @param {"w"|"b"} color
 */
export function estimateRating(reviews, color) {
  let moves = 0;
  let weights = 0;
  let loss = 0;
  let book = 0;
  let decided = 0;
  for (const r of reviews || []) {
    if (!r || r.color !== color) continue;
    if (r.classification === "book") {
      book += 1;
      continue;
    }
    if (!r.bestScore || !r.playedScore) continue;
    const was = boundedCp(r.bestScore);
    const is = boundedCp(r.playedScore);
    if ((was >= EVAL_BOUND && is >= EVAL_BOUND) || (was <= -EVAL_BOUND && is <= -EVAL_BOUND)) {
      decided += 1;
      continue;
    }
    const l = Math.max(0, was - is);
    const w = moveWeight(was, l);
    moves += 1;
    weights += w;
    loss += w * l;
  }
  const out = { moves, bookMoves: book, decidedMoves: decided, averageLoss: null, rating: null, low: null, high: null, halfWidth: null };
  if (!moves || !weights) return out;
  out.averageLoss = loss / weights;
  if (moves < MIN_JUDGED_MOVES) return out;
  const rating = Math.round(clamp(eloFromGame(out.averageLoss, moves), RATING_MIN, RATING_MAX));
  const half = confidenceHalfWidth(moves);
  out.rating = rating;
  out.halfWidth = half;
  out.low = Math.round(clamp(rating - half, RATING_MIN, RATING_MAX));
  out.high = Math.round(clamp(rating + half, RATING_MIN, RATING_MAX));
  return out;
}

/** Parse a PGN Elo header value ("2315", "2315?", "") into a number or null. */
export function parseEloHeader(value) {
  const m = /^\s*(\d{3,4})\s*\??\s*$/.exec(String(value ?? ""));
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 100 && n <= 4000 ? n : null;
}

export const RATING_INFO =
  "Estimated game rating: a rough guess at the level shown in this one game, not chess.com's Game Rating. " +
  "It averages how much each move lost against the engine (book moves and already-decided positions left out), " +
  "weights moves played while winning, and maps the result to Elo with a curve calibrated on 14,307 rated Lichess games " +
  "(Elo = 5189 − 849·ln(average centipawn loss)). One game says little: expect a few hundred points either way, more in short games.";
