-- o Postgres não remove valor de enum: apaga as regras e recria o tipo sem 'require_approval'
DELETE FROM policies WHERE effect::text = 'require_approval';
ALTER TYPE policy_effect RENAME TO policy_effect_old;
CREATE TYPE policy_effect AS ENUM ('allow', 'deny');
ALTER TABLE policies ALTER COLUMN effect TYPE policy_effect USING effect::text::policy_effect;
DROP TYPE policy_effect_old;
