create table if not exists public.marketplace_templates (
  id uuid primary key,
  creator_owner_id uuid not null,
  source_workflow_id uuid not null,
  title text not null,
  description text null,
  status text not null default 'draft',
  category text null,
  tags jsonb not null default '[]'::jsonb,
  slug text null,
  creator_display_name text null,
  creator_avatar_url text null,
  creator_profit_share_pct double precision not null default 0.7,
  preview jsonb null,
  image_url text null,
  badge text null,
  template_snapshot jsonb not null,
  published_at timestamptz null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_marketplace_templates_creator_owner_id
  on public.marketplace_templates(creator_owner_id, updated_at desc);

create index if not exists idx_marketplace_templates_status_published_at
  on public.marketplace_templates(status, published_at desc nulls last);

create table if not exists public.run_marketplace_attribution (
  id uuid primary key,
  run_id text not null unique,
  owner_id uuid not null,
  workflow_id uuid null,
  marketplace_template_id uuid null,
  marketplace_creator_owner_id uuid null,
  marketplace_source_workflow_id uuid null,
  marketplace_origin text null,
  marketplace_template_title text null,
  creator_display_name text null,
  creator_profit_share_pct double precision not null default 0.7,
  created_at timestamptz not null default now()
);

create index if not exists idx_run_marketplace_attribution_owner_id
  on public.run_marketplace_attribution(owner_id, created_at desc);

create index if not exists idx_run_marketplace_attribution_creator_owner_id
  on public.run_marketplace_attribution(marketplace_creator_owner_id, created_at desc);

create table if not exists public.creator_profit_share_ledger (
  id uuid primary key,
  creator_owner_id uuid not null,
  payer_owner_id uuid not null,
  run_id text not null unique,
  workflow_id uuid null,
  marketplace_template_id uuid not null,
  marketplace_source_workflow_id uuid null,
  marketplace_origin text null,
  marketplace_template_title text null,
  creator_display_name text null,
  creator_profit_share_pct double precision not null,
  credits_used integer not null,
  revenue_ngn double precision not null,
  provider_cost_ngn double precision not null,
  platform_profit_ngn double precision not null,
  creator_earnings_ngn double precision not null,
  platform_retained_ngn double precision not null,
  settled_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_creator_profit_share_ledger_creator_owner_id
  on public.creator_profit_share_ledger(creator_owner_id, settled_at desc);

create index if not exists idx_creator_profit_share_ledger_marketplace_template_id
  on public.creator_profit_share_ledger(marketplace_template_id, settled_at desc);
