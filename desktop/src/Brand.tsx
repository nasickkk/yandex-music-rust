import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { brandClick, initialClicks } from './brand-trigger';

function playBlast(ctx: AudioContext, volume: number) {
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(rate * 1.65), rate);
  const data = buffer.getChannelData(0);
  // Original synthetic effect: rising granular hiss, then falling broadband
  // noise and a low-frequency impact. No game asset is copied.
  let seed = 123456789,
    low = 0,
    previous = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    low += 0.08 * (noise - low);
    const high = noise - previous;
    previous = noise;
    if (t < 0.7) {
      const rise = Math.pow(t / 0.7, 1.3);
      data[i] = 0.16 * high * rise * (0.8 + 0.2 * Math.sin(t * 90));
    } else {
      const d = t - 0.7;
      const attack = Math.min(1, d / 0.009);
      const envelope = attack * Math.exp(-d * 6.8);
      const impact = Math.sin(2 * Math.PI * (85 * d - 22 * d * d)) * Math.exp(-d * 9);
      data[i] = Math.max(-1, Math.min(1, envelope * (0.68 * low + 0.18 * noise + 0.32 * impact)));
    }
  }
  const source = ctx.createBufferSource(),
    gain = ctx.createGain();
  source.buffer = buffer;
  gain.gain.value = 0.55 * Math.max(0, Math.min(1, volume));
  source.connect(gain);
  gain.connect(ctx.destination);
  source.onended = () => {
    source.disconnect();
    gain.disconnect();
  };
  source.start();
}

// Hand-drawn vector letterforms, independent of installed fonts.
export function NocturnWordmark() {
  return (
    <>
      <svg className="mark" viewBox="0 0 52 50" fill="currentColor">
        <path d="M37 3C14 -1 0 23 10 38C17 49 34 52 47 28C35 43 20 40 17 30C13 19 24 5 37 3Z" />
        <path d="M5 33C30 30 49 17 51 9C49 19 24 36 2 37Q-4 36 10 26Q3 33 5 33Z" />
        <path d="M36 5C35 14 35 15 26 18C34 18 34 20 34 27C35 20 36 18 44 16C36 16 36 14 36 5ZM45 2L45.9 5.5L49 6L45.6 7L45 10L44.4 7L41 6L44.5 5.6Z" />
      </svg>
      <svg className="word" viewBox="0 0 293 54" fill="currentColor" fillRule="evenodd">
        <g transform="skewX(-9) translate(9 0)">
          <path d="M-5 7L6 6L33 38L34 7L43 5L39 8L36 51L4 14L4 47L-2 49L0 43L1 11Z" />
          <path d="M64 5C93 4 91 48 64 49C33 50 38 6 64 5ZM61 8C43 10 49 49 67 46C85 44 78 6 61 8Z" />
          <path d="M126 17C122 11 119 8 111 8C90 9 94 46 112 46Q123 46 128 35L126 46C75 65 78 -9 126 7Z" />
          <path d="M133 6L172 6L172 16Q170 9 157 9L157 45L161 48L145 48L149 45L149 9Q135 9 131 15Z" />
          <path d="M175 6H190L187 9V32C187 51 211 47 211 32L210 9L207 6H218L215 9L214 33C214 54 179 56 179 33V10Z" />
          <path d="M221 6H238C260 6 255 27 241 29Q252 47 265 52Q249 52 235 31L232 30L232 45L236 48H220L224 45V9ZM232 9V27C248 28 248 7 232 9Z" />
          <path d="M252 5H261L286 37L287 8L284 6H294L291 9L289 50L259 14L260 44L256 40L256 10Z" />
        </g>
      </svg>
    </>
  );
}
export function Brand({ volume, external }: { volume: number; external: boolean }) {
  const clicks = useRef(initialClicks);
  const audio = useRef<AudioContext | null>(null);
  const timers = useRef<number[]>([]);
  const [phase, setPhase] = useState<'idle' | 'hiss' | 'blast'>('idle');
  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      void audio.current?.close().catch(() => {});
    },
    []
  );
  function click() {
    if (external) return;
    const result = brandClick(clicks.current, performance.now());
    clicks.current = result.state;
    if (!result.trigger) return;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setPhase('hiss');
    try {
      if (volume > 0) {
        const ctx = audio.current ?? new AudioContext();
        audio.current = ctx;
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === 'running') playBlast(ctx, (10 ** (3 * volume) - 1) / 999);
          })
          .catch(() => {});
      }
    } catch {
      /* Visual effect remains available when Web Audio is unavailable. */
    }
    timers.current.push(window.setTimeout(() => setPhase('blast'), 700));
    timers.current.push(window.setTimeout(() => setPhase('idle'), 3100));
  }
  return (
    <>
      <button type="button" className="brand nocturn-brand" aria-label="NOCTURN" onClick={click}>
        <NocturnWordmark />
      </button>
      {phase !== 'idle' &&
        createPortal(
          <div className={'nocturn-egg ' + phase} aria-hidden="true">
            <div className="egg-shockwave" />
            <div className="egg-text">
              ПОШЁЛ
              <br />
              НАХУЙ
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
