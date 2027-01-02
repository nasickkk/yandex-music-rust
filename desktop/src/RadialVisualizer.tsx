import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

const TAU = 2 * Math.PI;
const { sin, cos, pow } = Math;
const samples = 256;
const directions = Array.from({ length: samples }, (_, i) => {
  const angle = (i * TAU) / samples;
  return { angle, x: cos(angle), y: sin(angle) };
});
const spray = Array.from({ length: 460 }, () => [
  Math.random() * TAU,
  Math.random(),
  Math.random(),
  Math.random(),
]);

// Geometry only. Every displacement is scaled by a delayed PCM meter sample.
function swell(u: number, k: number, t: number) {
  const low =
    sin(3 * u + t * 0.66 - 5 * k) + 0.7 * sin(6 * u - 1.6 * t + 4 * k) + 0.33 * cos(10 * u - 9 * k + t);
  const chop = sin(14 * u - 2 * t + 3.1 * low + 5 * k) + 0.68 * sin(23 * u + 1.6 * t - 9 * k + low);
  const foam =
    sin(32 * u + 2.7 * chop + low - 3.1 * t + 9 * k) + 0.44 * sin(60 * u - 7 * k + 3 * low + 5 * t);
  return low * 11 + chop * 5.7 + foam * 2.7;
}

export function RadialVisualizer({
  attempt,
  playing,
  accent,
  large = false,
}: {
  attempt: number;
  playing: boolean;
  accent: string;
  large?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const size = large ? 460 : 296,
      inner = large ? 103 : 42,
      extent = large ? 83 : 69;
    const history = new Float32Array(34);
    let frame = 0,
      last = 0,
      phase = 0,
      smooth = 0,
      level = 0,
      visible = false,
      pending = false,
      disposed = false;
    el.width = el.height = size * 2;
    ctx.setTransform(2, 0, 0, 2, size, size);
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'lighter';
    function paint(c: CanvasRenderingContext2D) {
      c.clearRect(-size / 2, -size / 2, size, size);
      if (!playing) return;
      for (let j = 0; j < history.length; j++) {
        const k = j / (history.length - 1),
          e = history[j];
        if (e < 0.006) continue;
        const flow = k * 1.4 - phase * 0.66,
          crest = pow(0.5 + 0.5 * cos(flow * TAU), 4);
        const amp = pow(Math.max(0, sin(k * Math.PI)), 0.65) * e;
        const base = inner + k * extent;
        c.beginPath();
        for (let i = 0; i < samples; i++) {
          const { x, y, angle } = directions[i];
          const delta = swell(angle, k, phase) * (large ? 1.22 : 0.86) + 9 * sin(flow * TAU + angle * 3);
          const r = Math.max(inner * 0.94, base + amp * delta);
          if (i === 0) c.moveTo(x * r, y * r);
          else c.lineTo(x * r, y * r);
        }
        c.closePath();
        c.strokeStyle = j % 9 === 1 ? '#ffc8ed' : crest > 0.55 ? '#dfedff' : accent;
        c.lineWidth = 0.55 + crest * 0.48;
        c.globalAlpha = Math.min(0.75, e * 0.36 * (1 - pow(k, 2.4)) * (0.88 + 0.84 * crest));
        c.stroke();
      }
      if (motion.matches) return;
      c.fillStyle = '#efeaff';
      for (const [u, k, x, h] of spray) {
        const f = (k + phase * 0.115) % 1,
          angle = u + 0.05 * sin(2 * phase + h * 13 + 2 * f);
        const e = history[Math.floor(f * history.length)];
        if (e < 0.04) continue;
        const r = inner + extent * f * 1.32 + swell(angle, f, phase) * e * (0.5 + h * 0.35);
        if (r < inner + 2 || r >= size / 2 - 2) continue;
        c.globalAlpha =
          Math.min(0.92, (size / 2 - 2 - r) / 23) * e * (0.4 + 0.6 * sin(h * 53 + 2.4 * phase) ** 2);
        const dot = 0.65 + x * x * 1.4;
        c.fillRect(r * cos(angle), r * sin(angle), dot, dot);
      }
    }
    const bars = el.closest('.hero')?.querySelectorAll<HTMLElement>('.kicker .bars i');
    const resetBars = () => bars?.forEach((bar) => bar.style.removeProperty('transform'));
    const draw = (now: number) => {
      if (disposed || !visible || document.hidden || !playing) return;
      frame = requestAnimationFrame(draw);
      if (now - last < (motion.matches ? 100 : 32)) return;
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      smooth += (level - smooth) * (1 - Math.exp(-dt * (level > smooth ? 19 : 5)));
      if (motion.matches) history.fill(smooth);
      else {
        history.copyWithin(1, 0, -1);
        history[0] = smooth;
        phase += dt * (0.6 + smooth);
      }
      if (!motion.matches)
        bars?.forEach((bar, i) => {
          const energy = history[i * 2] ?? 0;
          bar.style.transform = 'scaleY(' + (0.5 + energy * (i % 2 ? 0.68 : 1.04)).toFixed(2) + ')';
        });
      else resetBars();
      paint(ctx);
    };
    let poll: number | undefined;
    function resume() {
      cancelAnimationFrame(frame);
      window.clearInterval(poll);
      resetBars();
      if (visible && !document.hidden && playing) {
        frame = requestAnimationFrame(draw);
        poll = window.setInterval(readLevel, 50);
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      resume();
    });
    observer.observe(el);
    document.addEventListener('visibilitychange', resume);
    function readLevel() {
      if (!visible || document.hidden || pending) return;
      pending = true;
      void invoke<number>('bass_level', { attempt })
        .then((v) => {
          level = Number.isFinite(v) ? Math.min(1, Math.max(0, v * 3.6)) : 0;
        })
        .catch(() => {
          level = 0;
        })
        .finally(() => {
          pending = false;
        });
    }
    return () => {
      disposed = true;
      resetBars();
      clearInterval(poll);
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [attempt, playing, accent, large]);
  return <canvas aria-label="Круговой визуализатор басов" className="sea" ref={canvas} />;
}
