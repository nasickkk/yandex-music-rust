import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { defaults, type AppearanceState } from './Appearance';
import {
  isSaved,
  message,
  trackKey,
  yandexId,
  type LibraryTrack,
  type Modal,
  type Page,
  type Playlist,
  type Profile,
  type RemotePlaylist,
  type RemoteTrack,
  type Track,
} from './model';
import { usePlayback } from './usePlayback';
import { resetCovers } from './TrackCover';

export const pickFiles = (multiple: boolean) =>
  open({
    multiple,
    directory: false,
    filters: [{ name: 'Аудиофайлы', extensions: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus'] }],
  });

export function useAppState() {
  const [page, setPage] = useState<Page>('wave');
  const [artistId, setArtistId] = useState<string>();
  const [albumId, setAlbumId] = useState<string>();
  const [catalogBack, setCatalogBack] = useState<Page>('search');
  const [albumBack, setAlbumBack] = useState<Page>('search');
  const [returnPage, setReturnPage] = useState<Page>('wave');
  const [playlist, setPlaylist] = useState<Playlist>();
  const [remoteList, setRemoteList] = useState<RemotePlaylist>();
  const [replaceId, setReplaceId] = useState('');
  const [modal, setModal] = useState<Modal>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const timer = useRef<number>(undefined);
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const [tracks, setTracks] = useState<LibraryTrack[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [version, setVersion] = useState(0);
  const [profile, setProfile] = useState<Profile | null>();
  const [profileError, setProfileError] = useState('');
  const [appearance, setAppearance] = useState<AppearanceState>({ style: defaults, background: null });
  const [remoteLikes, setRemoteLikes] = useState<Record<string, boolean>>({});
  const [likesRevision, setLikesRevision] = useState(0);
  const [likesReady, setLikesReady] = useState(false);
  const [likesSyncing, setLikesSyncing] = useState(false);
  const likesEpoch = useRef(0);
  const likesInFlight = useRef(false);
  const lastLikesRefresh = useRef(0);
  function notify(value: string) {
    clearTimeout(timer.current);
    setNotice(value);
    timer.current = window.setTimeout(() => setNotice(''), 4200);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  const player = usePlayback(tracks, version, setError, notify);
  useEffect(() => {
    let live = true;
    invoke<AppearanceState>('appearance_read')
      .then((a) => {
        if (!live) return;
        const s = a.style;
        if (!a.background && s.accent === '#f4cb55' && s.blur === 12 && s.dim === 48 && s.glass === 70)
          a.style = defaults;
        setAppearance(a);
      })
      .catch((e) => setError(message(e)));
    invoke<Profile | null>('yandex_profile')
      .then((p) => {
        if (live) setProfile(p);
      })
      .catch((e) => {
        if (live) {
          setProfile(null);
          setProfileError(message(e));
        }
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    Promise.all([
      invoke<LibraryTrack[]>('library_list', { playlist: null }),
      invoke<Playlist[]>('library_playlists'),
    ])
      .then(([rows, lists]) => {
        if (live) {
          setTracks(rows);
          setPlaylists(lists);
          setPlaylist((old) => lists.find((p) => p.id === old?.id));
        }
      })
      .catch((e) => setError(message(e)));
    return () => {
      live = false;
    };
  }, [version]);
  // Replace the entire snapshot so removals made in another client are visible.
  // Never apply a response from an earlier account or during a cloud mutation.
  async function refreshLikes() {
    if (!profile || likesInFlight.current || locked.current) return;
    const epoch = ++likesEpoch.current;
    likesInFlight.current = true;
    setLikesSyncing(true);
    lastLikesRefresh.current = Date.now();
    try {
      const ids = await invoke<string[]>('yandex_liked_ids');
      if (epoch !== likesEpoch.current) return;
      setRemoteLikes(Object.fromEntries(ids.map((id) => [id.split(':')[0], true])));
      setLikesReady(true);
      setLikesRevision((v) => v + 1);
    } catch (e) {
      if (epoch === likesEpoch.current) {
        setLikesReady(false);
        notify('Не удалось обновить избранное Яндекса: ' + message(e));
      }
    } finally {
      if (epoch === likesEpoch.current) {
        likesInFlight.current = false;
        setLikesSyncing(false);
      }
    }
  }
  useEffect(() => {
    if (!profile) return;
    void refreshLikes();
    const focus = () => {
      if (Date.now() - lastLikesRefresh.current >= 30000) void refreshLikes();
    };
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      likesEpoch.current++;
      likesInFlight.current = false;
    };
  }, [profile]);
  function go(next: Page) {
    if (next === 'visualizer' && page !== 'visualizer') setReturnPage(page);
    setModal(undefined);
    setError('');
    setPage(next);
  }
  function openArtist(id: string) {
    if (page !== 'artist' && page !== 'album') setCatalogBack(page);
    setArtistId(id);
    go('artist');
  }
  function openAlbum(id: string) {
    if (page !== 'album') setAlbumBack(page);
    setAlbumId(id);
    go('album');
  }
  function openPlaylist(p: Playlist) {
    setPlaylist(p);
    go('playlist');
  }
  function replace(id: string) {
    if (player.compact) void player.toggleCompact();
    setReplaceId(id);
    go('versions');
  }
  function changed() {
    setVersion((v) => v + 1);
  }
  async function run(task: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(message(e));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  async function mutate(command: string, args: Record<string, unknown>, success?: string) {
    await invoke(command, args);
    changed();
    if (success) notify(success);
    setModal(undefined);
  }
  function importMusic(folder = false) {
    setModal(undefined);
    void run(async () => {
      if (folder) {
        const path = await open({ directory: true, multiple: false });
        if (typeof path !== 'string') return;
        const report = await invoke<{ imported: number; skipped: number; truncated: boolean }>(
          'library_scan_folder',
          { path }
        );
        changed();
        notify(
          'Обработано файлов: ' +
            report.imported +
            ' · Пропущено: ' +
            report.skipped +
            (report.truncated ? ' · Достигнут лимит сканирования' : '')
        );
      } else {
        const paths = await pickFiles(true);
        const files = typeof paths === 'string' ? [paths] : (paths ?? []);
        if (!files.length) return;
        const ids = await invoke<number[]>('library_add', {
          tracks: files.map((sourceId) => ({ sourceKind: 'local', sourceId, title: '', artists: '' })),
        });
        changed();
        notify('Файлы добавлены в библиотеку');
        go('library');
        if (!player.mediaTitle && !player.external && !player.busy) {
          const rows = await invoke<LibraryTrack[]>('library_list', { playlist: null });
          const first = rows.find((t) => t.id === ids[0]);
          if (first) await player.audioAction({ type: 'play', path: first.sourceId });
        }
        return;
      }
      go('library');
    });
  }
  function accountChange(next: Profile | null) {
    setProfile(next);
    setProfileError('');
    player.resetAccount();
    resetCovers();
    setRemoteList(undefined);
    likesEpoch.current++;
    likesInFlight.current = false;
    lastLikesRefresh.current = 0;
    setRemoteLikes({});
    setLikesReady(false);
    setLikesSyncing(false);
    setLikesRevision((v) => v + 1);
    notify(next ? 'Яндекс Музыка подключена' : 'Аккаунт отключён');
    go('wave');
  }
  function localFavorite(track: LibraryTrack) {
    return tracks.find((t) => t.id === track.id)?.favorite ?? track.favorite;
  }
  function liked(track: Track, localOnly = false) {
    const id = yandexId(track);
    if (!localOnly && id) return !!remoteLikes[id.split(':')[0]];
    return isSaved(track) && localFavorite(track);
  }
  function like(track: Track, localOnly = false) {
    const id = yandexId(track);
    if (!localOnly && id) {
      if (!profile || !likesReady || likesInFlight.current) return;
      void run(async () => {
        const key = id.split(':')[0];
        const next = !liked(track);
        await invoke('yandex_set_like', { trackId: id, liked: next });
        setRemoteLikes((old) => ({ ...old, [key]: next }));
        setLikesRevision((v) => v + 1);
        notify(next ? 'Добавлено в избранное Яндекса' : 'Удалено из избранного Яндекса');
      });
    } else if (isSaved(track)) {
      void run(() => mutate('library_favorite', { id: track.id, favorite: !localFavorite(track) }));
    }
  }
  function saveTrack(track: RemoteTrack) {
    void run(() =>
      mutate(
        'library_add',
        {
          tracks: [{ sourceKind: 'yandex', sourceId: track.id, title: track.title, artists: track.artists }],
        },
        'Трек сохранён в библиотеке'
      )
    );
  }
  async function addToPlaylist(playlist: number, track: Track) {
    if (isSaved(track)) {
      await invoke('library_playlist_add', { playlist, track: track.id });
    } else {
      await invoke('library_playlist_add_remote', {
        playlist,
        track: { sourceKind: 'yandex', sourceId: track.id, title: track.title, artists: track.artists },
      });
    }
    changed();
    notify('Трек добавлен в плейлист');
  }
  async function createPlaylistWithTrack(title: string, track: Track) {
    const id = isSaved(track)
      ? await invoke<number>('library_playlist_create_with_track', { title, track: track.id })
      : await invoke<number>('library_save_mix', {
          title,
          tracks: [{ sourceKind: 'yandex', sourceId: track.id, title: track.title, artists: track.artists }],
        });
    changed();
    notify('Трек добавлен в плейлист');
    openPlaylist({ id, title, count: 1 });
  }
  function isCurrent(t: Track) {
    return !!player.currentTrack && trackKey(player.currentTrack) === trackKey(t);
  }
  return {
    page,
    go,
    artistId,
    albumId,
    catalogBack,
    albumBack,
    openArtist,
    openAlbum,
    returnPage,
    playlist,
    openPlaylist,
    remoteList,
    setRemoteList,
    replace,
    replaceId,
    modal,
    setModal,
    error,
    setError,
    notice,
    notify,
    pending,
    run,
    mutate,
    changed,
    tracks,
    playlists,
    version,
    profile,
    profileError,
    appearance,
    setAppearance,
    player,
    importMusic,
    accountChange,
    liked,
    like,
    saveTrack,
    addToPlaylist,
    createPlaylistWithTrack,
    likesReady,
    likesSyncing,
    refreshLikes,
    likesRevision,
    isCurrent,
  };
}
export const AppContext = createContext<ReturnType<typeof useAppState> | null>(null);
export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error('NOCTURN context missing');
  return value;
}
