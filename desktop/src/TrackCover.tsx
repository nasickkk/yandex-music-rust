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
function loadCover(
  kind: 'local' | 'yandex' | 'playlist',
  id: string,
  priority = false,
  hint?: string | null
) {
  const key = kind + ':' + id;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    if (priority && active < 3 && waiting.has(key)) {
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
          : invoke<string | null>('yandex_cover', {
              trackId: kind === 'playlist' ? null : id,
              hint: hint ?? null,
            });
      call
        .then((image) => {
          if (!image && cache.get(key) === task) cache.delete(key);
          resolve(image);
        })
        .catch(() => {
          if (cache.get(key) === task) cache.delete(key);
          resolve(null);
        })
        .finally(() => {
          active--;
          startNext();
        });
    };
    if (active < (priority ? 3 : 2)) start();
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
    setImage(null);
    if (url?.startsWith('data:image/')) {
      setImage(url);
      return;
    }
    if (local || id) {
      void loadCover(local ? 'local' : 'yandex', (local || id)!, true, url).then((v) => {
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
  remoteId,
  enabled = true,
}: {
  url?: string | null;
  track?: LibraryTrack;
  remoteId?: string;
  enabled?: boolean;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  const direct = url?.startsWith('data:image/') ? url : null;
  const hint = direct ? null : url;
  const id = track?.sourceId || remoteId || hint,
    kind = track?.sourceKind ?? (remoteId ? 'yandex' : 'playlist');
  useEffect(() => {
    setSrc(null);
    if (direct || !enabled || !id || !kind || !node.current) return;
    let live = true,
      visible = false,
      timeout: number;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timeout);
      visible = entry.isIntersecting;
      if (!entry.isIntersecting) {
        setSrc(null);
        return;
      }
      timeout = window.setTimeout(() => {
        void loadCover(kind, id, false, hint).then((image) => {
          if (live && visible) setSrc(image);
        });
      }, 120);
    });
    observer.observe(node.current);
    return () => {
      live = false;
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [direct, hint, enabled, id, kind]);
  const image = direct || src;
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
