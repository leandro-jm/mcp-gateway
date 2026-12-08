-- F21.4: regras `require_approval` (ADR-031). Nunca concedem acesso; quando a chamada já foi
-- permitida, acrescentam a obrigação de aprovação humana. Escrita à mão (ADR-006).
ALTER TYPE policy_effect ADD VALUE IF NOT EXISTS 'require_approval';
