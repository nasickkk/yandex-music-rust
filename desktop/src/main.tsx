import { createRoot } from 'react-dom/client';
import { useEffect, useRef, type CSSProperties } from 'react';
import {
  ArrowLeft,
  AudioLines,
  ChevronDown,
  Heart,
  LibraryBig,
  Plus,
  Search,
  Settings as Gear,
  X,
} from 'lucide-react';
import './style.css';
import './screens.css';
import './player.css';
import './egg.css';
import { AppContext, useApp, useAppState } from './app';
import { Account, RemotePlaylistPage, SearchPage } from './YandexCatalog';
import { ArtistPage, AlbumPage } from './ArtistCatalog';
import { Library, Favorites, PlaylistPage, Playlists, Queue } from './Library';
import { AudioSettings } from './AudioSettings';
import { Appearance } from './Appearance';
import { PlaylistArt } from './TrackCover';
import { Brand } from './Brand';
import { YoutubeFrame } from './YoutubeFrame';
import { Player } from './Player';
import { Dialogs } from './Dialogs';
import { Settings, Versions } from './Settings';
import { Wave, Focus } from './Wave';
import { Icon } from './ui';

function Sidebar() {
  const { page, player, go, openPlaylist, setModal, playlists, profile, playlist } = useApp();
  const user = profile?.displayName || profile?.login || 'Аккаунт';
  return (
    <aside>
      <Brand volume={player.audio.volume} external={!!player.external} />
      <nav aria-label="Навигация">
        {(
          [
            ['wave', 'Моя волна', AudioLines],
            ['search', 'Поиск', Search],
            ['library', 'Библиотека', LibraryBig],
            ['favorites', 'Избранное', Heart],
          ] as const
        ).map(([v, title, I]) => (
          <button
            key={v}
            className="entry"
            aria-current={page === v ? 'page' : undefined}
            onClick={() => go(v)}
            title={title}
          >
            <I size={20} />
            <span>{title}</span>
          </button>
        ))}
      </nav>
      <div className="shelf-heading">
        <button aria-current={page === 'playlists' ? 'page' : undefined} onClick={() => go('playlists')}>
          Плейлисты
        </button>
        <Icon label="Создать плейлист" onClick={() => setModal({ type: 'create' })}>
          <Plus size={17} />
        </Icon>
      </div>
      <div className="shelf">
        {playlists.map((p) => (
          <button
            key={p.id}
            title={p.title}
            aria-current={page === 'playlist' && playlist?.id === p.id ? 'page' : undefined}
            onClick={() => openPlaylist(p)}
          >
            <PlaylistArt id={p.id} />
            <span>{p.title}</span>
          </button>
        ))}
        {!playlists.length && (
          <button className="new-list" onClick={() => setModal({ type: 'create' })}>
            Новый плейлист
          </button>
        )}
      </div>
      <button
        className="entry"
        aria-current={['settings', 'versions', 'appearance', 'sound'].includes(page) ? 'page' : undefined}
        onClick={() => go('settings')}
      >
        <Gear size={20} />
        Настройки
      </button>
      <button className="account" title={user} onClick={() => go('account')}>
        <span className="avatar" />
        <span>{user}</span>
        <ChevronDown size={17} />
      </button>
    </aside>
  );
}
function Screen() {
  const { page, go, appearance, setAppearance, player, playlist, setError } = useApp();
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [page, playlist?.id, player.external]);
  const content = {
    wave: <Wave />,
    library: <Library />,
    search: <SearchPage />,
    favorites: <Favorites />,
    playlists: <Playlists />,
    playlist: <PlaylistPage key={playlist?.id} />,
    remotePlaylist: <RemotePlaylistPage />,
    artist: <ArtistPage />,
    album: <AlbumPage />,
    queue: <Queue />,
    visualizer: <Focus />,
    settings: <Settings />,
    sound: <AudioSettings />,
    appearance: <Appearance value={appearance} onChange={setAppearance} />,
    versions: <Versions />,
    account: <Account />,
  }[page];
  return (
    <main ref={main}>
      {player.external ? (
        <YoutubeFrame
          key={player.external.generation + ':' + player.external.attempt}
          view={player.external}
          onTerminal={player.externalTerminal}
          onFailure={setError}
        />
      ) : (
        <div className={'screen ' + page + '-page'} key={page}>
          {['sound', 'appearance', 'versions', 'account'].includes(page) && (
            <button className="back" onClick={() => go('settings')}>
              <ArrowLeft />
              Настройки
            </button>
          )}
          {content}
        </div>
      )}
    </main>
  );
}
function App() {
  const app = useAppState();
  const {
    appearance: { style, background },
    player,
    page,
    modal,
    notice,
    error,
    setError,
    pending,
  } = app;
  const mini = player.compact && !player.external;
  const focus = page === 'visualizer' && !player.external;
  const rgb = style.accent.match(/[0-9a-f]{2}/gi)?.map((n) => parseInt(n, 16)) ?? [192, 197, 255];
  const dark = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 < 145;
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (modal || player.external) return;
      if (e.key === 'Escape') {
        if (mini) void player.toggleCompact();
        else if (focus) app.go(app.returnPage);
      }
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,select,button,[contenteditable=true]')
      )
        return;
      if (e.code === 'Space' && player.canPlay && !e.repeat) {
        e.preventDefault();
        player.transport('toggle');
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  return (
    <AppContext.Provider value={app}>
      <div
        className={[
          'shell',
          mini ? 'compact' : '',
          (focus || player.external) && !mini ? 'immersive' : '',
          background ? 'custom' : '',
          page === 'wave' && !player.external && !mini ? 'home' : '',
        ].join(' ')}
        style={
          {
            '--accent': style.accent,
            '--highlight': dark ? 'color-mix(in srgb, var(--accent) 45%, white)' : style.accent,
            '--on-accent': dark ? 'white' : '#101326',
            '--blur': style.blur + 'px',
            '--dim': style.dim / 100,
            '--glass': style.glass / 100,
          } as CSSProperties
        }
      >
        <div
          className="wallpaper"
          aria-hidden="true"
          style={background ? { backgroundImage: 'url("' + background + '")' } : undefined}
        />
        {!mini && !focus && !player.external && <Sidebar />}
        {!mini && <Screen />}
        <Player />
        {!modal && (error || notice || pending || player.busy) && (
          <div
            className={'toast ' + (error ? 'error' : notice ? '' : 'loading')}
            role={error ? 'alert' : 'status'}
          >
            {error || notice || 'Загрузка…'}
            {error && (
              <Icon label="Закрыть" onClick={() => setError('')}>
                <X size={16} />
              </Icon>
            )}
          </div>
        )}
        {!player.external && <Dialogs />}
      </div>
    </AppContext.Provider>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
