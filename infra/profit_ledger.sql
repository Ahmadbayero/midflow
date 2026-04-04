create table if not exists public.profit_ledger (
  id uuid primary key,
  owner_id uuid not null,
  run_id text not null unique,
  workflow_id uuid null,
  kind text null,
  provider text null,
  provider_model_id text null,
  credits_used integer not null,
  credits_pack_size integer not null,
  credits_pack_price_ngn double precision not null,
  price_per_credit_ngn double precision not null,
  credits_pack_usd double precision not null,
  provider_cost_factor double precision not null,
  provider_cost_usd_per_unit double precision not null,
  provider_credits_per_unit integer not null,
  revenue_ngn double precision not null,
  provider_cost_ngn double precision not null,
  profit_ngn double precision not null,
  margin_pct double precision not null,
  settled_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_profit_ledger_owner_settled_at
  on public.profit_ledger(owner_id, settled_at);

create index if not exists idx_profit_ledger_workflow_id
  on public.profit_ledger(workflow_id);
