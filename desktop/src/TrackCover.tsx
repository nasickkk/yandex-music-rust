import { memo, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Disc3 } from 'lucide-react';
import type { LibraryTrack, RemoteTrack } from './model';

// One flag per stage per page. Never forward a browser exception or URL.
const observed = new Set<string>();
function stage(name: string) {
  if (observed.has(name)) return;
  observed.add(name);
  void invoke('cover_stage', { stage: name }).catch(() => {});
}
stage('ready');
document.addEventListener('securitypolicyviolation', (e) => {
  if (e.effectiveDirective === 'img-src') stage('blocked');
});
async function decoded(data: string | null) {
  if (!data) {
    stage('empty');
    return null;
  }
  if (typeof data !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(data)) {
    stage('invalid');
    return null;
  }
  const img = new Image();
  img.src = data;
  try {
    await img.decode();
    stage('decoded');
    return data;
  } catch {
    stage('decode_error');
    return null;
  }
}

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
  hint?: string | null,
  albumId?: string | null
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
      if (kind !== 'local') stage('requested');
      const call =
        kind === 'local'
          ? invoke<string | null>('local_cover', { path: id })
          : invoke<string | null>('yandex_cover', {
              trackId: kind === 'playlist' ? null : id,
              hint: hint ?? null,
              albumId: albumId ?? null,
            });
      (kind === 'local' ? call : call.then(decoded))
        .then((image) => {
          if (!image && cache.get(key) === task) cache.delete(key);
          resolve(image);
        })
        .catch(() => {
          if (kind !== 'local') stage('ipc_error');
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

function watchCover(
  kind: 'local' | 'yandex' | 'playlist',
  id: string,
  priority: boolean,
  hint: string | null | undefined,
  album: string | null | undefined,
  set: (image: string | null) => void
) {
  let active = true,
    timer: number | undefined,
    retries = 0,
    busy = false,
    complete = false;
  async function fetchImage() {
    if (!active || busy || complete) return;
    busy = true;
    const image = await loadCover(kind, id, priority, hint, album);
    busy = false;
    if (!active) return;
    set(image);
    if (image) {
      complete = true;
      return;
    }
    if (kind !== 'local' && retries < 2) {
      stage('retry');
      timer = window.setTimeout(fetchImage, [1500, 8000][retries++]);
    }
  }
  void fetchImage();
  window.addEventListener('online', fetchImage);
  return () => {
    active = false;
    clearTimeout(timer);
    window.removeEventListener('online', fetchImage);
  };
}
export function useCurrentCover(remote?: RemoteTrack, local?: string) {
  const [image, setImage] = useState<string | null>(null);
  const id = remote?.id,
    url = remote?.coverUrl,
    album = remote?.albumId;
  useEffect(() => {
    setImage(null);
    if (url?.startsWith('data:image/')) {
      setImage(url);
      return;
    }
    if (local || id)
      return watchCover(local ? 'local' : 'yandex', (local || id)!, true, url, album, setImage);
  }, [id, url, local, album]);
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
  albumId,
  enabled = true,
}: {
  url?: string | null;
  track?: LibraryTrack;
  remoteId?: string;
  albumId?: string | null;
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
    let cancel: (() => void) | undefined, timeout: number;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timeout);
      cancel?.();
      if (!entry.isIntersecting) {
        setSrc(null);
        return;
      }
      timeout = window.setTimeout(() => {
        cancel = watchCover(kind, id, false, hint, albumId, setSrc);
      }, 120);
    });
    observer.observe(node.current);
    return () => {
      cancel?.();
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [direct, hint, enabled, id, kind, albumId]);
  const image = direct || src;
  return (
    <span className="cover" ref={node} aria-hidden="true">
      {image && image !== failed ? (
        <img
          src={image}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            if (e.currentTarget.closest('footer')) stage('player');
            else if (e.currentTarget.closest('.tile')) stage('tile');
          }}
          onError={() => {
            stage('image_error');
            if (id) cache.delete(kind + ':' + id);
            setFailed(image);
          }}
        />
      ) : (
        <Disc3 />
      )}
    </span>
  );
});
