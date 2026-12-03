// Probe-only loader hook for scripts/sim/probeBasics.ts: instruments economy/construction.ts at load
// time (the game's source on disk is untouched). startBuild is renamed and wrapped (the wrapper is a
// hoisted function declaration, so the module's internal calls from investSlot / applyLotOrder go
// through it too) and runSlotMonth publishes the econ-core state + ctx on globalThis.
export async function load(url, context, next) {
  const r = await next(url, context);
  if (!/\/economy\/construction\.ts$/.test(url)) return r;
  let src = typeof r.source === "string" ? r.source : Buffer.from(r.source).toString("utf8");
  const a = "export function startBuild(";
  const b = "export function runSlotMonth(st: EconCore, slot: number, s: EconSettlementView, ctx: EconCoreCtx, day: number): void {";
  if (!src.includes(a) || !src.includes(b)) throw new Error("probeBasicsHooks: construction.ts changed; update the hook");
  src = src.replace(a, "function startBuild__probeOrig(");
  src = src.replace(b, `${b}\n  (globalThis as any).__probeCore = st;\n  (globalThis as any).__probeCtx = ctx;`);
  src += `
export function startBuild(st: any, slot: any, s: any, lot: any, b: any, depositId: any, owner: any, ctx: any): any {
  const r = startBuild__probeOrig(st, slot, s, lot, b, depositId, owner, ctx);
  const h = (globalThis as any).__probeStartBuild;
  if (h) h(st, slot, s, lot, b, owner, r, ctx);
  return r;
}
`;
  return { ...r, source: src, shortCircuit: true };
}
