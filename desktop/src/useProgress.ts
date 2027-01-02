import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import type { AudioStatus } from './usePlayback';

// Events are best-effort. Reconcile after sleep or a lost terminal event,
// without racing a newer command or a more recent progress notification.
export function useProgress(
  attempt: number | undefined,
  revision: { current: number },
  receive: (result: AudioStatus) => void
) {
  const handler = useRef(receive);
  handler.current = receive;
  useEffect(() => {
    if (attempt === undefined) return;
    let alive = true,
      checking = false,
      last = performance.now(),
      sequence = 0;
    let unlisten: (() => void) | undefined;
    function apply(result: AudioStatus) {
      if (!alive || result.attempt !== attempt) return;
      sequence++;
      last = performance.now();
      handler.current(result);
    }
    listen<AudioStatus>('audio-progress', ({ payload }) => apply(payload))
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {
        last = -Infinity;
      });
    async function reconcile() {
      if (checking || !alive) return;
      checking = true;
      const before = revision.current,
        seq = sequence;
      try {
        const result = await invoke<AudioStatus>('audio_command', { action: { type: 'status' } });
        if (before === revision.current && seq === sequence) apply(result);
      } catch {
        /* The next heartbeat will retry. */
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(() => {
      if (performance.now() - last >= 1500) void reconcile();
    }, 2500);
    const wake = () => {
      if (!document.hidden) void reconcile();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      alive = false;
      unlisten?.();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [attempt, revision]);
}
