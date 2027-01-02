import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Check, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useApp } from './app';
import { message, trackKey, type LibraryTrack, type Playlist, type RemoteTrack, type Track } from './model';
import { ArtForTrack, Filter, Icon, matches, Meta } from './ui';

type Source = 'library' | 'search' | 'liked';
type Result = { tracks: RemoteTrack[]; page: number; lastPage: number };
type Liked = { tracks: RemoteTrack[]; page: number; total: number };

export function PlaylistPicker({ playlist, members }: { playlist: Playlist; members: LibraryTrack[] }) {
  const { tracks, profile, pending, run, addToPlaylist } = useApp();
  const [source, setSource] = useState<Source>(profile ? 'search' : 'library');
  const [query, setQuery] = useState('');
  const [request, setRequest] = useState({ query: '', page: 0, revision: 0 });
  const [result, setResult] = useState<{ tracks: RemoteTrack[]; pages: number }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(60);
  const [added, setAdded] = useState(() => new Set(members.map(trackKey)));
  const local = useMemo(() => tracks.filter((t) => matches(t, query)), [tracks, query]);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    setError('');
    if (!profile || source === 'library' || (source === 'search' && !request.query)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const load = source === 'search'
      ? invoke<Result>('yandex_search', { query: request.query, page: request.page })
          .then((r) => ({ tracks: r.tracks, pages: r.lastPage + 1 }))
      : invoke<Liked>('yandex_liked_page', { page: request.page })
          .then((r) => ({ tracks: r.tracks, pages: Math.ceil(r.total / 50) }));
    load.then((r) => { if (live) setResult(r); })
      .catch((e) => { if (live) setError(message(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [source, profile, request]);

  function changeSource(next: Source) {
    setSource(next);
    setQuery('');
    setLimit(60);
    setRequest((r) => ({ query: '', page: 0, revision: r.revision + 1 }));
  }
  function select(track: Track) {
    void run(async () => {
      await addToPlaylist(playlist.id, track);
      setAdded((old) => new Set([...old, trackKey(track)]));
    });
  }
  const visible: Track[] = source === 'library' ? local.slice(0, limit) : (result?.tracks ?? []);
  return (
    <section className="playlist-picker">
      <h2>Добавить треки</h2>
      <p>{playlist.title} · {added.size} в плейлисте</p>
      <div className="tabs">
        <button type="button" className={source === 'library' ? 'selected' : ''} onClick={() => changeSource('library')}>Библиотека</button>
        <button type="button" disabled={!profile} className={source === 'search' ? 'selected' : ''} onClick={() => changeSource('search')}>Яндекс Музыка</button>
        <button type="button" disabled={!profile} className={source === 'liked' ? 'selected' : ''} onClick={() => changeSource('liked')}>Избранное Яндекса</button>
      </div>
      {source !== 'liked' && (
        <form className="searchbox picker-search" onSubmit={(e) => {
          e.preventDefault();
          if (source === 'search' && query.trim()) {
            setRequest((r) => ({ query: query.trim(), page: 0, revision: r.revision + 1 }));
          }
        }}>
          <Filter value={query} change={(v) => { setQuery(v); setLimit(60); }} />
          {source === 'search' && <button className="primary" disabled={!query.trim() || loading}>Найти</button>}
        </form>
      )}
      {loading ? <p>Загрузка…</p> : error ? (
        <><p role="alert">{error}</p><button onClick={() => setRequest((r) => ({ ...r, revision: r.revision + 1 }))}>Повторить</button></>
      ) : visible.length ? (
        <div className="picker-tracks">
          {visible.map((t) => {
            const exists = added.has(trackKey(t));
            return (
              <div className="picker-track" key={trackKey(t)}>
                <span className="row-art"><ArtForTrack track={t} /></span>
                <Meta title={t.title} artist={t.artists} />
                <Icon label={(exists ? 'Уже в плейлисте · ' : 'Добавить · ') + t.title} disabled={exists || pending} onClick={() => select(t)}>
                  {exists ? <Check /> : <Plus />}
                </Icon>
              </div>
            );
          })}
        </div>
      ) : <p>{source === 'search' && !request.query ? 'Введите название трека или имя исполнителя.' : 'Треки не найдены.'}</p>}
      {source === 'library' && limit < local.length && <button onClick={() => setLimit((n) => n + 60)}>Показать ещё</button>}
      {source !== 'library' && result && result.pages > 1 && (
        <div className="pager">
          <Icon label="Предыдущая страница" disabled={!request.page || loading} onClick={() => setRequest((r) => ({ ...r, page: r.page - 1 }))}><ChevronLeft /></Icon>
          <span>Страница {request.page + 1}</span>
          <Icon label="Следующая страница" disabled={request.page + 1 >= result.pages || loading} onClick={() => setRequest((r) => ({ ...r, page: r.page + 1 }))}><ChevronRight /></Icon>
        </div>
      )}
    </section>
  );
}
