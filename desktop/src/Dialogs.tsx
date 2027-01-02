import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDownToLine,
  ArrowDown,
  ArrowUp,
  AudioLines,
  CheckCircle2,
  FileMusic,
  FolderOpen,
  ListMusic,
  ListPlus,
  Maximize,
  Plus,
  RefreshCw,
  Replace,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from './app';
import { clock, isSaved, yandexId, type Modal } from './model';
import { ArtForTrack, Icon, Meta } from './ui';
import { PlaylistArt } from './TrackCover';
import { PlaylistPicker } from './PlaylistPicker';
import { TrackArtists } from './ArtistCatalog';

import type { RadioMode } from './usePlayback';
function StationOptions() {
  const { player, go } = useApp();
  const current = player.station.kind === 'personal' ? player.station : undefined;
  const [mood, setMood] = useState(current?.mood ?? 'any');
  const [diversity, setDiversity] = useState(current?.diversity ?? 'any');
  const start = (mode: RadioMode) => {
    go('wave');
    void player.loadRadio('listen', mode);
  };
  return (
    <>
      <div className="station-options">
        <label>
          Музыка
          <select value={diversity} onChange={(e) => setDiversity(e.target.value as typeof diversity)}>
            <option value="any">Для меня</option>
            <option value="favorite">Любимые треки</option>
            <option value="discover">Незнакомая</option>
            <option value="popular">Популярная</option>
          </select>
        </label>
        <label>
          Настроение
          <select value={mood} onChange={(e) => setMood(e.target.value as typeof mood)}>
            <option value="any">Любое</option>
            <option value="calm">Спокойное</option>
            <option value="active">Бодрое</option>
            <option value="fun">Весёлое</option>
            <option value="sad">Грустное</option>
          </select>
        </label>
      </div>
      <button
        disabled={player.busy || !!player.external}
        onClick={() => start({ kind: 'personal', mood, diversity })}
      >
        <AudioLines />
        Запустить волну
      </button>
    </>
  );
}
function Options({ data: m }: { data: Modal }) {
  const {
    player: p,
    profile,
    accountChange,
    go,
    playlists,
    changed,
    mutate,
    run,
    importMusic,
    setModal,
    saveTrack,
    liked,
    like,
    addToPlaylist,
    createPlaylistWithTrack,
    replace,
    notify,
    isCurrent,
    openPlaylist,
  } = useApp();
  if (m.type === 'logout')
    return (
      <>
        <h2>Отключить Яндекс Музыку?</h2>
        <p>Сохранённый токен будет удалён с этого компьютера. Локальная библиотека сохранится.</p>
        <button
          className="danger"
          onClick={() =>
            void run(async () => {
              await invoke('yandex_logout');
              accountChange(null);
            })
          }
        >
          <Trash2 />
          Отключить
        </button>
      </>
    );
  if (m.type === 'import')
    return (
      <>
        <h2>Добавить музыку</h2>
        <button onClick={() => importMusic()}>
          <FileMusic />
          Выбрать файлы
        </button>
        <button onClick={() => importMusic(true)}>
          <FolderOpen />
          Сканировать папку
        </button>
        <button onClick={() => go('search')}>
          <AudioLines />
          Найти треки Яндекса
        </button>
      </>
    );
  if (m.type === 'wave')
    return (
      <>
        <h2>Моя волна</h2>
        {!profile ? (
          <button onClick={() => go('account')}>Подключить аккаунт Яндекса</button>
        ) : (
          <>
            <StationOptions />
            <button
              disabled={p.busy || !!p.waveRun}
              onClick={() => {
                setModal(undefined);
                void p.loadRadio('start');
              }}
            >
              <RefreshCw />
              {p.radio ? 'Новая сессия' : 'Получить рекомендации'}
            </button>
            {p.radio && (
              <button
                disabled={p.busy}
                onClick={() => {
                  setModal(undefined);
                  void p.loadRadio('more');
                }}
              >
                <ListPlus />
                Добавить рекомендации
              </button>
            )}
          </>
        )}
        <button onClick={() => go('queue')}>
          <ListMusic />
          Очередь
        </button>
        <button onClick={() => go('visualizer')}>
          <Maximize />
          Визуализатор
        </button>
        <button onClick={() => replace('')}>
          <Replace />
          Альтернативные версии
        </button>
        {p.waveRun && (
          <button
            disabled={p.busy}
            onClick={() => {
              p.transport('stop');
              setModal(undefined);
            }}
          >
            <Square />
            Остановить волну
          </button>
        )}
        <p>Яндекс получает события прослушивания оригиналов. Локальные и внешние версии не учитываются.</p>
      </>
    );
  if (m.type === 'create' || m.type === 'rename')
    return (
      <>
        <h2>{m.type === 'create' ? 'Новый плейлист' : 'Переименовать плейлист'}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const title = String(new FormData(e.currentTarget).get('title')).trim();
            if (!title) return;
            void run(async () => {
              if (m.type === 'rename') {
                await mutate('library_rename_playlist', { id: m.playlist.id, title });
                return;
              }
              if (m.track) {
                await createPlaylistWithTrack(title, m.track);
              } else {
                const id = await invoke<number>('library_create_playlist', { title });
                changed();
                openPlaylist({ id, title, count: 0 });
              }
            });
          }}
        >
          <label>
            Название
            <input
              name="title"
              autoFocus
              defaultValue={m.type === 'rename' ? m.playlist.title : ''}
              required
              maxLength={100}
              pattern=".*\S.*"
              placeholder="Название плейлиста"
            />
          </label>
          <button className="primary">{m.type === 'rename' ? 'Сохранить' : 'Создать'}</button>
        </form>
      </>
    );
  if (m.type === 'delete')
    return (
      <>
        <h2>Удалить «{m.playlist.title}»?</h2>
        <p>Треки останутся в библиотеке.</p>
        <button
          className="danger"
          onClick={() =>
            void run(async () => {
              await mutate('library_delete_playlist', { id: m.playlist.id });
              go('playlists');
            })
          }
        >
          <Trash2 />
          Удалить плейлист
        </button>
      </>
    );
  if (m.type === 'remove')
    return (
      <>
        <h2>Убрать «{m.track.title}»?</h2>
        <p>
          {m.playlist
            ? 'Трек останется в библиотеке.'
            : 'Запись исчезнет из плейлистов и очереди. Исходный файл сохранится.'}
        </p>
        <button
          className="danger"
          onClick={() =>
            void run(() =>
              m.playlist
                ? mutate('library_playlist_remove', { playlist: m.playlist, track: m.track.id })
                : mutate('library_remove', { id: m.track.id })
            )
          }
        >
          <Trash2 />
          Убрать
        </button>
      </>
    );
  if (m.type === 'playlist-picker')
    return <PlaylistPicker key={m.playlist.id} playlist={m.playlist} members={m.members} />;
  if (m.type === 'add')
    return (
      <>
        <h2>В плейлист</h2>
        <button onClick={() => setModal({ type: 'create', track: m.track })}>
          <Plus />
          Новый плейлист
        </button>
        {playlists.map((item) => (
          <button
            key={item.id}
            onClick={() =>
              void run(async () => {
                await addToPlaylist(item.id, m.track);
                setModal(undefined);
              })
            }
          >
            <PlaylistArt id={item.id} />
            {item.title}
          </button>
        ))}
      </>
    );
  if (m.type !== 'track') return null;
  const t = m.track,
    id = yandexId(t);
  return (
    <>
      <div className="dialog-track">
        <ArtForTrack track={t} />
        <Meta title={t.title} artist={t.artists} />
      </div>
      {id && profile && <TrackArtists track={t} />}
      {id && (
        <p className="id">
          Яндекс Музыка · ID {id}
          {!isSaved(t) && t.albumTitle ? ' · ' + t.albumTitle : ''}
        </p>
      )}
      <button onClick={() => setModal({ type: 'add', track: t })}>
        <ListPlus />В плейлист
      </button>
      {!isSaved(t) && (
        <button onClick={() => saveTrack(t)}>
          <ArrowDownToLine />В мою библиотеку
        </button>
      )}
      {isSaved(t) && id && (
        <button onClick={() => like(t, true)}>
          <CheckCircle2 />{liked(t, true) ? 'Убрать из избранного библиотеки' : 'В избранное библиотеки'}
        </button>
      )}
      {isSaved(t) && m.playlist !== undefined && (
        <>
          <button onClick={() => void run(() => mutate('library_playlist_move', {
            playlist: m.playlist, track: t.id, direction: -1,
          }))}>
            <ArrowUp />Выше в плейлисте
          </button>
          <button onClick={() => void run(() => mutate('library_playlist_move', {
            playlist: m.playlist, track: t.id, direction: 1,
          }))}>
            <ArrowDown />Ниже в плейлисте
          </button>
        </>
      )}
      {id && (
        <>
          {profile && (
            <>
              <button
                disabled={p.busy || !!p.external}
                onClick={() => {
                  go('wave');
                  void p.loadRadio('listen', { kind: 'track', trackId: id });
                }}
              >
                <AudioLines />
                Волна по треку
              </button>
              <button
                disabled={p.busy || !!p.external}
                title="По первому исполнителю со страницей в каталоге"
                onClick={() => {
                  go('wave');
                  void p.loadRadio('listen', { kind: 'artist', trackId: id });
                }}
              >
                <AudioLines />
                Волна по исполнителю
              </button>
            </>
          )}
          <button onClick={() => replace(id)}>
            <Replace />
            Привязать версию
          </button>
          <button
            onClick={() =>
              void run(async () => {
                const r = await invoke<{ access: string; previewMs: number | null; streamReady: boolean }>(
                  'yandex_playback_check',
                  { trackId: id }
                );
                notify(
                  r.access === 'preview'
                    ? 'Только превью ' + (r.previewMs ? clock(r.previewMs / 1000) : '')
                    : r.access !== 'full'
                      ? 'Трек недоступен'
                      : r.streamReady
                        ? 'Полный трек доступен'
                        : 'Подходящий поток не найден'
                );
                setModal(undefined);
              })
            }
          >
            <CheckCircle2 />
            Проверить доступ
          </button>
        </>
      )}
      {isCurrent(t) && (
        <button
          disabled={p.busy}
          onClick={() => {
            p.transport('stop');
            setModal(undefined);
          }}
        >
          <Square />
          Остановить
        </button>
      )}
      {isSaved(t) && (
        <button
          className="danger"
          onClick={() => setModal({ type: 'remove', track: t, playlist: m.playlist })}
        >
          <Trash2 />
          {m.playlist ? 'Убрать из плейлиста' : 'Убрать из библиотеки'}
        </button>
      )}
    </>
  );
}

export function Dialogs() {
  const { modal, setModal, pending, error, setError } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  function close() {
    if (!pending) {
      setModal(undefined);
      setError('');
    }
  }
  useEffect(() => {
    if (!modal) return;
    const d = dialog.current!;
    d.showModal();
    d.querySelector('input')?.focus();
    return () => d.close();
  }, [modal]);
  if (!modal) return null;
  return (
    <dialog
      aria-label="Действия"
      className={modal.type === 'playlist-picker' ? 'playlist-picker-dialog' : undefined}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="dialog-body">
        <Icon label="Закрыть" className="close" disabled={pending} onClick={close}>
          <X size={19} />
        </Icon>
        <fieldset disabled={pending}>
          <Options data={modal} />
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  );
}
