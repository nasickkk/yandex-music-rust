import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  Pencil,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  Trash2,
} from 'lucide-react';
import { useApp } from './app';
import { message, trackCount, type LibraryTrack, type Playlist } from './model';
import { PlaylistArt } from './TrackCover';
import { Carousel, Empty, Filter, Icon, matches, Meta, TrackList } from './ui';
import { RemoteFavorites, RemotePlaylists } from './YandexCatalog';

function PlaylistTile({ p }: { p: Playlist }) {
  const { openPlaylist } = useApp();
  return (
    <button className="tile tile-main" onClick={() => openPlaylist(p)}>
      <PlaylistArt id={p.id} />
      <Meta title={p.title} artist={trackCount(p.count)} />
    </button>
  );
}
export function Playlists() {
  const { playlists, setModal } = useApp();
  const [online, setOnline] = useState(false);
  return (
    <>
      <div className="page-title">
        <h1>Плейлисты</h1>
        <button className="primary" onClick={() => setModal({ type: 'create' })}>
          <Plus />
          Создать
        </button>
      </div>
      <div className="tabs">
        <button className={!online ? 'selected' : ''} onClick={() => setOnline(false)}>
          Мои плейлисты
        </button>
        <button className={online ? 'selected' : ''} onClick={() => setOnline(true)}>
          Яндекс Музыка
        </button>
      </div>
      {online ? (
        <RemotePlaylists />
      ) : playlists.length ? (
        <div className="art-grid">
          {playlists.map((p) => (
            <PlaylistTile key={p.id} p={p} />
          ))}
        </div>
      ) : (
        <Empty title="Здесь появятся ваши плейлисты">
          <button onClick={() => setModal({ type: 'create' })}>Создать плейлист</button>
        </Empty>
      )}
    </>
  );
}
function Collection({ tracks, playlist }: { tracks: LibraryTrack[]; playlist?: number }) {
  const { player, setModal } = useApp();
  const [kind, setKind] = useState<'all' | 'local' | 'yandex'>('all');
  const [sort, setSort] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const rows = tracks.filter((t) => (kind === 'all' || kind === t.sourceKind) && matches(t, query));
    return sort ? rows.sort((a, b) => a.title.localeCompare(b.title, 'ru')) : rows;
  }, [tracks, kind, sort, query]);
  return (
    <>
      <div className="tabs">
        {(['all', 'local', 'yandex'] as const).map((value, i) => (
          <button key={value} className={kind === value ? 'selected' : ''} onClick={() => setKind(value)}>
            {['Все треки', 'На устройстве', 'Яндекс Музыка'][i]}
          </button>
        ))}
        <div className="actions">
          <Icon
            label="Слушать список"
            disabled={!shown.length || player.busy}
            onClick={() => void player.playQueue(shown[0], shown)}
          >
            <Play size={18} />
          </Icon>
          <Icon
            label="Искать в списке"
            aria-pressed={search}
            onClick={() => {
              setSearch(!search);
              setQuery('');
            }}
          >
            <Search size={19} />
          </Icon>
          <Icon label="По названию" aria-pressed={sort} onClick={() => setSort(!sort)}>
            <ArrowUpDown size={18} />
          </Icon>
        </div>
      </div>
      {search && <Filter value={query} change={setQuery} />}
      {shown.length ? (
        <TrackList items={shown} list={shown} playlist={playlist} />
      ) : query ? (
        <Empty title="Ничего не найдено" />
      ) : (
        <Empty title={playlist ? 'Плейлист пока пуст' : 'Здесь пока нет треков'}>
          {playlist ? (
            <p>Нажмите «Добавить треки», чтобы выбрать музыку из библиотеки или Яндекс Музыки.</p>
          ) : (
            <button onClick={() => setModal({ type: 'import' })}>Добавить музыку</button>
          )}
        </Empty>
      )}
    </>
  );
}
export function Library() {
  const { tracks, playlists, setModal, go } = useApp();
  return (
    <>
      <div className="page-title">
        <h1>Библиотека</h1>
        <button className="primary" onClick={() => setModal({ type: 'import' })}>
          <Plus />
          Добавить
        </button>
      </div>
      {playlists.length > 0 ? (
        <Carousel
          title="Мои плейлисты"
          extra={
            <>
              <Icon label="Все плейлисты" onClick={() => go('playlists')}>
                <ChevronRight />
              </Icon>
              <Icon label="Создать плейлист" onClick={() => setModal({ type: 'create' })}>
                <Plus />
              </Icon>
            </>
          }
        >
          {playlists.map((p) => (
            <PlaylistTile key={p.id} p={p} />
          ))}
        </Carousel>
      ) : (
        <div className="section-title">
          <button className="text-button" onClick={() => go('playlists')}>
            Плейлисты <ChevronRight />
          </button>
          <button onClick={() => setModal({ type: 'create' })}>
            <Plus />
            Новый плейлист
          </button>
        </div>
      )}
      <Collection tracks={tracks} />
    </>
  );
}
export function PlaylistPage() {
  const { playlist, go, setModal, version, setError } = useApp();
  const [items, setItems] = useState<LibraryTrack[]>();
  useEffect(() => {
    let live = true;
    if (playlist)
      invoke<LibraryTrack[]>('library_list', { playlist: playlist.id })
        .then((t) => {
          if (live) setItems(t);
        })
        .catch((e) => {
          if (live) setError(message(e));
        });
    return () => {
      live = false;
    };
  }, [playlist?.id, version]);
  if (!playlist) return <Empty title="Плейлист не найден" />;
  return (
    <>
      <button className="back" onClick={() => go('playlists')}>
        <ArrowLeft />
        Плейлисты
      </button>
      <div className="album-head">
        <PlaylistArt id={playlist.id} />
        <div>
          <h1>{playlist.title}</h1>
          <p>{trackCount(playlist.count)} · На устройстве</p>
          <div className="actions">
            <button className="primary" disabled={!items} onClick={() => items && setModal({ type: 'playlist-picker', playlist, members: items })}>
              <Plus />Добавить треки
            </button>
            <button onClick={() => setModal({ type: 'rename', playlist })}>
              <Pencil />
              Переименовать
            </button>
            <Icon label="Удалить плейлист" onClick={() => setModal({ type: 'delete', playlist })}>
              <Trash2 size={18} />
            </Icon>
          </div>
        </div>
      </div>
      {items ? <Collection tracks={items} playlist={playlist.id} /> : <p>Загрузка…</p>}
    </>
  );
}
export function Favorites() {
  const { tracks, go, profile } = useApp();
  const [tab, setOnline] = useState<boolean>();
  const online = tab ?? !!profile;
  const favs = useMemo(() => tracks.filter((t) => t.favorite), [tracks]);
  return (
    <>
      <div className="page-title">
        <h1>Избранное</h1>
      </div>
      <div className="tabs">
        <button className={online ? 'selected' : ''} onClick={() => setOnline(true)}>
          Яндекс Музыка
        </button>
        <button className={!online ? 'selected' : ''} onClick={() => setOnline(false)}>
          Из библиотеки
        </button>
      </div>
      {online ? (
        <RemoteFavorites />
      ) : favs.length ? (
        <TrackList items={favs} list={favs} localLikes />
      ) : (
        <Empty title="Сохраните любимые треки">
          <p>Отметьте трек сердцем в библиотеке.</p>
          <button onClick={() => go('library')}>К библиотеке</button>
        </Empty>
      )}
    </>
  );
}
export function RepeatIcon({ disabled = false, remote = false }: { disabled?: boolean; remote?: boolean }) {
  const { player: p } = useApp();
  const mode = remote ? p.remoteQueue?.repeatMode ?? 'off' : p.queue.repeatMode;
  return (
    <Icon
      label={'Повтор: ' + { off: 'выкл.', all: 'все', one: 'один' }[mode]}
      aria-pressed={!disabled && mode !== 'off'}
      disabled={disabled || p.busy || !!p.external}
      onClick={() => remote ? p.editRemoteQueue(false) : void p.editQueue(false)}
    >
      {mode === 'one' ? <Repeat1 size={19} /> : <Repeat size={19} />}
    </Icon>
  );
}
export function ShuffleIcon({ disabled = false, remote = false }: { disabled?: boolean; remote?: boolean }) {
  const { player: p } = useApp();
  return (
    <Icon
      label="Перемешать очередь"
      disabled={disabled || p.busy || !!p.external || (remote ? !p.remoteQueue || p.remoteQueue.tracks.length - p.remoteQueue.tracks.findIndex((t) => t.id === p.remoteQueue!.selectedId) < 3 : p.queue.tracks.length - p.queue.tracks.findIndex((t) => t.id === p.queue.selectedId) < 3)}
      onClick={() => remote ? p.editRemoteQueue(true) : void p.editQueue(true)}
    >
      <Shuffle size={18} />
    </Icon>
  );
}
export function Queue() {
  const { player: p, go } = useApp();
  const [tab, setTab] = useState<'library' | 'wave' | 'remote' | 'history'>(p.waveRun ? 'wave' : p.remoteQueue ? 'remote' : 'library');
  const wave = tab === 'wave';
  const tracks = p.queue.tracks;
  return (
    <>
      <div className="page-title">
        <h1>Очередь</h1>
        {tab === 'library' && tracks.length > 0 && (
          <div className="actions">
            <ShuffleIcon />
            <RepeatIcon />
            <button
              className="primary"
              disabled={p.busy}
              onClick={() => p.selected && void p.playQueue(p.selected)}
            >
              <Play className="solid" />
              Продолжить очередь
            </button>
          </div>
        )}
      </div>
      {tab === 'remote' && p.remoteQueue && <div className="actions"><ShuffleIcon remote /><RepeatIcon remote /></div>}
      <div className="tabs">
        <button className={tab === 'library' ? 'selected' : ''} onClick={() => setTab('library')}>
          Из библиотеки · {tracks.length}
        </button>
        <button className={wave ? 'selected' : ''} onClick={() => setTab('wave')}>
          Моя волна
        </button>
        <button className={tab === 'remote' ? 'selected' : ''} onClick={() => setTab('remote')}>Яндекс Музыка</button>
        <button className={tab === 'history' ? 'selected' : ''} onClick={() => setTab('history')}>История волны</button>
      </div>
      {tab === 'remote' ? (p.remoteQueue?.tracks.length ? <TrackList items={p.remoteQueue.tracks} remoteList /> : <Empty title="Сетевая очередь пуста" />) :
      tab === 'history' ? (p.waveHistory.length ? <><p>Повторное воспроизведение из истории приостанавливает волну и не считается новой рекомендацией.</p><TrackList items={[...p.waveHistory].reverse()} remoteList /></> : <Empty title="История волны пуста" />) :
      wave ? (
        p.radio ? (
          <>
            <TrackList items={p.radio.tracks} />
            <button className="show-more" disabled={p.busy} onClick={() => void p.loadRadio('more')}>
              Ещё рекомендации
            </button>
          </>
        ) : (
          <Empty title="Волна ещё не запущена">
            <button onClick={() => go('wave')}>К моей волне</button>
          </Empty>
        )
      ) : tracks.length ? (
        <TrackList items={tracks} queue />
      ) : (
        <Empty title="Очередь пуста">
          <p>Запустите трек или плейлист из библиотеки.</p>
          <button onClick={() => go('library')}>Открыть библиотеку</button>
        </Empty>
      )}
    </>
  );
}
