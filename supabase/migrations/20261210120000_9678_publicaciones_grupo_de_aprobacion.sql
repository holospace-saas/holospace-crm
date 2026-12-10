-- manifest: Publicações a grupos: cada campanha pode escolher o grupo de WhatsApp onde sai a pré-visualização para aprovar (a primeira resposta SIM/NÃO decide); sem grupo, segue o chat do aprovador. Coluna nova opcional, sem efeito em quem não a usa.
-- 9678 — grupo de aprovação por campanha.
-- O grupo é um dos já ligados em Conexões › Grupos. Se deixar de existir, a campanha volta ao
-- chat do aprovador (on delete set null): nunca fica sem caminho de aprovação por acidente.
alter table public.publication_campaigns
  add column if not exists approval_group_id uuid references public.channel_session_groups(id) on delete set null;
