import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ChevronLeft, ChevronRight, UserRound } from 'lucide-react';
import { useApp } from './app';
import { message, yandexId, isSaved, type ArtistRef, type ArtistInfo, type AlbumInfo, type RemoteTrack, type Track } from './model';
import { TrackCover } from './TrackCover';
import { Empty, Icon, Meta, TrackList } from './ui';

type Slice<T> = { items: T[]; page: number; hasNext: boolean };
type AlbumData = { title: string; artists: string; coverUrl?: string | null; year?: number | null; tracks: RemoteTrack[] };

function useRequest<T>(command: string, args: Record<string, unknown>, enabled = true) {
  const key = JSON.stringify(args);
  const [retry, setRetry] = useState(0);
  const requestKey = command + ':' + key + ':' + retry;
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    invoke<T>(command, JSON.parse(key))
      .then((data) => { if (live) setState({ key: requestKey, data }); })
      .catch((e) => { if (live) setState({ key: requestKey, error: message(e) }); });
    return () => { live = false; };
  }, [enabled, requestKey]);
  const current = enabled && state?.key === requestKey ? state : undefined;
  return { data: current?.data, error: current?.error, retry: () => setRetry((n) => n + 1) };
}

function Loading({ error, retry }: { error?: string; retry: () => void }) {
  return error ? <Empty title="Не удалось загрузить данные"><p role="alert">{error}</p><button onClick={retry}>Повторить</button></Empty> : <p>Загрузка…</p>;
}
function Pages({ page, hasNext, change }: { page: number; hasNext: boolean; change: (page: number) => void }) {
  return <div className="pager">
    <Icon label="Предыдущая страница" disabled={!page} onClick={() => change(page - 1)}><ChevronLeft /></Icon>
    <span>Страница {page + 1}</span>
    <Icon label="Следующая страница" disabled={!hasNext} onClick={() => change(page + 1)}><ChevronRight /></Icon>
  </div>;
}

export function TrackArtists({ track }: { track: Track }) {
  const { openArtist, openAlbum, player } = useApp();
  const id = yandexId(track);
  const refs = isSaved(track) ? undefined : track.artistRefs;
  const [expanded, setExpanded] = useState(false);
  const request = useRequest<ArtistRef[]>('yandex_track_artists', { trackId: id }, !!id && !refs && expanded);
  const artists = refs ?? request.data;
  const open = async (id: string, album = false) => {
    if (player.compact) await player.toggleCompact();
    if (album) openAlbum(id); else openArtist(id);
  };
  return <>
    {artists?.filter((a) => a.id).map((a) => <button key={a.id} onClick={() => void open(a.id!)}><UserRound />{a.name} · Исполнитель</button>)}
    {!refs && !expanded && <button onClick={() => setExpanded(true)}><UserRound />Открыть исполнителя</button>}
    {expanded && !artists && (request.error ? <><p role="alert">{request.error}</p><button onClick={request.retry}>Повторить</button></> : <p>Загрузка исполнителей…</p>)}
    {artists && !artists.some((a) => a.id) && <p>У исполнителя нет страницы в каталоге.</p>}
    {!isSaved(track) && track.albumId && <button onClick={() => void open(track.albumId!, true)}>Открыть альбом{track.albumTitle ? ' · ' + track.albumTitle : ''}</button>}
  </>;
}

export function ArtistSearch({ query, page, change }: { query: string; page: number; change: (n: number) => void }) {
  const { openArtist, profile } = useApp();
  const request = useRequest<Slice<ArtistInfo>>('yandex_artist_search', { query, page }, !!profile && !!query);
  if (!profile || !query) return <Empty title="Найдите исполнителя"><p>Введите имя исполнителя и нажмите «Найти».</p></Empty>;
  if (!request.data) return <Loading {...request} />;
  return <>
    {request.data.items.length ? <div className="art-grid">{request.data.items.map((a) => (
      <button className="tile tile-main" key={a.id} onClick={() => openArtist(a.id)}>
        <TrackCover url={a.coverUrl} /><Meta title={a.name} artist="Исполнитель" />
      </button>
    ))}</div> : <Empty title="Исполнители не найдены" />}
    <Pages page={page} hasNext={request.data.hasNext} change={change} />
  </>;
}

function ArtistContent({ id }: { id: string }) {
  const { openAlbum } = useApp();
  const [tab, setTab] = useState<'tracks' | 'albums'>('tracks');
  const [trackPage, setTrackPage] = useState(0);
  const [albumPage, setAlbumPage] = useState(0);
  const info = useRequest<ArtistInfo>('yandex_artist_info', { artistId: id });
  const tracks = useRequest<Slice<RemoteTrack>>('yandex_artist_tracks', { artistId: id, page: trackPage }, tab === 'tracks');
  const albums = useRequest<Slice<AlbumInfo>>('yandex_artist_albums', { artistId: id, page: albumPage }, tab === 'albums');
  if (!info.data) return <Loading {...info} />;
  return <>
    <div className="album-head"><TrackCover url={info.data.coverUrl} /><div><h1>{info.data.name}</h1><p>Исполнитель · Яндекс Музыка</p></div></div>
    <div className="tabs">
      <button className={tab === 'tracks' ? 'selected' : ''} onClick={() => setTab('tracks')}>Популярные треки</button>
      <button className={tab === 'albums' ? 'selected' : ''} onClick={() => setTab('albums')}>Альбомы</button>
    </div>
    {tab === 'tracks' ? tracks.data ? <>
      {tracks.data.items.length ? <TrackList key={trackPage} items={tracks.data.items} remoteList /> : <Empty title="Треки не найдены" />}
      <Pages page={trackPage} hasNext={tracks.data.hasNext} change={setTrackPage} />
    </> : <Loading {...tracks} /> : albums.data ? <>
      {albums.data.items.length ? <div className="art-grid">{albums.data.items.map((a) => (
        <button className="tile tile-main" key={a.id} onClick={() => openAlbum(a.id)}><TrackCover url={a.coverUrl} /><Meta title={a.title} artist={a.artists} /></button>
      ))}</div> : <Empty title="Альбомы не найдены" />}
      <Pages page={albumPage} hasNext={albums.data.hasNext} change={setAlbumPage} />
    </> : <Loading {...albums} />}
  </>;
}
export function ArtistPage() {
  const { artistId, catalogBack, go, profile } = useApp();
  return <><button className="back" onClick={() => go(catalogBack)}><ArrowLeft />Назад</button>
    {artistId && profile ? <ArtistContent key={artistId} id={artistId} /> : <Empty title="Исполнитель недоступен" />}
  </>;
}
export function AlbumPage() {
  const { albumId, albumBack, go, profile } = useApp();
  const request = useRequest<AlbumData>('yandex_album_tracks', { albumId }, !!albumId && !!profile);
  const a = request.data;
  return <><button className="back" onClick={() => go(albumBack)}><ArrowLeft />Назад</button>
    {!profile || !albumId ? <Empty title="Альбом недоступен" /> : a ? <>
      <div className="album-head"><TrackCover url={a.coverUrl} /><div><h1>{a.title}</h1><p>{[a.artists, a.year].filter(Boolean).join(' · ')}</p></div></div>
      {a.tracks.length ? <TrackList items={a.tracks} remoteList /> : <Empty title="В альбоме нет треков" />}
    </> : <Loading {...request} />}
  </>;
}
