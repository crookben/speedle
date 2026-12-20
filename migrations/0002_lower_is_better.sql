-- Scoring flipped to "lower is better": 1 point per second + 50 per stop over par.
-- Rescore every stored journey from its raw steps and time, then re-total each day.
UPDATE journeys SET score = CAST(
  ms / 1000.0 + 50 * MAX(0, steps - (SELECT par FROM puzzles p WHERE p.date = journeys.date AND p.idx = journeys.idx)) + 0.5
AS INTEGER);

UPDATE results SET score = (
  SELECT SUM(j.score) FROM journeys j WHERE j.date = results.date AND j.player = results.player
) WHERE EXISTS (SELECT 1 FROM journeys j WHERE j.date = results.date AND j.player = results.player);

DROP INDEX IF EXISTS results_date_score;
CREATE INDEX results_date_score ON results (date, score);
