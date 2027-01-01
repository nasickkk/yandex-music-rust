import { useEffect, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';

type Settings = { enabled: boolean; gains: number[] };
const bands = ['60 Гц', '250 Гц', '1 кГц', '4 кГц', '12 кГц'];
const presets: { title: string; gains: number[] }[] = [
  { title: 'Ровный', gains: [0, 0, 0, 0, 0] },
  { title: 'Бас', gains: [6, 3, 0, -1, -1] },
  { title: 'Вокал', gains: [-3, -1, 4, 3, 0] },
  { title: 'Рок', gains: [4, 2, -1, 3, 4] },
  { title: 'Электроника', gains: [5, 1, -2, 2, 4] },
];
export function AudioSettings() {
  const [settings, setSettings] = useState<Settings>({ enabled: false, gains: [0, 0, 0, 0, 0] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    invoke<Settings>('sound_read')
      .then((s) => {
        if (active) setSettings(s);
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function save() {
    if (busy || loading) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setSettings(await invoke<Settings>('sound_save', { settings }));
      setNotice('Настройки сохранены и применены.');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function change(next: Settings) {
    setSettings(next);
    setNotice('');
  }
  return (
    <>
      <div className="page-title">
        <h1>Эквалайзер</h1>
        <label className="eq-toggle">
          {settings.enabled ? 'Включён' : 'Выключен'}
          <input
            aria-label="Включить эквалайзер"
            type="checkbox"
            role="switch"
            checked={settings.enabled}
            disabled={loading || busy}
            onChange={(e) => change({ ...settings, enabled: e.target.checked })}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="actions presets">
        {presets.map((p) => (
          <button
            key={p.title}
            aria-pressed={settings.enabled && p.gains.every((n, i) => settings.gains[i] === n)}
            disabled={loading || busy}
            onClick={() => change({ enabled: true, gains: [...p.gains] })}
          >
            {p.title}
          </button>
        ))}
      </div>
      <section className="eq-bands panel">
        <svg viewBox="0 0 1000 240" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="tint" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--highlight)" stopOpacity=".23" />
              <stop offset="1" stopColor="var(--highlight)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            fill="url(#tint)"
            stroke="var(--highlight)"
            strokeWidth="2"
            d={
              'M0 ' +
              (120 - settings.gains[0] * 9) +
              settings.gains.map((v, i) => ' L' + (100 + 200 * i) + ' ' + (120 - v * 9)).join('') +
              ' H1000 V260 H0Z'
            }
          />
        </svg>
        {bands.map((band, i) => (
          <label className="eq-band" key={band}>
            <span>
              {settings.gains[i] > 0 ? '+' : ''}
              {settings.gains[i]} дБ
            </span>
            <input
              style={{ '--progress': (100 * (settings.gains[i] + 12)) / 24 + '%' } as CSSProperties}
              aria-label={band}
              type="range"
              min={-12}
              max={12}
              step={1}
              value={settings.gains[i]}
              disabled={loading || busy}
              onChange={(e) =>
                change({
                  ...settings,
                  gains: settings.gains.map((g, j) => (j === i ? Number(e.target.value) : g)),
                })
              }
            />
            <strong>{band}</strong>
          </label>
        ))}
      </section>
      <p>
        Настройки применяются к текущему треку после сохранения. Усиление полос может уменьшить общую
        громкость. Эквалайзер не обрабатывает YouTube.
      </p>
      <div className="settings-actions actions">
        <button disabled={loading || busy} onClick={() => change({ enabled: false, gains: [0, 0, 0, 0, 0] })}>
          Сбросить
        </button>
        <button className="primary" disabled={loading || busy} onClick={() => void save()}>
          Применить и сохранить
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
