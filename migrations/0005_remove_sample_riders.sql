-- Results only compare players with real riders: delete the made-up "sample rider"
-- results, and the column that counted them. Running totals are dropped so the
-- Worker recounts each day from real results on first use.

DELETE FROM results WHERE player LIKE 'sample-%';

ALTER TABLE day_stats DROP COLUMN samples;

DELETE FROM day_stats;
