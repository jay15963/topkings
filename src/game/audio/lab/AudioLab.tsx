"use client";

/**
 * Dev-only audio lab (/lab/audio): trigger every sound, drive the scene by hand, and measure levels
 * offline (peak / RMS / LUFS / centroid). Also exposed on `window.__audioLab` for automation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SfxName, ZoomBand } from "../../core/types";
import { AudioEngine, type AudioScene, type AudioVolumes } from "../AudioEngine";
import { analyse, labBank, measureLong, measurePauseSweep, measureSfx, measureWorld, pumpAll, pumpLive, renderOffline, type Metrics } from "./measure";
import styles from "./AudioLab.module.css";

const SFX: { name: SfxName; label: string }[] = [
  { name: "awaken", label: "Despertar" },
  { name: "pause", label: "Pausa (gongo)" },
  { name: "resume", label: "Retomar (sino)" },
  { name: "seal", label: "Lacre (pausa auto)" },
  { name: "notice", label: "Aviso (carrilhão)" },
  { name: "rustle", label: "Farfalhar" },
  { name: "tick", label: "Tique de pena" },
  { name: "open", label: "Abrir" },
  { name: "close", label: "Fechar" },
  { name: "flyTo", label: "Voo (pincelada)" },
  { name: "stamp", label: "Nasce um povo (fanfarra + carimbo)" },
  { name: "follow", label: "Bando escolhido" },
  { name: "crack", label: "Secessão (rachadura)" },
  { name: "colony", label: "Colônia (trompa distante)" },
  { name: "cityGrow", label: "Cidade cresce (martelo + sino)" },
  { name: "reveal", label: "Mar de nuvens se abre (vento e papel)" },
  { name: "lumeGain", label: "Lume capturado" },
  { name: "lumeFade", label: "Nascente se apaga" },
  { name: "numeBorn", label: "Nasce um Nume (coro)" },
  { name: "lacuna", label: "A Lacuna aparece" },
  { name: "silence", label: "O Silêncio (30 s + pena)" },
  // M2a "A Coroa" (docs/M2-SPEC.md §10)
  { name: "dynasty", label: "Nasce a casa (fanfarra + lacre)" },
  { name: "warDeclared", label: "Guerra declarada (tambores + trompa)" },
  { name: "peace", label: "Paz (sinos + coro)" },
  { name: "armySelect", label: "Hoste selecionada (couro e metal)" },
  { name: "orderGiven", label: "Ordem dada (pena + rufar)" },
  { name: "orderRejected", label: "Ordem recusada (pena seca)" },
  { name: "routeDraw", label: "Rota traçada (tinta)" },
  { name: "armyRaised", label: "Hoste erguida (tambores, pés)" },
  { name: "armyArrived", label: "Hoste chegou (trompa)" },
  { name: "battleStart", label: "Batalha começa (choque + trompas)" },
  { name: "battleCommit", label: "Reservas lançadas" },
  { name: "battleRetreat", label: "Recuar (trompa descendo)" },
  { name: "battleWon", label: "Vitória (metais + sinos)" },
  { name: "battleLost", label: "Derrota (coro grave)" },
  { name: "siegeBegin", label: "Cerco começa (martelos)" },
  { name: "siegeFell", label: "Muralha cai (pedra)" },
  { name: "colonists", label: "Colonos partem (carros, flauta)" },
  { name: "tormenta", label: "Tormenta (trovão + chuva)" },
  { name: "tremor", label: "Tremor (estrondo)" },
  { name: "rulerDied", label: "Morre o governante (sino)" },
];

function bandFor(widthKm: number): ZoomBand {
  return widthKm > 8000 ? "atlas" : widthKm > 1500 ? "campanha" : "campo";
}

declare global {
  interface Window {
    __audioLab?: Record<string, unknown>;
  }
}

export default function AudioLab() {
  const engineRef = useRef<AudioEngine | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [debug, setDebug] = useState<ReturnType<AudioEngine["debug"]>>(null);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState(3);
  const [logW, setLogW] = useState(Math.log(36000));
  const [sea, setSea] = useState(0.68);
  const [night, setNight] = useState(0.4);
  const [mountain, setMountain] = useState(0.06);
  const [war, setWar] = useState(0);
  const [battle, setBattle] = useState(0);
  const [volumes, setVolumesState] = useState<AudioVolumes>({ master: 0.8, music: 0.7, sfx: 0.8, ambience: 0.7 });
  const [muted, setMutedState] = useState(false);
  const [results, setResults] = useState<Metrics[]>([]);
  const [trace, setTrace] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const sceneRef = useRef<AudioScene | null>(null);

  const widthKm = Math.round(Math.exp(logW));
  useEffect(() => {
    sceneRef.current = { paused, speed, band: bandFor(widthKm), widthKm, seaFraction: sea, nightFraction: night, mountainFraction: mountain, war, battle };
  }, [paused, speed, widthKm, sea, night, mountain, war, battle]);

  useEffect(() => {
    const engine = new AudioEngine({ persist: false });
    engineRef.current = engine;
    const sceneTimer = setInterval(() => sceneRef.current && engine.setScene(sceneRef.current), 100);
    const debugTimer = setInterval(() => setDebug(engine.debug()), 400);
    const onVis = () => (document.hidden ? engine.suspend() : engine.resume());
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(sceneTimer);
      clearInterval(debugTimer);
      document.removeEventListener("visibilitychange", onVis);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const run = useCallback(async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label);
    try {
      return await fn();
    } catch (e) {
      console.error("[audio lab]", e);
      return undefined;
    } finally {
      setBusy("");
    }
  }, []);

  const measureAll = useCallback(async () => {
    const out: Metrics[] = [];
    const sfx = await run("efeitos", () => measureSfx());
    if (sfx) out.push(...sfx);
    const sfxFull = await run("efeitos no volume máximo", () => measureSfx({ master: 1, music: 1, sfx: 1, ambience: 1 }));
    if (sfxFull) out.push(...sfxFull.map((m) => ({ ...m, name: `${m.name} @100%` })));
    const world = await run("música + ambiente", () => measureWorld("both"));
    if (world) out.push(...world);
    const music = await run("só música", () => measureWorld("music"));
    if (music) out.push(...music);
    const amb = await run("só ambiente", () => measureWorld("ambience"));
    if (amb) out.push(...amb);
    const sweep = await run("pausa", () => measurePauseSweep());
    if (sweep) out.push(sweep);
    setResults(out);
    if (window.__audioLab) window.__audioLab.results = out;
    return out;
  }, [run]);

  const long = useCallback(
    async (seconds = 300) => {
      const r = await run(`render longo ${seconds}s`, () => measureLong(seconds));
      if (!r) return undefined;
      setResults((prev) => [...prev, r.metrics]);
      setTrace(r.trace);
      return r;
    },
    [run],
  );

  useEffect(() => {
    window.__audioLab = {
      engine: () => engineRef.current,
      measureAll,
      measureSfx,
      measureWorld,
      measurePauseSweep,
      measureLong: long,
      renderOffline,
      analyse,
      pumpAll,
      pumpLive,
      labBank,
      results: [],
    };
    return () => {
      delete window.__audioLab;
    };
  }, [measureAll, long]);

  const eng = () => engineRef.current;
  const unlock = async () => {
    await eng()?.unlock();
    setUnlocked(true);
  };
  const play = (name: SfxName, opts?: { speed?: number; amount?: number }) => eng()?.play(name, opts);
  const togglePause = () => {
    play(paused ? "resume" : "pause");
    setPaused(!paused);
  };
  const changeSpeed = (s: number) => {
    setSpeed(s);
    play("speed", { speed: s });
    if (paused) {
      setPaused(false);
      play("resume");
    }
  };
  const setVol = (k: keyof AudioVolumes, v: number) => {
    const next = { ...volumes, [k]: v };
    setVolumesState(next);
    eng()?.setVolumes({ [k]: v });
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Laboratório de Áudio</h1>
        <p>Era do Lume · música generativa, ambiente e efeitos — tudo sintetizado.</p>
      </header>

      <section className={styles.card}>
        <div className={styles.row}>
          <button className={styles.primary} onClick={unlock} disabled={unlocked}>
            {unlocked ? "Áudio ativo" : "Ativar áudio"}
          </button>
          <button onClick={() => eng()?.suspend()}>Suspender</button>
          <button onClick={() => eng()?.resume()}>Retomar contexto</button>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={muted}
              onChange={(e) => {
                setMutedState(e.target.checked);
                eng()?.setMuted(e.target.checked);
              }}
            />
            Mudo
          </label>
        </div>
        {debug && (
          <p className={styles.debug}>
            {debug.state} · {debug.time.toFixed(1)} s · semente {debug.seed} · {debug.started ? "tocando" : "aguardando"} · tom{" "}
            {debug.key} {debug.mode} · seção {debug.section} ({Math.round(debug.sectionLeft)} s) · acorde {debug.chord} · intensidade{" "}
            {debug.intensity} · {debug.bpm} bpm · coro {debug.choir ? "sim" : "não"} · tambor {debug.drums} · {debug.paused ? "pausado" : "rodando"}
          </p>
        )}
      </section>

      <section className={styles.card}>
        <h2>Efeitos</h2>
        <div className={styles.grid}>
          {SFX.map((s) => (
            <button key={s.name} onClick={() => play(s.name)}>
              {s.label}
            </button>
          ))}
        </div>
        <h2>Tempo</h2>
        <div className={styles.row}>
          <button className={paused ? styles.active : ""} onClick={togglePause}>
            {paused ? "Retomar" : "Pausar"}
          </button>
          {[1, 2, 3, 4, 5].map((s) => (
            <button key={s} className={!paused && speed === s ? styles.active : ""} onClick={() => changeSpeed(s)}>
              Vel. {s}
            </button>
          ))}
        </div>
      </section>

      <section className={styles.card}>
        <h2>Cena</h2>
        <Slider label={`Largura visível: ${widthKm.toLocaleString("pt-BR")} km (${bandFor(widthKm)})`} min={Math.log(150)} max={Math.log(40000)} step={0.01} value={logW} onChange={setLogW} />
        <Slider label={`Mar: ${Math.round(sea * 100)}%`} value={sea} onChange={setSea} />
        <Slider label={`Noite: ${Math.round(night * 100)}%`} value={night} onChange={setNight} />
        <Slider label={`Montanhas: ${Math.round(mountain * 100)}%`} value={mountain} onChange={setMountain} />
        <Slider label={`Guerra: ${Math.round(war * 100)}%`} value={war} onChange={setWar} />
        <Slider label={`Batalha: ${Math.round(battle * 100)}%`} value={battle} onChange={setBattle} />
      </section>

      <section className={styles.card}>
        <h2>Volumes</h2>
        {(["master", "music", "sfx", "ambience"] as const).map((k) => (
          <Slider key={k} label={`${{ master: "Geral", music: "Música", sfx: "Efeitos", ambience: "Ambiente" }[k]}: ${Math.round(volumes[k] * 100)}%`} value={volumes[k]} onChange={(v) => setVol(k, v)} />
        ))}
      </section>

      <section className={styles.card}>
        <h2>Medição offline</h2>
        <div className={styles.row}>
          <button className={styles.primary} disabled={!!busy} onClick={() => void measureAll()}>
            Medir tudo
          </button>
          <button disabled={!!busy} onClick={() => void long(300)}>
            Render longo (5 min)
          </button>
          {busy && <span className={styles.busy}>Medindo {busy}…</span>}
        </div>
        {results.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Som</th>
                  <th>Pico dBFS</th>
                  <th>RMS dBFS</th>
                  <th>LUFS máx</th>
                  <th>LUFS int</th>
                  <th>Centroide Hz</th>
                  <th>Cauda s</th>
                  <th>Clip</th>
                  <th>×tempo real</th>
                  <th>Janelas</th>
                </tr>
              </thead>
              <tbody>
                {results.map((m, i) => (
                  <tr key={i} className={m.peakDb > -1 || m.clipped > 0 || m.nan ? styles.bad : ""}>
                    <td>{m.name}</td>
                    <td>{m.peakDb}</td>
                    <td>{m.rmsDb}</td>
                    <td>{m.lufsMax}</td>
                    <td>{m.lufsInt}</td>
                    <td>{m.centroidHz}</td>
                    <td>{m.tailSec}</td>
                    <td>{m.clipped}</td>
                    <td>{m.realtimeX}</td>
                    <td className={styles.small}>{m.windows?.join(" ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {trace.length > 0 && <pre className={styles.trace}>{trace.join("\n")}</pre>}
      </section>
    </div>
  );
}

function Slider(props: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <label className={styles.slider}>
      <span>{props.label}</span>
      <input
        type="range"
        min={props.min ?? 0}
        max={props.max ?? 1}
        step={props.step ?? 0.01}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}
