"use client";
/**
 * Layered tooltips (M5 contract, docs/M5-SPEC.md "Tooltips e Enciclopédia").
 *
 *   <Tip term="riqueza">…</Tip>      tooltip from the encyclopedia entry
 *   <Tip text="…">…</Tip>            free text (may contain [[id]] / [[id|label]] links)
 *   <Term id="desgaste">desgaste</Term>  underlined term that opens a nested tooltip
 *
 * Behaviour: opens after a short hover; after 3 s it LOCKS (gold ring fills) and the
 * mouse may move into it; underlined terms inside open nested tooltips (max 3 open);
 * clicking a term or the title opens the entry in the Enciclopédia.
 */
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { claimRootTip, codexSfx, openEncyclopedia, releaseRootTip } from "./codexStore";
import { CATEGORY_LABEL, getEntry, resolveTerm, tipSummary } from "./entries";
import styles from "./Tip.module.css";

const MAX_OPEN = 3;
const LOCK_MS = 3000;
const OPEN_DELAY_ROOT = 320;
const OPEN_DELAY_NESTED = 160;

interface TipCtx {
  /** Number of tooltips open above this point (0 = not inside a tooltip). */
  depth: number;
  /** A nested tooltip tells its parent panel to stay open while it lives. */
  hold: (on: boolean) => void;
}

const Ctx = createContext<TipCtx>({ depth: 0, hold: () => {} });

export interface TipProps {
  /** Encyclopedia entry id (or alias). */
  term?: string;
  /** Free tooltip text; supports [[id]] and [[id|label]] links. */
  text?: string;
  /** Optional title over free text. */
  title?: string;
  /** Rich content instead of text. */
  content?: ReactNode;
  children: ReactNode;
  /** Render the trigger as block (div) instead of inline span. */
  block?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Preferred side; flips when there is no room. */
  side?: "below" | "above";
  /** Disable without unmounting. */
  disabled?: boolean;
}

export function Tip(props: TipProps): ReactNode {
  const { term, text, title, content, children, block, className, style, side, disabled } = props;
  const parent = useContext(Ctx);
  const depth = parent.depth;
  const canOpen = !disabled && depth < MAX_OPEN && !!(term || text || content);

  const triggerRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);

  const hoverTrigger = useRef(false);
  const hoverPanel = useRef(false);
  const childHolds = useRef(0);
  const lockedRef = useRef(false);
  const openRef = useRef(false);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const lockTimer = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    if (lockTimer.current !== null) window.clearTimeout(lockTimer.current);
    openTimer.current = closeTimer.current = lockTimer.current = null;
  }, []);

  const close = useCallback(() => {
    clearTimers();
    if (!openRef.current) return;
    openRef.current = false;
    lockedRef.current = false;
    hoverPanel.current = false;
    childHolds.current = 0;
    setOpen(false);
    setLocked(false);
  }, [clearTimers]);

  const lock = useCallback(() => {
    if (lockedRef.current || !openRef.current) return;
    lockedRef.current = true;
    setLocked(true);
    codexSfx("tick");
  }, []);

  const doOpen = useCallback(() => {
    openTimer.current = null;
    const el = triggerRef.current;
    if (!el) return;
    setAnchor(el.getBoundingClientRect());
    openRef.current = true;
    setOpen(true);
    if (depth === 0) claimRootTip(close);
    lockTimer.current = window.setTimeout(lock, LOCK_MS);
  }, [close, depth, lock]);

  const evaluate = useCallback(() => {
    const stay =
      hoverTrigger.current || childHolds.current > 0 || (lockedRef.current && hoverPanel.current);
    if (stay) {
      if (closeTimer.current !== null) {
        window.clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      return;
    }
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (!openRef.current || closeTimer.current !== null) return;
    // Locked tooltips forgive a short trip outside; unlocked ones close quickly.
    closeTimer.current = window.setTimeout(close, lockedRef.current ? 260 : 70);
  }, [close]);

  // Parent hold follows our own open state.
  const parentHold = parent.hold;
  useEffect(() => {
    if (!open || depth === 0) return;
    parentHold(true);
    return () => parentHold(false);
  }, [open, depth, parentHold]);

  useEffect(() => {
    if (!open || depth !== 0) return;
    return () => releaseRootTip(close);
  }, [open, depth, close]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  // Close on scroll/resize/escape (positions would be stale).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && t instanceof Node && panelRef.current?.contains(t)) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, close]);

  const panelRef = useRef<HTMLDivElement | null>(null);

  const onEnter = () => {
    if (!canOpen) return;
    hoverTrigger.current = true;
    if (openRef.current) {
      evaluate();
      return;
    }
    if (openTimer.current === null)
      openTimer.current = window.setTimeout(doOpen, depth === 0 ? OPEN_DELAY_ROOT : OPEN_DELAY_NESTED);
  };
  const onLeave = () => {
    hoverTrigger.current = false;
    evaluate();
  };

  const childCtx = useMemo<TipCtx>(
    () => ({
      depth: depth + 1,
      hold: (on: boolean) => {
        childHolds.current = Math.max(0, childHolds.current + (on ? 1 : -1));
        evaluate();
      },
    }),
    [depth, evaluate],
  );

  const Tag = block ? "div" : "span";
  return (
    <>
      <Tag
        ref={(el: HTMLElement | null) => {
          triggerRef.current = el;
        }}
        className={[block ? styles.triggerBlock : styles.trigger, className].filter(Boolean).join(" ")}
        style={style}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" || e.pointerType === "pen") onEnter();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" || e.pointerType === "pen") onLeave();
        }}
        onPointerDown={(e) => {
          // Touch: long-press-free toggle; a tap opens it already locked.
          if (e.pointerType === "touch" && canOpen) {
            if (openRef.current) close();
            else {
              hoverTrigger.current = false;
              doOpen();
              lock();
            }
          }
        }}
      >
        {children}
      </Tag>
      {open && anchor && typeof document !== "undefined"
        ? createPortal(
            <Ctx.Provider value={childCtx}>
              <TipPanel
                ref={panelRef}
                anchor={anchor}
                depth={depth}
                locked={locked}
                side={side}
                term={term}
                text={text}
                title={title}
                content={content}
                onEnter={() => {
                  hoverPanel.current = true;
                  evaluate();
                }}
                onLeave={() => {
                  hoverPanel.current = false;
                  evaluate();
                }}
                onLock={lock}
                onClose={close}
              />
            </Ctx.Provider>,
            document.body,
          )
        : null}
    </>
  );
}

interface PanelProps {
  ref: React.Ref<HTMLDivElement>;
  anchor: DOMRect;
  depth: number;
  locked: boolean;
  side?: "below" | "above";
  term?: string;
  text?: string;
  title?: string;
  content?: ReactNode;
  onEnter: () => void;
  onLeave: () => void;
  onLock: () => void;
  onClose: () => void;
}

function TipPanel(p: PanelProps): ReactNode {
  const entry = p.term ? resolveTerm(p.term) : undefined;
  const local = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = local.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    let left = p.anchor.left + p.anchor.width / 2 - w / 2;
    left = Math.max(8, Math.min(vw - w - 8, left));
    const roomBelow = vh - p.anchor.bottom - gap - 8;
    const roomAbove = p.anchor.top - gap - 8;
    let above = p.side === "above" ? roomAbove >= h || roomAbove > roomBelow : !(roomBelow >= h) && roomAbove > roomBelow;
    if (p.side === "above" && roomAbove < h && roomBelow >= h) above = false;
    let top = above ? p.anchor.top - gap - h : p.anchor.bottom + gap;
    top = Math.max(8, Math.min(vh - h - 8, top));
    setPos({ left, top, above });
  }, [p.anchor, p.side]);

  const heading = p.title ?? entry?.title;
  const body = p.content ?? (
    <RichText text={p.text ?? (entry ? tipSummary(entry) : p.term ?? "")} />
  );

  return (
    <div
      ref={(el) => {
        local.current = el;
        if (typeof p.ref === "function") p.ref(el);
        else if (p.ref) (p.ref as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }}
      role="tooltip"
      className={styles.panel}
      data-locked={p.locked ? "" : undefined}
      data-above={pos?.above ? "" : undefined}
      data-depth={p.depth}
      style={{
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        visibility: pos ? "visible" : "hidden",
        zIndex: 90 + p.depth,
      }}
      onPointerEnter={p.onEnter}
      onPointerLeave={p.onLeave}
      onPointerDown={(e) => {
        e.stopPropagation();
        p.onLock();
      }}
    >
      {heading ? (
        <div className={styles.head}>
          {entry ? (
            <button
              type="button"
              className={styles.title}
              onClick={() => openEncyclopedia(entry.id)}
              title="Abrir na Enciclopédia"
            >
              {heading}
            </button>
          ) : (
            <span className={styles.title}>{heading}</span>
          )}
          {entry ? <span className={styles.cat}>{CATEGORY_LABEL[entry.category]}</span> : null}
        </div>
      ) : null}
      <div className={styles.body}>{body}</div>
      <div className={styles.foot}>
        <svg className={styles.ring} viewBox="0 0 20 20" aria-hidden>
          <circle cx="10" cy="10" r="7" className={styles.ringBack} />
          <circle cx="10" cy="10" r="7" className={styles.ringFill} />
          <path d="M7.2 9.2V8a2.8 2.8 0 0 1 5.6 0v1.2M6.6 9.2h6.8v4.6H6.6z" className={styles.lockGlyph} />
        </svg>
        <span className={styles.hint}>
          {p.locked
            ? entry
              ? "Fixado · clique no título para a Enciclopédia"
              : "Fixado · passe o mouse nos termos sublinhados"
            : "Mantenha o mouse para fixar"}
        </span>
      </div>
    </div>
  );
}

// ---- Term ----

export interface TermProps {
  id: string;
  children?: ReactNode;
}

/** Underlined glossary term: hover opens a nested tooltip, click opens the encyclopedia. */
export function Term({ id, children }: TermProps): ReactNode {
  const entry = resolveTerm(id);
  const label = children ?? entry?.title ?? id;
  const inner = (
    <span
      className={styles.term}
      data-missing={entry ? undefined : ""}
      role="link"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        if (entry) openEncyclopedia(entry.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && entry) openEncyclopedia(entry.id);
      }}
    >
      {label}
    </span>
  );
  if (!entry) return inner;
  return <Tip term={entry.id}>{inner}</Tip>;
}

// ---- rich text ----

const LINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\*\*([^*]+)\*\*/g;

/** Renders text with [[id]] / [[id|label]] links as <Term> and **bold**. Paragraphs split on blank lines. */
export function RichText({ text, paragraphs }: { text: string; paragraphs?: boolean }): ReactNode {
  if (!paragraphs) return <>{inline(text)}</>;
  return (
    <>
      {text.split(/\n\s*\n/).map((para, i) => (
        <p key={i} className={styles.para}>
          {inline(para)}
        </p>
      ))}
    </>
  );
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  LINK_RE.lastIndex = 0;
  for (let m = LINK_RE.exec(text); m; m = LINK_RE.exec(text)) {
    if (m.index > last) out.push(<Fragment key={k++}>{text.slice(last, m.index)}</Fragment>);
    if (m[3] !== undefined) out.push(<strong key={k++}>{m[3]}</strong>);
    else {
      const id = m[1].trim();
      const label = m[2]?.trim() ?? (id.includes("-") ? (resolveTerm(id)?.title ?? id) : id);
      out.push(
        <Term key={k++} id={id}>
          {label}
        </Term>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(<Fragment key={k++}>{text.slice(last)}</Fragment>);
  return out;
}

/** Re-export so other owners can look up entries without importing entries.ts. */
export { getEntry };
