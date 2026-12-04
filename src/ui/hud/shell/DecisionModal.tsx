"use client";

/**
 * M5 decision modal (GDD §6c, Paradox style): a central illuminated sheet with a picture, a title,
 * the text and 1–3 choices with their effects. Used for
 *  - the sim's `pendingEvent` (sim-diplo): the game pauses when it arrives (Lei do Tempo), the choice
 *    goes back as the `answerEvent` order;
 *  - notices the player clicks (NoticeStack balloons push a Decision through the shell store).
 * The game resumes on close only if this modal paused it.
 */
import { useEffect, useMemo, useRef } from "react";
import type { Bus } from "@/game/core/bus";
import type { Order } from "@/game/sim/types";
import type { TimeController } from "@/game/time/TimeController";
import { exposeDebugHandle, haptic } from "../hudStore";
import { EventGlyph } from "../eventGlyphs";
import { attachCrown, useCrownData } from "../crown/crownStore";
import { attachShell, useShell, type Decision } from "./shellStore";
import styles from "./Shell.module.css";

function eventDecision(bus: Bus, shell: ReturnType<typeof attachShell>, crown: ReturnType<typeof attachCrown>): Decision | null {
  const ev = shell.pendingEvent;
  if (!ev || !crown.player) return null;
  const choices = ev.choices.length ? ev.choices : [{ id: 0, label: "Assim seja" }];
  return {
    key: `event:${ev.id}`,
    kicker: "Evento",
    title: ev.title,
    body: ev.body,
    glyph: ev.glyph,
    pause: true,
    choices: choices.map((c, i) => ({
      label: c.label,
      effect: "effect" in c ? c.effect : undefined,
      tone: i === 0 ? "gold" : "ink",
      pick: () => {
        const order = { kind: "answerEvent", polityId: crown.player, eventId: ev.id, choice: c.id } as unknown as Order;
        void crown.submit(order, "seal");
        shell.answerEvent(ev.id);
      },
    })),
  };
}

export default function DecisionModal({ bus, time }: { bus: Bus; time: TimeController }) {
  const shell = useMemo(() => attachShell(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useShell(shell);
  useCrownData(crown);
  const ev = eventDecision(bus, shell, crown);
  const current: Decision | null = ev ?? shell.decisions[0] ?? null;
  const pausedByUs = useRef(false);
  // Dev handle: window.__topkings.shell (push a test decision: shell.pushDecision({...})).
  useEffect(() => exposeDebugHandle({ shell }), [shell]);
  const key = current?.key ?? "";
  const wantsPause = !!current?.pause;

  // Arrival: sound, and the pause when the decision asks for it.
  useEffect(() => {
    if (!key) return;
    bus.emit("sfx", { name: wantsPause ? "seal" : "open" });
    if (wantsPause && !time.state.paused) {
      time.pause("auto");
      pausedByUs.current = true;
    }
  }, [key, wantsPause, bus, time]);

  // Nothing left to decide: resume if we paused.
  useEffect(() => {
    if (key || !pausedByUs.current) return;
    pausedByUs.current = false;
    if (time.state.paused) time.resume("auto");
  }, [key, time]);

  // Notices (no pause) close with Esc; events must be answered.
  useEffect(() => {
    if (!current || current.pause) return;
    const k = current.key;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      bus.emit("sfx", { name: "close" });
      shell.popDecision(k);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [current, bus, shell]);

  if (!current) return null;
  const more = shell.decisions.length - (ev ? 0 : 1);
  return (
    <div
      className={styles.veil}
      onClick={(e) => {
        if (e.target !== e.currentTarget || current.pause) return;
        bus.emit("sfx", { name: "close" });
        shell.popDecision(current.key);
      }}
    >
      <article key={current.key} className={styles.decision} role="dialog" data-autopause aria-modal="true" aria-labelledby="tk-decision-title">
        {more > 0 && <span className={styles.decCount}>+{more}</span>}
        <div className={styles.decArt} aria-hidden>
          <span className={styles.decGlyph}>
            <svg viewBox="-16 -16 32 32" width="44" height="44">
              {current.glyph ? <EventGlyph kind={current.glyph} paint="#f6d98a" /> : <path d="M0 -12 L3 -3 L12 -3 L5 3 L8 12 L0 6 L-8 12 L-5 3 L-12 -3 L-3 -3 Z" fill="#f6d98a" stroke="#8a6421" strokeWidth={1} />}
            </svg>
          </span>
        </div>
        {current.kicker && <div className={styles.decKicker}>{current.kicker}</div>}
        <h2 id="tk-decision-title" className={styles.decTitle}>
          {current.title}
        </h2>
        {current.body && <p className={styles.decBody}>{current.body}</p>}
        <div className={styles.decChoices}>
          {current.choices.map((c, i) => (
            <button
              key={i}
              type="button"
              className={styles.decChoice}
              data-tone={c.tone ?? "gold"}
              style={{ animationDelay: `${180 + i * 70}ms` }}
              onClick={() => {
                haptic([8, 20, 8]);
                c.pick();
                shell.popDecision(current.key);
              }}
            >
              {c.label}
              {c.effect && <span className={styles.decEffect}>{c.effect}</span>}
            </button>
          ))}
        </div>
      </article>
    </div>
  );
}
