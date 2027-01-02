import { useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { CheckCircle2, Circle, ListMusic, X } from 'lucide-react';
import { useApp } from './app';
import { ArtForTrack, Meta, TrackList } from './ui';
import { trackCount, type RemoteTrack } from './model';

export function VibeGenerator({
  tracks,
  children,
  close,
}: {
  tracks?: RemoteTrack[];
  children: ReactNode;
  close: () => void;
}) {
  const { pending, run, openPlaylist, changed } = useApp();
  const [picked, setPicked] = useState<RemoteTrack[]>([]);
  const [count, setCount] = useState(20);
  const [exclude, setExclude] = useState(true);
  const [result, setResult] = useState<RemoteTrack[]>();
  const [title, setTitle] = useState('Мой вайб');
  function remove(id: string) {
    setPicked((old) => old.filter((t) => t.id !== id));
  }
  function generate() {
    void run(async () => {
      const rows = await invoke<RemoteTrack[]>('yandex_vibe', {
        ids: picked.map((t) => t.id),
        count,
        excludeLiked: exclude,
      });
      setResult(rows);
      document.querySelector('main')?.scrollTo(0, 0);
    });
  }
  function save() {
    if (!result) return;
    void run(async () => {
      const id = await invoke<number>('library_save_mix', {
        title: title.trim(),
        tracks: result.map((t) => ({
          sourceKind: 'yandex',
          sourceId: t.id,
          title: t.title,
          artists: t.artists,
        })),
      });
      changed();
      openPlaylist({ id, title: title.trim(), count: result.length });
    });
  }
  return (
    <>
      <section className="panel vibe">
        <div className="vibe-line">
          <h2>
            {result
              ? 'Подборка · ' + trackCount(result.length)
              : 'Плейлист по вайбу · ' + picked.length + ' из 5'}
          </h2>
          <button disabled={pending} onClick={result ? () => setResult(undefined) : close}>
            {result ? 'Изменить выбор' : 'К избранному'}
          </button>
        </div>
        {result ? (
          <>
            {result.length < count && (
              <p>После фильтрации в рекомендациях осталось меньше треков, чем вы выбрали.</p>
            )}
            <form
              className="vibe-line"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <input
                aria-label="Название подборки"
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <button type="submit" className="primary" disabled={!title.trim() || pending}>
                <ListMusic />
                Сохранить в библиотеку
              </button>
            </form>
          </>
        ) : (
          <>
            <p>Выберите пять любимых треков. NOCTURN соберёт похожие из каталога Яндекс Музыки.</p>
            {!!picked.length && (
              <div className="vibe-picked">
                {picked.map((t) => (
                  <button
                    key={t.id}
                    title={t.artists}
                    disabled={pending}
                    onClick={() => remove(t.id)}
                    aria-label={'Убрать · ' + t.title}
                  >
                    <span>{t.title}</span>
                    <X />
                  </button>
                ))}
              </div>
            )}
            <div className="vibe-line">
              <select
                aria-label="Количество треков"
                value={count}
                disabled={pending}
                onChange={(e) => setCount(Number(e.target.value))}
              >
                {[10, 20, 30, 40, 50].map((n) => (
                  <option key={n} value={n}>
                    {trackCount(n)}
                  </option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={exclude}
                  disabled={pending}
                  onChange={(e) => setExclude(e.target.checked)}
                />
                Исключить избранное
              </label>
              <button className="primary" onClick={generate} disabled={pending || picked.length !== 5}>
                {pending ? 'Подбираем…' : 'Собрать плейлист'}
              </button>
            </div>
          </>
        )}
      </section>
      {result ? (
        <TrackList items={result} remoteList />
      ) : (
        <>
          {tracks?.map((t) => {
            const chosen = picked.some((row) => row.id === t.id);
            return (
              <div key={t.id} className={'track-row' + (chosen ? ' chosen' : '')}>
                <button
                  className="track-main"
                  aria-pressed={chosen}
                  aria-label={'Выбрать · ' + t.title}
                  disabled={pending || (!chosen && picked.length === 5)}
                  onClick={() => (chosen ? remove(t.id) : setPicked((old) => [...old, t]))}
                >
                  <span className="number">{chosen ? <CheckCircle2 /> : <Circle />}</span>
                  <span className="row-art">
                    <ArtForTrack track={t} />
                  </span>
                  <Meta title={t.title} artist={t.artists} />
                </button>
              </div>
            );
          })}
          {children}
        </>
      )}
    </>
  );
}
