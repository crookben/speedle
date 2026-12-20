-- Running totals: stats are read from one small row per day instead of scanning
-- every result, so database reads no longer grow with the number of players.

-- 1. Each result carries its journeys (path, steps, ms, score) as JSON,
--    replacing the separate journeys table (7 fewer rows written per player).
ALTER TABLE results ADD COLUMN detail TEXT;

UPDATE results SET detail = (
  SELECT json_group_array(json_object('idx', j.idx, 'path', json(j.path), 'steps', j.steps, 'ms', j.ms, 'score', j.score))
  FROM journeys j WHERE j.date = results.date AND j.player = results.player
);

DROP TABLE journeys;

-- Nothing scans results by score any more.
DROP INDEX IF EXISTS results_date_score;

-- 2. One row per day, updated in place by each submission:
--    scores = {"<score>": count, ...}
--    times  = [{"<seconds>": count, ...}, ...]  one object per journey
--    Rows for days that already have results are rebuilt by the Worker on first use.
CREATE TABLE day_stats (
  date    TEXT PRIMARY KEY,
  players INTEGER NOT NULL DEFAULT 0,
  samples INTEGER NOT NULL DEFAULT 0,
  total   INTEGER NOT NULL DEFAULT 0,
  scores  TEXT NOT NULL DEFAULT '{}',
  times   TEXT NOT NULL DEFAULT '[]'
);
