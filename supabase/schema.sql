-- Naga Homme change log: everything lives in its own schema, isolated from the rest of the project.
create extension if not exists pg_trgm with schema extensions;

create schema if not exists naga_log;

-- Shopify sessions (offline token for background work, online tokens identify the staff member)
create table if not exists naga_log.sessions (
  id text primary key,
  shop text not null,
  is_online boolean not null default false,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists sessions_shop_idx on naga_log.sessions (shop);

-- Per-shop sync state
create table if not exists naga_log.shops (
  shop text primary key,
  installed_at timestamptz not null default now(),
  live_cursor timestamptz,          -- events synced up to here (from install onwards)
  backfill_cursor timestamptz,      -- history import progress (from 1 year before install up to install)
  backfill_done boolean not null default false,
  backfill_count integer not null default 0,
  variants_cursor text,
  products_cursor text,
  snapshot_done boolean not null default false,
  webhooks_registered_at timestamptz,
  last_sync_at timestamptz,
  last_sync_note text
);

create table if not exists naga_log.locations (
  shop text not null,
  location_id bigint not null,
  name text not null,
  primary key (shop, location_id)
);

-- Last known state, used to work out "from -> to" on every webhook
create table if not exists naga_log.product_snapshots (
  shop text not null,
  product_id bigint not null,
  title text, handle text, vendor text, product_type text, tags text,
  body_hash text, image_count integer,
  variant_ids bigint[] not null default '{}',
  seeded boolean not null default false,   -- true until the first webhook replaces the seeded baseline
  source_updated_at timestamptz,
  primary key (shop, product_id)
);

create table if not exists naga_log.variant_snapshots (
  shop text not null,
  variant_id bigint not null,
  product_id bigint not null,
  product_title text,
  variant_title text,
  sku text,
  price numeric,
  compare_at_price numeric,
  cost numeric,
  inventory_item_id bigint,
  primary key (shop, variant_id)
);
create index if not exists variant_snapshots_item_idx on naga_log.variant_snapshots (shop, inventory_item_id);

create table if not exists naga_log.inventory_snapshots (
  shop text not null,
  inventory_item_id bigint not null,
  location_id bigint not null,
  available integer,
  source_updated_at timestamptz,
  primary key (shop, inventory_item_id, location_id)
);

-- Collections, discounts and themes
create table if not exists naga_log.object_snapshots (
  shop text not null,
  kind text not null,
  object_id bigint not null,
  data jsonb not null,
  primary key (shop, kind, object_id)
);

-- Recent order and refund lines, to explain stock movements
create table if not exists naga_log.recent_order_items (
  shop text not null,
  kind text not null,               -- 'order' | 'refund'
  order_id bigint not null,
  order_name text,
  variant_id bigint,
  quantity integer,
  created_at timestamptz not null
);
create index if not exists recent_order_items_idx on naga_log.recent_order_items (shop, variant_id, created_at);

-- Recent Shopify activity records, used to work out who or what made a change
create table if not exists naga_log.shopify_events (
  shop text not null,
  event_id bigint not null,
  created_at timestamptz not null,
  action text,
  subject_type text,
  subject_id bigint,
  app_title text,
  attribute_to_user boolean,
  attribute_to_app boolean,
  message text,
  primary key (shop, event_id)
);
create index if not exists shopify_events_subject_idx on naga_log.shopify_events (shop, subject_id, created_at);

-- Edits made through the app's own editor, recorded before they are sent to Shopify
create table if not exists naga_log.pending_edits (
  id bigserial primary key,
  shop text not null,
  key_type text not null,           -- 'variant' | 'inventory'
  key_id bigint not null,
  location_id bigint,
  field text not null,
  new_value text,
  actor_name text not null,
  actor_email text,
  status text not null default 'pending',  -- pending | done | consumed | failed
  created_at timestamptz not null default now()
);
create index if not exists pending_edits_idx on naga_log.pending_edits (shop, key_type, key_id, field, created_at);

-- The log itself
create table if not exists naga_log.change_log (
  id bigserial primary key,
  shop text not null,
  occurred_at timestamptz not null,
  category text not null,           -- price, compare_at_price, cost, inventory, product, variant, status, channel, collection, discount, order, theme, content, other
  action text not null,             -- created, updated, deleted, adjusted, published, ...
  resource_type text not null,      -- product, variant, collection, discount, order, theme, ...
  resource_id bigint,
  product_id bigint,
  resource_title text,
  variant_title text,
  sku text,
  field text,
  old_value text,
  new_value text,
  delta numeric,
  location text,
  actor_type text not null,         -- staff (named, via this app), staff_admin, app, order, customer, shopify, pending, unknown
  actor_name text not null,
  actor_email text,
  origin text not null,             -- webhook, event, editor, backfill
  event_id bigint,
  details jsonb,
  search_text text generated always as (
    lower(coalesce(resource_title,'') || ' ' || coalesce(variant_title,'') || ' ' || coalesce(sku,'') || ' ' ||
          coalesce(field,'') || ' ' || coalesce(old_value,'') || ' ' || coalesce(new_value,'') || ' ' ||
          coalesce(actor_name,'') || ' ' || coalesce(details->>'message',''))
  ) stored
);
create unique index if not exists change_log_event_uidx on naga_log.change_log (shop, event_id) where event_id is not null;
create index if not exists change_log_time_idx on naga_log.change_log (shop, occurred_at desc);
create index if not exists change_log_cat_idx on naga_log.change_log (shop, category, occurred_at desc);
create index if not exists change_log_actor_idx on naga_log.change_log (shop, actor_name);
create index if not exists change_log_pending_idx on naga_log.change_log (shop, occurred_at) where actor_type = 'pending';
create index if not exists change_log_search_idx on naga_log.change_log using gin (search_text extensions.gin_trgm_ops);

-- Keep the schema private: no access through the project's public API
revoke all on schema naga_log from anon, authenticated;

-- Added with the app role (see README): settings, access policies, scheduler
create table if not exists naga_log.settings (key text primary key, value text not null);
create index if not exists variant_snapshots_product_idx on naga_log.variant_snapshots (shop, product_id);
create index if not exists recent_order_items_order_idx on naga_log.recent_order_items (shop, order_id);
alter table naga_log.sessions enable row level security;
alter table naga_log.change_log enable row level security;
-- create role naga_log_app nologin noinherit;  -- login and password are set by the owner, never stored here
-- grants: usage on naga_log + extensions; select/insert/update/delete on all naga_log tables; policies naga_log_app_all
-- pg_cron job 'naga-log-sync' posts to /api/cron every 5 minutes with the vault secret 'naga_log_cron_secret';
-- naga_log.settings holds only its SHA-256 fingerprint ('cron_secret_sha256').
