import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { message } from './model';

// At most one request in flight. A final write survives coalescing with the
// next gesture. Position/status replies never roll the thumb back.
export function useVolume(initial: number, report: (text: string) => void) {
  const [value, setValue] = useState<number>();
  const queue = useRef<Array<{ value: number; persist: boolean }>>([]);
  const running = useRef(false);
  const timer = useRef<number>(undefined);
  const lastAudible = useRef(1);
  async function drain() {
    if (running.current) return;
    running.current = true;
    try {
      while (queue.current.length) {
        const update = queue.current.shift()!;
        try {
          await invoke('sound_volume', update);
        } catch (e) {
          if (update.persist) {
            report(message(e));
            if (!queue.current.length) setValue(undefined);
          }
        }
        if (!update.persist && queue.current.length && !queue.current[0].persist)
          await new Promise((resolve) => window.setTimeout(resolve, 16));
      }
    } finally {
      running.current = false;
    }
  }
  function send(v: number, persist: boolean) {
    setValue(v);
    if (v > 0) lastAudible.current = v;
    if (persist) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    const tail = queue.current.at(-1);
    if (tail && !tail.persist) queue.current.pop();
    queue.current.push({ value: v, persist });
    if (persist) void drain();
    else if (!timer.current)
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        void drain();
      }, 24);
  }
  const position = value ?? initial;
  return {
    position,
    preview: (v: number) => send(v, false),
    commit: (v: number) => send(v, true),
    toggle: () => {
      if (position) lastAudible.current = position;
      send(position ? 0 : lastAudible.current, true);
    },
  };
}
