-- Results can belong to a signed-in account (from the bencrook-accounts service).
-- One recorded result per account per day, whichever device it was played on.
-- Anonymous results keep user_id NULL and are matched by their device's player id.
ALTER TABLE results ADD COLUMN user_id TEXT;
CREATE UNIQUE INDEX results_date_user ON results (date, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX results_user ON results (user_id, date) WHERE user_id IS NOT NULL;
