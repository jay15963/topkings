/** Player-facing labels (pt-BR) for the HUD. */
import type { NoticeCategory, Speed, TimeLawAction } from "@/game/core/types";

export const CATEGORY_LABEL: Record<NoticeCategory, string> = {
  decision: "Decisão da dinastia",
  war: "Guerra declarada",
  battle: "Batalha do seu exército",
  siege: "Cerco que cai",
  revolt: "Revolta e secessão",
  succession: "Morte, herdeiro, casamento",
  omen: "Presságios e sinais do Silêncio",
  civBirth: "Nasce um povo por perto",
  armyArrived: "Exército chegou, suprimento",
  idea: "Ideia chega, terra revelada",
  distant: "Fatos distantes",
};

/** Short plural used in toasts: "Presságios silenciados". */
export const CATEGORY_SHORT: Record<NoticeCategory, string> = {
  decision: "Decisões",
  war: "Guerras",
  battle: "Batalhas",
  siege: "Cercos",
  revolt: "Revoltas",
  succession: "Sucessões",
  omen: "Presságios",
  civBirth: "Nascimentos de povos",
  armyArrived: "Chegadas de exércitos",
  idea: "Ideias",
  distant: "Fatos distantes",
};

export const LAW_LABEL: Record<TimeLawAction, string> = {
  pause: "Pausar",
  slow: "Frear",
  notify: "Avisar",
  silence: "Silenciar",
};

export const LAW_HINT: Record<TimeLawAction, string> = {
  pause: "Para o tempo com um selo de cera",
  slow: "Cai para a velocidade 2",
  notify: "Só mostra o aviso",
  silence: "Vai direto para a Crônica",
};

export const SPEED_NAME: Record<Speed, string> = {
  1: "Lua fina",
  2: "Crescente",
  3: "Gibosa",
  4: "Cheia",
  5: "Cheia com halo",
};

export const SPEED_RHYTHM: Record<Speed, string> = {
  1: "1 dia por segundo",
  2: "1 semana por segundo",
  3: "1 mês por segundo",
  4: "1 estação por segundo",
  5: "1 ano por segundo",
};
