-- Scoring back to "higher is better": each journey is 1000 - 150 per stop over par
-- - 3 per second, never below 50 (scoreJourney in public/js/ladder.js).
-- Rescore every stored journey from its raw steps and time, re-total each result,
-- then drop the running totals so the Worker recounts each day on first use.
-- Safe to run more than once: scores are always recomputed from steps, ms and par.

UPDATE results SET detail = (
  SELECT json_group_array(json(json_set(je.value, '$.score',
    MAX(50, CAST(ROUND(
      1000
      - 150 * MAX(0, json_extract(je.value, '$.steps') - p.par)
      - 3 * json_extract(je.value, '$.ms') / 1000.0
    ) AS INTEGER))
  )))
  FROM json_each(results.detail) je
  JOIN puzzles p ON p.date = results.date AND p.idx = json_extract(je.value, '$.idx')
) WHERE detail IS NOT NULL;

UPDATE results SET score = (
  SELECT SUM(json_extract(je.value, '$.score')) FROM json_each(results.detail) je
) WHERE detail IS NOT NULL;

DELETE FROM day_stats;
