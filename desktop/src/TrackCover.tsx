import { memo, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Disc3 } from 'lucide-react';
import type { LibraryTrack, RemoteTrack } from './model';

const cache = new Map<string, Promise<string | null>>();
const waiting = new Map<string, { start: () => void; cancel: () => void }>();
function startNext() {
  if (active >= 2) return;
  const next = waiting.entries().next().value;
  if (!next) return;
  waiting.delete(next[0]);
  next[1].start();
}
let active = 0;
export function resetCovers() {
  for (const request of waiting.values()) request.cancel();
  waiting.clear();
  cache.clear();
}

// Bound both decoded artwork retention and background work during fast scrolling.
function loadCover(kind: 'local' | 'yandex', id: string, priority = false) {
  const key = kind + ':' + id;
  const hit = cache.get(key);
  if (hit) {
    if (priority && waiting.has(key)) {
      const request = waiting.get(key)!;
      waiting.delete(key);
      request.start();
    }
    return hit;
  }
  const task = new Promise<string | null>((resolve) => {
    const start = () => {
      active++;
      const call =
        kind === 'local'
          ? invoke<string | null>('local_cover', { path: id })
          : invoke<string | null>('yandex_cover', { trackId: id });
      call
        .then(resolve)
        .catch(() => {
          if (cache.get(key) === task) cache.delete(key);
          resolve(null);
        })
        .finally(() => {
          active--;
          startNext();
        });
    };
    if (priority || active < 2) start();
    else waiting.set(key, { start, cancel: () => resolve(null) });
  });
  cache.set(key, task);
  if (cache.size > 96) {
    const oldest = cache.keys().next().value!;
    waiting.get(oldest)?.cancel();
    waiting.delete(oldest);
    cache.delete(oldest);
  }
  return task;
}

export function useCurrentCover(remote?: RemoteTrack, local?: string) {
  const [image, setImage] = useState<string | null>(null);
  const id = remote?.id,
    url = remote?.coverUrl;
  useEffect(() => {
    let live = true;
    setImage(url || null);
    if (!url && (local || id)) {
      void loadCover(local ? 'local' : 'yandex', (local || id)!, true).then((v) => {
        if (live) setImage(v);
      });
    }
    return () => {
      live = false;
    };
  }, [id, url, local]);
  return image;
}

export function Art({ index }: { index: number }) {
  const n = ((index % 9) + 9) % 9;
  return (
    <span
      aria-hidden="true"
      className="cover art"
      style={{ backgroundPosition: (n % 3) * 50 + '% ' + Math.floor(n / 3) * 50 + '%' }}
    />
  );
}
export function PlaylistArt({ id }: { id: number }) {
  return <Art index={[8, 3, 6, 2, 4, 1, 7, 5, 0][(id - 1) % 9] ?? 0} />;
}
export const TrackCover = memo(function TrackCover({
  url,
  track,
  enabled = true,
}: {
  url?: string | null;
  track?: LibraryTrack;
  enabled?: boolean;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  const id = track?.sourceId,
    kind = track?.sourceKind;
  useEffect(() => {
    setSrc(null);
    if (url || !enabled || !id || !kind || !node.current) return;
    let live = true,
      timeout: number;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timeout);
      if (!entry.isIntersecting) return;
      timeout = window.setTimeout(() => {
        observer.disconnect();
        void loadCover(kind, id).then((image) => {
          if (live) setSrc(image);
        });
      }, 120);
    });
    observer.observe(node.current);
    return () => {
      live = false;
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [url, enabled, id, kind]);
  const image = url || src;
  return (
    <span className="cover" ref={node} aria-hidden="true">
      {image && image !== failed ? (
        <img
          src={image}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(image)}
        />
      ) : (
        <Disc3 />
      )}
    </span>
  );
});
