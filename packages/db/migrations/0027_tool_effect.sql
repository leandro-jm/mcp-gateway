-- F21.2: efeito das tools classificado pelo servidor (ADR-031). As annotations publicadas passam a
-- ser derivadas do efeito. Escrita à mão (ADR-006).
--
-- 1. O efeito é preenchido a partir das annotations atuais (`readOnlyHint` → read,
--    `destructiveHint` → destructive, senão write). Compostas e manual tools ficam assim.
-- 2. `spec_hash = NULL` nas tools openapi: o crawler reclassifica o efeito (heurística por verbo e
--    `x-mcp-effect`) na próxima varredura e, sem outra mudança de contrato, atualiza a linha em
--    silêncio, como na 0013.
CREATE TYPE tool_effect AS ENUM ('read', 'write', 'external', 'destructive', 'financial');

ALTER TABLE tools ADD COLUMN effect tool_effect NOT NULL DEFAULT 'write';
ALTER TABLE tools ADD COLUMN effect_source text NOT NULL DEFAULT 'method'
  CHECK (effect_source IN ('method', 'heuristic', 'spec', 'manual', 'composite'));

UPDATE tools
SET effect = CASE
    WHEN (annotations->>'readOnlyHint')::boolean IS TRUE THEN 'read'::tool_effect
    WHEN (annotations->>'destructiveHint')::boolean IS TRUE THEN 'destructive'::tool_effect
    ELSE 'write'::tool_effect
  END,
  effect_source = CASE kind WHEN 'manual' THEN 'manual' WHEN 'composite' THEN 'composite' ELSE 'method' END;

UPDATE tools SET spec_hash = NULL WHERE kind = 'openapi';
