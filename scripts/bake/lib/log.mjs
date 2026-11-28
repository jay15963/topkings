// Tiny structured logger for the bake pipeline.
const t0 = Date.now();

function stamp() {
  const s = ((Date.now() - t0) / 1000).toFixed(1).padStart(6, " ");
  return `[bake ${s}s]`;
}

export const log = {
  step(name) {
    console.log(`\n${stamp()} ── ${name} ──`);
  },
  info(...args) {
    console.log(stamp(), ...args);
  },
  warn(...args) {
    console.warn(stamp(), "WARN", ...args);
  },
  error(...args) {
    console.error(stamp(), "ERROR", ...args);
  },
};

export function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Time an async function and log its duration. */
export async function timed(label, fn) {
  const s = Date.now();
  const r = await fn();
  log.info(`${label} done in ${((Date.now() - s) / 1000).toFixed(1)}s`);
  return r;
}
