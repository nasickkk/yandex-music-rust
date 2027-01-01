import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDownToLine,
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
              const id = await invoke<number>('library_create_playlist', { title });
              if (m.track)
                await mutate('library_playlist_add', { playlist: id, track: m.track.id }, 'Трек добавлен');
              else {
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
              void run(() =>
                mutate('library_playlist_add', { playlist: item.id, track: m.track.id }, 'Трек добавлен')
              )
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
      {id && (
        <p className="id">
          Яндекс Музыка · ID {id}
          {!isSaved(t) && t.albumTitle ? ' · ' + t.albumTitle : ''}
        </p>
      )}
      {isSaved(t) ? (
        <button onClick={() => setModal({ type: 'add', track: t })}>
          <ListPlus />В плейлист
        </button>
      ) : (
        <button onClick={() => saveTrack(t)}>
          <ArrowDownToLine />В мою библиотеку
        </button>
      )}
      {id && (
        <>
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
