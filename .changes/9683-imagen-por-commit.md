---
impacto: nada_mudou
secao: adicionado
titulo: Imagens publicadas com uma etiqueta por commit da main
---

As imagens por arquitetura publicadas em pushes à `main` ganham a etiqueta `sha-<7>-amd64` (e `-arm64`). Quem implanta por pull baixa exatamente o commit que publica, em vez de depender de `main`/`latest`, que se movem.
