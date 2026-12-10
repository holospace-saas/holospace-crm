---
impacto: capacidade_nova
secao: adicionado
titulo: Publicações programadas em grupos de WhatsApp, com aprovação pelo WhatsApp antes de sair (desligada de fábrica)
---

Nova tela Publicações (`/app/publicaciones`) para gerentes e administradores: por grupo ligado em Conexões › Grupos, uma grade por dia da semana e hora define o que sai (lista de preços de uma fonte de conteúdo, lista dos 6 da semana ou produto N), em texto, imagem ou reel. Cada publicação é preparada com antecedência e enviada à pessoa aprovadora, que responde "ok" ou "não" citando a prévia no WhatsApp; também dá para aprovar ou rejeitar pela tela. Há teto diário por grupo e as mensagens que a pessoa mandou à mão contam nesse teto. Um worker (`publicaciones-worker`, a cada minuto) prepara, lê a aprovação e envia pela cadeia de envio com o ritmo do número. A função vem desligada em toda organização (`settings.publicaciones.enabled`) e quem administra a liga na própria tela; o worker sai antes de tocar o banco enquanto nenhuma organização a ligar. Cria cinco tabelas (`publication_*`) com isolamento por organização.
