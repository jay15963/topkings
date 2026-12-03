"use client";
/**
 * A number that rolls from its last value to the new one (ease-out, ~0.7 s). Used by the Teia blocks
 * (Feira centrality, Rotas da Coroa): figures that change every month never jump.
 */
import { useEffect, useRef, useState } from "react";

export default function CountUp({ value, format, ms = 700 }: { value: number; format: (v: number) => string; ms?: number }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  const cur = useRef(0);
  useEffect(() => {
    from.current = cur.current;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - k) * (1 - k) * (1 - k);
      cur.current = from.current + (value - from.current) * e;
      setShown(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <>{format(Number.isFinite(value) ? shown : value)}</>;
}
