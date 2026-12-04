-- Durable results for paid Agent text steps. Only the authenticated server can access this ledger.
create table public.canvas_agent_text_runs (
  request_id uuid primary key,
  user_id text not null,
  project_id uuid not null references public.projects(id) on delete cascade,
  digest text not null check (length(digest) = 64),
  status text not null check (status in ('running', 'completed', 'unknown', 'failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint completed_result_required check (status <> 'completed' or result is not null)
);
create index canvas_agent_text_runs_owner_project on public.canvas_agent_text_runs(user_id, project_id, created_at desc);
alter table public.canvas_agent_text_runs enable row level security;
revoke all on public.canvas_agent_text_runs from public, anon, authenticated;
grant select, insert, update, delete on public.canvas_agent_text_runs to service_role;
