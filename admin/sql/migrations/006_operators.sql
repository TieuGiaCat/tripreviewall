-- Operators: one row per tour company, show or venue (Holo Holo Charters,
-- Mauka Warriors Luau, Coral Crater Adventure Park...). Tours join by
-- tours.data.operatorSlug, or by tours.data.company = data.name / data.aliases.
-- data shape: see src/lib/operators.js (DATA_SPEC).
CREATE TABLE IF NOT EXISTS operators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_operators_status ON operators(status);
