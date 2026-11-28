/**
 * Node factories that keep the audio thread light: modulated or automated filter/oscillator params
 * are switched to k-rate (one value per 128-frame block, ~2.7 ms) so the browser does not recompute
 * biquad coefficients or wavetable lookups per sample. Vibrato, sweeps and gusts are far slower than that.
 */
function kRate(...params: AudioParam[]): void {
  for (const p of params) {
    try {
      if ("automationRate" in p) p.automationRate = "k-rate";
    } catch {
      /* some engines lock the rate; harmless */
    }
  }
}

export function kBiquad(ctx: BaseAudioContext): BiquadFilterNode {
  const b = ctx.createBiquadFilter();
  kRate(b.frequency, b.detune, b.Q, b.gain);
  return b;
}

export function kOsc(ctx: BaseAudioContext): OscillatorNode {
  const o = ctx.createOscillator();
  kRate(o.frequency, o.detune);
  return o;
}
