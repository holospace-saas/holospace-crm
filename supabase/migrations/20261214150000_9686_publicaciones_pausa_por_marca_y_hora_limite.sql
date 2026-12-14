-- manifest: Publicações a grupos: pausa por fonte (a marca cujo site manda listas e peças), manual ou toda segunda-feira até alguém confirmar que as listas estão prontas, e hora-limite por grupo (depois dela nada sai, mesmo aprovado). Colunas novas opcionais, sem efeito em quem não as usa.
-- 9686 — pausa por marca e hora-limite por grupo.
-- `paused`: a marca está em pausa até alguém retomar. `weekly_pause`: toda segunda 00:00 (fuso do
-- grupo) a marca entra em pausa sozinha, até alguém retomar. `resumed_at`: quando retomaram pela
-- última vez; o que estava marcado para antes disso não sai tarde. `send_until`: hora local depois
-- da qual o grupo não recebe nada (regra de alguns grupos de bairro).
alter table public.publication_sources
  add column if not exists paused boolean not null default false,
  add column if not exists weekly_pause boolean not null default false,
  add column if not exists resumed_at timestamptz;

alter table public.publication_destinations
  add column if not exists send_until time;
