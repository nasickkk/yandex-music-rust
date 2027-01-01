import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChevronRight, Image, Replace, SlidersVertical, Trash2, UserRound } from 'lucide-react';
import { pickFiles, useApp } from './app';
import { message } from './model';
import { Icon, Meta } from './ui';

export function Settings() {
  const { go, profile, replace, player } = useApp();
  return (
    <>
      <div className="page-title">
        <h1>Настройки</h1>
      </div>
      <div className="settings-list panel">
        <button onClick={() => go('account')}>
          <UserRound />
          <Meta
            title="Аккаунт"
            artist={profile?.displayName || profile?.login || 'Подключить Яндекс Музыку'}
          />
          <ChevronRight />
        </button>
        <button onClick={() => go('sound')}>
          <SlidersVertical />
          <Meta title="Эквалайзер" artist="Пять полос и пресеты" />
          <ChevronRight />
        </button>
        <button onClick={() => go('appearance')}>
          <Image />
          <Meta title="Оформление" artist="Фон, матовое стекло и цвет акцента" />
          <ChevronRight />
        </button>
        <button onClick={() => replace('')}>
          <Replace />
          <Meta title="Альтернативные версии" artist="Замены треков в Моей волне" />
          <ChevronRight />
        </button>
      </div>
      {player.mediaError && <p>{player.mediaError}</p>}
    </>
  );
}
type Replacement = { originalTrackId: string; sourceKind: 'youtube' | 'local'; sourceId: string };
const reasons: Record<string, string> = {
  video_unavailable: 'Видео недоступно.',
  embedding_not_allowed: 'Встраивание запрещено.',
  made_for_kids_not_supported: 'Детские видео пока не поддерживаются.',
  made_for_kids_unknown: 'Статус видео не подтверждён.',
};
export function Versions() {
  const { replaceId, setError, run, pending, notify } = useApp();
  const [id, setId] = useState(replaceId);
  const [kind, setKind] = useState<Replacement['sourceKind']>('youtube');
  const [source, setSource] = useState('');
  const [entries, setEntries] = useState<Replacement[]>([]);
  const [result, setResult] = useState('');
  const valid = kind === 'local' ? !!source : /^[A-Za-z0-9_-]{11}$/.test(source.trim());
  async function reload() {
    setEntries(await invoke<Replacement[]>('list_replacements'));
  }
  useEffect(() => {
    void reload().catch((e) => setError(message(e)));
  }, []);
  return (
    <>
      <div className="page-title">
        <h1>Альтернативные версии</h1>
      </div>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await invoke('save_replacement', {
              entry: { originalTrackId: id.trim(), sourceKind: kind, sourceId: source.trim() },
            });
            await reload();
            setId('');
            setSource('');
            setResult('');
            notify('Привязка сохранена');
          });
        }}
      >
        <p>
          В «Моей волне» вместо оригинала будет играть файл или доступное видео. Для YouTube требуется
          настроенный видеоплеер.
        </p>
        <label>
          ID трека Яндекса
          <input required value={id} onChange={(e) => setId(e.target.value)} placeholder="ID трека" />
        </label>
        <label>
          Источник
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Replacement['sourceKind']);
              setSource('');
              setResult('');
            }}
          >
            <option value="youtube">YouTube</option>
            <option value="local">Локальный файл</option>
          </select>
        </label>
        {kind === 'youtube' ? (
          <>
            <label>
              ID видео
              <input
                value={source}
                maxLength={11}
                placeholder="11 символов"
                onChange={(e) => {
                  setSource(e.target.value);
                  setResult('');
                }}
              />
            </label>
            <button
              type="button"
              disabled={!valid || pending}
              onClick={() =>
                void run(async () => {
                  const r = await invoke<{ eligible: boolean; reason: string }>('youtube_check', {
                    videoId: source.trim(),
                  });
                  setResult(
                    r.eligible
                      ? 'Встраивание разрешено по метаданным.'
                      : reasons[r.reason] || 'Проверка не пройдена.'
                  );
                })
              }
            >
              Проверить видео
            </button>
            {result && <p role="status">{result}</p>}
          </>
        ) : (
          <div className="file">
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  const file = await pickFiles(false);
                  if (typeof file === 'string') setSource(file);
                })
              }
            >
              Выбрать файл
            </button>
            <p>{source || 'Не выбран'}</p>
          </div>
        )}
        <button type="submit" className="primary" disabled={!id.trim() || !valid || pending}>
          Сохранить привязку
        </button>
      </form>
      <h2 className="results">Сохранённые привязки · {entries.length}</h2>
      {entries.map((t) => (
        <div key={t.originalTrackId} className="binding">
          <Meta
            title={'Яндекс · ' + t.originalTrackId}
            artist={(t.sourceKind === 'youtube' ? 'YouTube · ' : '') + t.sourceId}
          />
          <Icon
            label="Удалить привязку"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await invoke('remove_replacement', { originalTrackId: t.originalTrackId });
                await reload();
              })
            }
          >
            <Trash2 size={18} />
          </Icon>
        </div>
      ))}
    </>
  );
}
