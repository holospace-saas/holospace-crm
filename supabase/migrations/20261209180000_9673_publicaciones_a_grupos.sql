-- manifest: Publicações a grupos de WhatsApp: fonte de conteúdo, destinos (grupos ligados), grade por dia e hora, corridas com aprovação e aprovadores; função desligada por padrão (organizations.settings.publicaciones.enabled), sem efeito em quem não a liga.
-- 9673 — publicar em grupos que a organização já ligou em Conexões › Grupos.
-- `campaigns` (disparo em massa, 1:1 por doutrina) continua intacta; as campanhas daqui são outro
-- caminho e NÃO mexem em `campaigns` nem na consulta de audiência. O grupo continua sem entrar em funil, lista,
-- campanha ou IA: aqui só se PUBLICA nele, na hora marcada, depois de uma aprovação.
-- Todas as tabelas escrevem só pelo service role (a API confere papel e audita); membro da
-- organização só LÊ, exceto `publication_sources`, que guarda a chave do site e por isso não
-- tem leitura pelo cliente.

-- 1. De onde sai o conteúdo (o site do cliente). A chave fica cifrada (lib/crypto/aes_gcm.ts).
create table if not exists public.publication_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null default 'wordpress_site' check (kind in ('wordpress_site')),
  name text not null check (length(btrim(name)) between 1 and 120),
  base_url text not null check (base_url ~ '^https://[^\s/]+(/[^\s]*)?$'),
  -- AES-256-GCM como `ai_provider_credentials` (lib/crypto/aes_gcm.ts): texto cifrado, iv e tag.
  api_key_encrypted bytea not null,
  api_key_iv bytea not null,
  api_key_tag bytea not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, base_url)
);

-- 2. Os grupos onde se publica. O grupo tem de estar ligado em `channel_session_groups`.
create table if not exists public.publication_destinations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_session_id uuid not null references public.channel_sessions(id) on delete cascade,
  group_id uuid not null references public.channel_session_groups(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  daily_cap smallint not null default 5 check (daily_cap between 1 and 20),
  timezone text not null default 'America/Argentina/Buenos_Aires',
  paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, group_id)
);

-- 3. A campanha: O QUÊ se publica, QUANDO e EM QUAIS grupos. Várias podem coexistir. É a fonte
-- da verdade: a grade de um grupo é só o que resulta das campanhas que o alcançam.
create table if not exists public.publication_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_id uuid references public.publication_sources(id) on delete set null,
  name text not null check (length(btrim(name)) between 1 and 120),
  content_type text not null check (content_type in ('price_list_general', 'picks_list', 'product_n')),
  format text not null default 'text' check (format in ('text', 'image', 'reel')),
  -- Mensagens opcionais antes e depois do conteúdo. Em imagem e vídeo viram a legenda.
  header_text text check (header_text is null or length(header_text) <= 500),
  footer_text text check (footer_text is null or length(footer_text) <= 500),
  approval_mode text not null default 'manual' check (approval_mode in ('manual', 'auto')),
  -- Minutos entre um grupo e o seguinte quando o mesmo conteúdo sai para vários.
  stagger_minutes smallint not null default 5 check (stagger_minutes between 0 and 60),
  paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A lista de preços só existe como texto (não há peça de imagem ou vídeo dela no site).
  constraint publication_campaigns_lista_so_texto_check
    check (content_type <> 'price_list_general' or format = 'text'),
  unique (organization_id, name)
);

-- Quando: dia da semana ISO (1 = segunda … 7 = domingo) e hora local. Em campanhas de
-- "produto N" cada horário aponta para um dos 6 produtos da semana.
create table if not exists public.publication_campaign_slots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  campaign_id uuid not null references public.publication_campaigns(id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 7),
  local_time time without time zone not null,
  product_index smallint check (product_index between 1 and 6),
  unique (campaign_id, weekday, local_time)
);

-- Em quais grupos, e a lista que cada um usa quando a campanha é de lista de preços
-- (cada bairro tem a sua). `position` é a ordem de saída (escalonada).
create table if not exists public.publication_campaign_targets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  campaign_id uuid not null references public.publication_campaigns(id) on delete cascade,
  destination_id uuid not null references public.publication_destinations(id) on delete cascade,
  list_ref text check (list_ref is null or length(btrim(list_ref)) between 1 and 200),
  position smallint not null default 0 check (position between 0 and 100),
  unique (campaign_id, destination_id)
);

-- 4. Cada ocorrência concreta de um horário de campanha, num grupo e num dia. A unicidade por (horário, grupo, data local) é a
-- idempotência: o preparo pode rodar mil vezes e a corrida nasce uma só.
create table if not exists public.publication_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  destination_id uuid not null references public.publication_destinations(id) on delete cascade,
  campaign_slot_id uuid references public.publication_campaign_slots(id) on delete set null,
  local_date date not null,
  scheduled_for timestamptz not null,
  state text not null default 'preparing' check (state in (
    'preparing', 'awaiting_approval', 'approved', 'rejected', 'expired',
    'sending', 'sent', 'failed', 'skipped'
  )),
  state_reason text,
  -- Foto do conteúdo no momento do preparo (texto e arquivos); validada por um schema Zod único.
  content jsonb,
  preview_message_id uuid references public.messages(id) on delete set null,
  approval_message_id uuid references public.messages(id) on delete set null,
  approved_at timestamptz,
  sent_message_id uuid references public.messages(id) on delete set null,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_slot_id, destination_id, local_date)
);

create index if not exists idx_publication_runs_due
  on public.publication_runs (state, scheduled_for);
create index if not exists idx_publication_runs_destination_day
  on public.publication_runs (destination_id, local_date);

-- 5. Quem aprova as publicações da organização (um contato; a resposta chega como mensagem do
-- chat do próprio número conectado).
create table if not exists public.publication_approvers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (organization_id, contact_id)
);

-- RLS: tudo habilitado; membro da organização lê, só o service role escreve.
alter table public.publication_sources enable row level security;
alter table public.publication_destinations enable row level security;
alter table public.publication_campaigns enable row level security;
alter table public.publication_campaign_slots enable row level security;
alter table public.publication_campaign_targets enable row level security;
alter table public.publication_runs enable row level security;
alter table public.publication_approvers enable row level security;

revoke all on public.publication_sources from anon, authenticated;
revoke all on public.publication_destinations from anon, authenticated;
revoke all on public.publication_campaigns from anon, authenticated;
revoke all on public.publication_campaign_slots from anon, authenticated;
revoke all on public.publication_campaign_targets from anon, authenticated;
revoke all on public.publication_runs from anon, authenticated;
revoke all on public.publication_approvers from anon, authenticated;

grant select, insert, update, delete on public.publication_sources to service_role;
grant select, insert, update, delete on public.publication_destinations to service_role;
grant select, insert, update, delete on public.publication_campaigns to service_role;
grant select, insert, update, delete on public.publication_campaign_slots to service_role;
grant select, insert, update, delete on public.publication_campaign_targets to service_role;
grant select, insert, update, delete on public.publication_runs to service_role;
grant select, insert, update, delete on public.publication_approvers to service_role;

grant select on public.publication_destinations to authenticated;
grant select on public.publication_campaigns to authenticated;
grant select on public.publication_campaign_slots to authenticated;
grant select on public.publication_campaign_targets to authenticated;
grant select on public.publication_runs to authenticated;
grant select on public.publication_approvers to authenticated;

drop policy if exists publication_destinations_select on public.publication_destinations;
create policy publication_destinations_select on public.publication_destinations
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));
drop policy if exists publication_campaigns_select on public.publication_campaigns;
create policy publication_campaigns_select on public.publication_campaigns
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));
drop policy if exists publication_campaign_slots_select on public.publication_campaign_slots;
create policy publication_campaign_slots_select on public.publication_campaign_slots
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));
drop policy if exists publication_campaign_targets_select on public.publication_campaign_targets;
create policy publication_campaign_targets_select on public.publication_campaign_targets
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));
drop policy if exists publication_runs_select on public.publication_runs;
create policy publication_runs_select on public.publication_runs
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));
drop policy if exists publication_approvers_select on public.publication_approvers;
create policy publication_approvers_select on public.publication_approvers
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));

drop trigger if exists trg_publication_sources_updated_at on public.publication_sources;
create trigger trg_publication_sources_updated_at
  before update on public.publication_sources
  for each row execute function public.fn_set_updated_at();
drop trigger if exists trg_publication_destinations_updated_at on public.publication_destinations;
create trigger trg_publication_destinations_updated_at
  before update on public.publication_destinations
  for each row execute function public.fn_set_updated_at();
drop trigger if exists trg_publication_campaigns_updated_at on public.publication_campaigns;
create trigger trg_publication_campaigns_updated_at
  before update on public.publication_campaigns
  for each row execute function public.fn_set_updated_at();
drop trigger if exists trg_publication_runs_updated_at on public.publication_runs;
create trigger trg_publication_runs_updated_at
  before update on public.publication_runs
  for each row execute function public.fn_set_updated_at();

comment on table public.publication_sources is
  'Fonte de conteúdo das publicações (o site do cliente). Server-side only: guarda a chave cifrada, sem policy de leitura para o cliente.';
comment on table public.publication_destinations is
  'Grupo ligado em Conexões › Grupos onde se publica. Pausar é por destino; o módulo inteiro liga em organizations.settings.publicaciones.enabled (só a plataforma).';
comment on table public.publication_campaigns is
  'Campanha de publicação: o quê (tipo, formato, cabeçalho e rodapé), aprovação e escalonamento. Fonte da verdade da grade dos grupos.';
comment on table public.publication_campaign_slots is
  'Quando uma campanha sai: dia da semana ISO × hora local (e o produto N, nas campanhas de produto).';
comment on table public.publication_campaign_targets is
  'Em quais grupos sai uma campanha, e a lista de preços que cada grupo usa.';
comment on table public.publication_runs is
  'Uma ocorrência de um slot num dia. Único por (slot, data local): é a idempotência do preparo. `content` é a foto do que foi aprovado.';
comment on table public.publication_approvers is
  'Contato autorizado a aprovar as publicações da organização. A resposta dele chega como mensagem do chat do próprio número conectado.';

notify pgrst, 'reload schema';
