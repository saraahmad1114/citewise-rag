-- Requests the person confirmed should go to a human (Phase 7).
create table public.escalations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  question text not null check (char_length(question) <= 2000),
  summary text not null check (char_length(summary) <= 1000),
  reason text not null check (char_length(reason) <= 500),
  contact_email text check (contact_email is null or char_length(contact_email) <= 254),
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  email_sent boolean not null default false
);

create index escalations_open on public.escalations (created_at desc) where status = 'open';

-- Only the server (service role) reads or writes; no public policies.
alter table public.escalations enable row level security;
