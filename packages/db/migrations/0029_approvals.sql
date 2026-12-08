-- F21.5: pedidos de aprovação humana de chamadas cobertas por uma regra `require_approval`
-- (ADR-031). O pedido fica preso a tenant, sujeito, tool, versão e hash dos argumentos; o uso é
-- único. O preview dos argumentos é redigido, limitado a 8 KB e cifrado com a data key do tenant,
-- e some na decisão negativa, no uso ou na expiração. Escrita à mão (ADR-006).
CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected', 'expired', 'consumed');

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  requester_sub text NOT NULL,
  client_id text,
  tool_id uuid NOT NULL,
  tool_version integer NOT NULL,
  tool_name text NOT NULL,
  tool_effect tool_effect NOT NULL,
  args_hash text NOT NULL,
  args_preview text,
  rule_id text NOT NULL,
  approver_kind text NOT NULL CHECK (approver_kind IN ('self', 'role')),
  approver_role text,
  status approval_status NOT NULL DEFAULT 'pending',
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  -- chamada que abriu o pedido e chamada que usou a aprovação
  call_id uuid NOT NULL,
  consumed_call_id uuid,
  -- uso da aprovação, ou rejeição/expiração já informada ao agente
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_kind = 'self' OR approver_role IS NOT NULL)
);
CREATE INDEX approval_requests_binding_idx ON approval_requests (tenant_id, requester_sub, tool_id, args_hash)
  WHERE consumed_at IS NULL;
CREATE INDEX approval_requests_pending_idx ON approval_requests (tenant_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX approval_requests_tenant_created_idx ON approval_requests (tenant_id, created_at DESC);
CREATE INDEX approval_requests_expires_idx ON approval_requests (expires_at) WHERE status IN ('pending', 'approved');

-- resumo da aprovação no evento da chamada (ADR-016/ADR-031): sem argumentos nem texto livre
ALTER TABLE call_events ADD COLUMN approval jsonb;
