import { VibeGenerator } from './VibeGenerator';
import { ArtistSearch } from './ArtistCatalog';
import { useEffect, useRef, useState, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ChevronLeft, ChevronRight, LogOut, UserRound } from 'lucide-react';
import { useApp } from './app';
import { message, trackCount, type Profile, type RemotePlaylist, type RemoteTrack } from './model';
import { Art, TrackCover } from './TrackCover';
import { Empty, Filter, Icon, matches, Meta, TrackList } from './ui';

type Result = { tracks: RemoteTrack[]; page: number; lastPage: number };
type Liked = { tracks: RemoteTrack[]; page: number; total: number };

function SignIn() {
  const { go, profile } = useApp();
  return profile === undefined ? (
    <p>Проверяем подключение…</p>
  ) : (
    <Empty title="Подключите Яндекс Музыку">
      <button className="primary" onClick={() => go('account')}>
        <UserRound />
        Войти
      </button>
    </Empty>
  );
}
function Pager({ page, total, change }: { page: number; total: number; change: (n: number) => void }) {
  return (
    <div className="pager">
      <Icon label="Предыдущая страница" disabled={!page} onClick={() => change(page - 1)}>
        <ChevronLeft />
      </Icon>
      <span>Страница {page + 1}</span>
      <Icon label="Следующая страница" disabled={page + 1 >= total} onClick={() => change(page + 1)}>
        <ChevronRight />
      </Icon>
    </div>
  );
}
export function Account() {
  const { profile, profileError, player, accountChange, pending, run, setModal } = useApp();
  const secret = useRef<HTMLInputElement>(null);
  return (
    <>
      <div className="page-title">
        <h1>Аккаунт</h1>
      </div>
      <section className="panel account-panel">
        <div className="section-title">
          <h2>Яндекс Музыка</h2>
        </div>
        {profile ? (
          <div className="profile">
            <span className="avatar" />
            <Meta
              title={profile.displayName || profile.login || 'Профиль'}
              artist={
                (profile.hasPlus ? 'Яндекс Плюс активен' : 'Плюс не подтверждён') +
                ' · ' +
                (profile.serviceAvailable ? 'Сервис доступен' : 'Сервис недоступен')
              }
            />
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const token = secret.current?.value.trim();
              if (!token || pending || !secret.current) return;
              secret.current.value = '';
              void run(async () => accountChange(await invoke<Profile>('yandex_login', { token })));
            }}
          >
            <p>Подключите свою учётную запись для поиска, персональной волны и плейлистов Яндекса.</p>
            {profileError && <p role="alert">{profileError}</p>}
            <label>
              OAuth-токен
              <input
                type="password"
                autoComplete="off"
                placeholder="Вставьте токен своего аккаунта"
                required
                ref={secret}
                spellCheck={false}
                disabled={pending || profile === undefined}
              />
            </label>
            <p>Токен хранится в диспетчере учётных данных Windows. Пароль от Яндекса не нужен.</p>
            <button className="primary" disabled={pending || player.busy || profile === undefined}>
              Подключить аккаунт
            </button>
          </form>
        )}
        {(profile || profileError) && (
          <button disabled={pending || player.busy} onClick={() => setModal({ type: 'logout' })}>
            <LogOut />
            {profile ? 'Отключить аккаунт' : 'Удалить сохранённую авторизацию'}
          </button>
        )}
      </section>
      {player.mediaError && <p>{player.mediaError}</p>}
    </>
  );
}

export function SearchPage() {
  const { tracks, profile, go, setError } = useApp();
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState(!!profile);
  const [scope, setScope] = useState<'tracks' | 'artists'>('tracks');
  const [request, setRequest] = useState({ query: '', page: 0 });
  const [result, setResult] = useState<Result>();
  const [loading, setLoading] = useState(false);
  const local = useMemo(() => (remote ? [] : tracks.filter((t) => matches(t, q))), [remote, tracks, q]);
  useEffect(() => {
    if (!request.query || !profile || !remote || scope !== 'tracks') { setLoading(false); return; }
    let live = true;
    setLoading(true);
    setResult(undefined);
    invoke<Result>('yandex_search', request)
      .then((data) => {
        if (live) setResult(data);
      })
      .catch((e) => {
        if (live) setError(message(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [request, remote, profile, scope]);
  return (
    <>
      <div className="page-title">
        <h1>Поиск</h1>
      </div>
      <form
        className="searchbox"
        onSubmit={(e) => {
          e.preventDefault();
          if (remote && q.trim()) {
            setError('');
            setRequest({ query: q.trim(), page: 0 });
          }
        }}
      >
        <Filter
          value={q}
          change={(v) => {
            setQ(v);
            if (!v.trim()) {
              setResult(undefined);
              setRequest({ query: '', page: 0 });
              setLoading(false);
            }
          }}
        />
        {remote && (
          <button className="primary" disabled={!q.trim() || !profile || loading}>
            Найти
          </button>
        )}
      </form>
      <div className="tabs">
        <button className={remote ? 'selected' : ''} onClick={() => setRemote(true)}>
          Яндекс Музыка
        </button>
        <button className={!remote ? 'selected' : ''} onClick={() => setRemote(false)}>
          Библиотека
        </button>
      </div>
      {remote && profile && <div className="tabs">
        <button className={scope === 'tracks' ? 'selected' : ''} onClick={() => { setScope('tracks'); setRequest((r) => ({ ...r, page: 0 })); }}>Треки</button>
        <button className={scope === 'artists' ? 'selected' : ''} onClick={() => { setScope('artists'); setRequest((r) => ({ ...r, page: 0 })); }}>Исполнители</button>
      </div>}
      {remote && scope === 'artists' && profile ? <ArtistSearch query={request.query} page={request.page} change={(page) => setRequest((r) => ({ ...r, page }))} /> : remote ? (
        !profile ? (
          <SignIn />
        ) : loading ? (
          <p>Ищем треки…</p>
        ) : result ? (
          <>
            <h2 className="results">Результаты по запросу «{request.query}»</h2>
            {result.tracks.length ? <TrackList items={result.tracks} remoteList /> : <Empty title="Ничего не найдено" />}
            <Pager
              page={result.page}
              total={result.lastPage + 1}
              change={(page) => {
                setRequest({ ...request, page });
                document.querySelector('main')?.scrollTo(0, 0);
              }}
            />
          </>
        ) : (
          <Empty title="Что хотите послушать?">
            <p>Введите название трека или имя исполнителя.</p>
          </Empty>
        )
      ) : local.length ? (
        <TrackList items={local} list={local} />
      ) : (
        <Empty title={q ? 'Ничего не найдено' : 'В библиотеке пока нет треков'}>
          <button onClick={() => go('library')}>Открыть библиотеку</button>
        </Empty>
      )}
    </>
  );
}

function useCatalogRequest<T>(load: () => Promise<T>, dependencies: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setData(undefined);
    setError('');
    load()
      .then((result) => {
        if (live) setData(result);
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [...dependencies, attempt]);
  const status = error ? (
    <Empty title="Не удалось загрузить данные">
      <p role="alert">{error}</p>
      <button onClick={() => setAttempt((a) => a + 1)}>Повторить</button>
    </Empty>
  ) : (
    <p>Загрузка…</p>
  );
  return { data, status };
}
export function RemoteFavorites() {
  const { profile, likesRevision, likesSyncing, refreshLikes, pending } = useApp();
  const [mix, setMix] = useState(false);
  const [page, setPage] = useState(0);
  const { data, status } = useCatalogRequest(
    () => (profile ? invoke<Liked>('yandex_liked_page', { page }) : Promise.resolve(undefined)),
    [profile, page, likesRevision]
  );
  useEffect(() => {
    if (!data) return;
    if (page && page * 50 >= data.total) {
      setPage(page - 1);
      return;
    }
  }, [data]);
  if (!profile) return <SignIn />;
  const pager = data ? (
    <Pager
      page={data.page}
      total={Math.ceil(data.total / 50)}
      change={(n) => {
        setPage(n);
        document.querySelector('main')?.scrollTo(0, 0);
      }}
    />
  ) : (
    status
  );
  if (mix)
    return (
      <VibeGenerator tracks={data?.tracks} close={() => setMix(false)}>
        {pager}
      </VibeGenerator>
    );
  return <>
    <div className="actions">
      <button disabled={pending || likesSyncing} onClick={() => void refreshLikes()}>
        {likesSyncing ? 'Обновляем…' : 'Обновить избранное'}
      </button>
      {!!data && data.total >= 5 && <button onClick={() => setMix(true)}>Плейлист по вайбу</button>}
    </div>
    {!data ? status : data.total ? <>
      <TrackList items={data.tracks} remoteList />
      {pager}
    </> : <Empty title="В избранном пока нет треков" />}
  </>;
}
export function RemotePlaylists() {
  const { profile, go, setRemoteList } = useApp();
  const { data: lists, status } = useCatalogRequest(
    () => (profile ? invoke<RemotePlaylist[]>('yandex_own_playlists') : Promise.resolve(undefined)),
    [profile]
  );
  if (!profile) return <SignIn />;
  if (!lists) return status;
  return lists.length ? (
    <div className="art-grid">
      {lists.map((p, i) => (
        <button
          key={p.owner + ':' + p.kind}
          className="tile tile-main"
          onClick={() => {
            setRemoteList(p);
            go('remotePlaylist');
          }}
        >
          {p.coverUrl ? <TrackCover url={p.coverUrl} /> : <Art index={i + 5} />}
          <Meta title={p.title} artist={p.count === null ? 'Яндекс Музыка' : trackCount(p.count)} />
        </button>
      ))}
    </div>
  ) : (
    <Empty title="У вас пока нет плейлистов Яндекса" />
  );
}
export function RemotePlaylistPage() {
  const { remoteList, go } = useApp();
  const { data: tracks, status } = useCatalogRequest(
    () =>
      remoteList
        ? invoke<RemoteTrack[]>('yandex_playlist_tracks', { owner: remoteList.owner, kind: remoteList.kind })
        : Promise.resolve(undefined),
    [remoteList]
  );
  return (
    <>
      <button className="back" onClick={() => go('playlists')}>
        <ArrowLeft />
        Плейлисты
      </button>
      <div className="page-title">
        <h1>{remoteList?.title}</h1>
      </div>
      {!tracks ? (
        status
      ) : tracks.length ? (
        <TrackList items={tracks} remoteList />
      ) : (
        <Empty title="В плейлисте нет треков" />
      )}
    </>
  );
}
