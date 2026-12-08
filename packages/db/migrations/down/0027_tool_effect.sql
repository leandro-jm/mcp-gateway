-- Os hashes zerados não voltam: a próxima varredura os recalcula. Overrides de efeito são removidos.
UPDATE tools SET overrides = overrides - 'effect' WHERE overrides ? 'effect';
ALTER TABLE tools DROP COLUMN IF EXISTS effect_source;
ALTER TABLE tools DROP COLUMN IF EXISTS effect;
DROP TYPE IF EXISTS tool_effect;
