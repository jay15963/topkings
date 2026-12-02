@AGENTS.md

# TopKings — regras do projeto

- **Fonte da verdade:** `docs/GDD.md`. Leia a seção 0 (fases) antes de trabalhar. Não implemente nada de uma fase futura sem pedido explícito; decisões novas entram no GDD primeiro.
- **Fase atual:** M4 — O Mercado (GDD §6b; spec técnica em `docs/M4-SPEC.md`). M3 fica com pendências em `docs/PENDENCIAS.md`. Specs M0–M2 continuam valendo para o que já existe. **PC primeiro** desde a M4; celular é um extra.
- **Barra de qualidade:** o jogo deve ser magnífico em beleza, efeitos, sons e animações. Nada entra na tela feio, estático ou mudo.
- **Idioma:** textos do jogo e comunicação com o usuário em pt-BR. Código e comentários em inglês.
- **Lore:** use apenas os nomes canônicos do GDD §8 (Iomar, Lume, Nascentes, Veios, Numes, Sem-Nome, Rascunhos, Ermos, Cicatrizes, o Silente, a.S./d.S.). Nada de nomes ou conceitos de outras franquias. Nada de nações, ideologias ou símbolos reais.
- **Stack:** Next.js 16 com `output: 'export'` (estático), three.js, Web Audio, PWA. Sem features de servidor (API routes, middleware, SSR dinâmico). Nada de `window`/three.js no topo de módulos; o jogo é um Client Component carregado com `dynamic(..., { ssr: false })`.
- **Caminhos de assets:** sempre via `assetUrl()` de `src/game/core/paths.ts` (respeita `NEXT_PUBLIC_BASE_PATH`).
- **Determinismo (M1+):** RNG com seed, sem `Math.random()` na simulação.
- **Verificação:** depois de mudança visual, confira no navegador (screenshot) em desktop e em viewport mobile paisagem.
