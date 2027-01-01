import { useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

export type Style = { blur: number; dim: number; glass: number; accent: string };
export type AppearanceState = { style: Style; background: string | null };
export const defaults: Style = { blur: 12, dim: 48, glass: 70, accent: '#c0c5ff' };
const controls = [
  { key: 'blur', title: 'Размытие фона', min: 0, max: 40, suffix: ' px' },
  { key: 'dim', title: 'Затемнение', min: 0, max: 85, suffix: '%' },
  { key: 'glass', title: 'Непрозрачность панелей', min: 35, max: 95, suffix: '%' },
] as const;
export function Appearance({
  value,
  onChange,
}: {
  value: AppearanceState;
  onChange: (v: AppearanceState) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  function style(next: Style) {
    onChange({ ...value, style: next });
    setStatus('Предпросмотр. Нажмите «Сохранить оформление».');
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function importImage() {
    void run(async () => {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: 'Изображения', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
      });
      if (typeof path !== 'string') return;
      const background = await invoke<string>('appearance_import', { path });
      onChange({ ...value, background });
      setStatus('Фон сохранён на компьютере.');
    });
  }
  return (
    <>
      <div className="page-title">
        <h1>Оформление</h1>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="appearance-grid">
        <section className="panel">
          <h2>Фоновое изображение</h2>
          <div
            className="wallpaper-preview"
            style={value.background ? { backgroundImage: 'url("' + value.background + '")' } : undefined}
          />
          <div className="actions">
            <button disabled={busy} onClick={importImage}>
              Выбрать картинку
            </button>
            <button
              disabled={busy || !value.background}
              onClick={() =>
                void run(async () => {
                  await invoke('appearance_clear');
                  onChange({ ...value, background: null });
                  setStatus('Фон удалён.');
                })
              }
            >
              Убрать фон
            </button>
          </div>
          <p>JPG, PNG или WebP до 24 МиБ. Копия сохраняется на компьютере сразу после выбора.</p>
        </section>
        <section className="appearance-controls panel">
          <h2>Матовое стекло</h2>
          {controls.map((c) => (
            <label key={c.key}>
              <span>{c.title}</span>
              <strong>
                {value.style[c.key]}
                {c.suffix}
              </strong>
              <input
                style={
                  {
                    '--progress': (100 * (value.style[c.key] - c.min)) / (c.max - c.min) + '%',
                  } as CSSProperties
                }
                aria-label={c.title}
                type="range"
                min={c.min}
                max={c.max}
                value={value.style[c.key]}
                disabled={busy}
                onChange={(e) => style({ ...value.style, [c.key]: Number(e.target.value) })}
              />
            </label>
          ))}
          <label>
            Цвет акцента
            <input
              type="color"
              value={value.style.accent}
              disabled={busy}
              onChange={(e) => style({ ...value.style, accent: e.target.value })}
            />
          </label>
        </section>
      </div>
      <div className="settings-actions actions">
        <button disabled={busy} onClick={() => style({ ...defaults })}>
          Сбросить
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await invoke('appearance_save', { style: value.style });
              setStatus('Оформление сохранено.');
            })
          }
        >
          Сохранить оформление
        </button>
      </div>
      {status && <p role="status">{status}</p>}
    </>
  );
}
