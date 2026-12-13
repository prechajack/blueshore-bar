-- Blue Shore Bar: run this once in Supabase → SQL Editor → New query → Run

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

create table if not exists orders (
  id bigserial primary key,
  seat text not null,
  note text default '',
  items jsonb not null,           -- [{id,qty,price,cost,status}]
  printed boolean default false,  -- kitchen slip printed
  created_at timestamptz default now()
);

create table if not exists paid (
  id bigserial primary key,
  seat text not null,
  method text not null,
  items jsonb not null,
  total numeric not null,
  partner_cost numeric not null default 0,
  paid_at timestamptz default now()
);

create table if not exists calls (
  seat text primary key,
  at timestamptz default now()
);

create table if not exists users (
  phone text primary key,
  name text not null,
  role text not null check (role in ('owner','staff')),
  pin_hash text not null,
  created_at timestamptz default now()
);

create table if not exists line_targets (
  user_id text primary key,
  name text default '',
  enabled boolean default false,
  created_at timestamptz default now()
);

-- Only the server (service role key in Vercel) may touch these tables.
alter table settings enable row level security;
alter table orders enable row level security;
alter table paid enable row level security;
alter table calls enable row level security;
alter table users enable row level security;
alter table line_targets enable row level security;
