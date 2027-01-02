import { test, expect } from '@playwright/test';
import { launch, button, shot } from './fixture';

test('wave, controls, library, navigation and window sizes', async ({ page }) => {
  const errors = await launch(page);
  const click = (label: string) => button(page, label).click();
  const size = (width: number, height: number) => page.setViewportSize({ width, height });
  await click('Слушать');
  await expect(page.getByText('Дальше в волне')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as any).calls.filter((c: string) => c === 'bass_level').length))
    .toBeGreaterThan(18);
  await shot(page, 'wave');
  await click('Открыть визуализатор');
  await expect(page.locator('.orb')).toBeVisible();
  await page.waitForTimeout(850);
  await shot(page, 'focus');
  await click('Свернуть визуализатор');
  await click('Библиотека');
  await shot(page, 'library');
  await click('После полуночи');
  await shot(page, 'playlist');
  await click('Избранное');
  await shot(page, 'favorites');
  await click('Поиск');
  await page.getByRole('textbox').fill('Мира');
  await click('Найти');
  await expect(page.locator('.track-row')).toHaveCount(1);
  await shot(page, 'search');
  await click('Очередь воспроизведения');
  await shot(page, 'queue');
  await click('Из библиотеки · 9');
  await click('Повтор: выкл.');
  await expect(button(page, 'Повтор: все')).toBeVisible();
  await click('Перемешать очередь');
  await click('Настройки');
  await shot(page, 'settings');
  await page.getByText('Оформление', { exact: true }).click();
  await shot(page, 'appearance');
  await click('Эквалайзер');
  await shot(page, 'equalizer');
  await click('Бас');
  await expect(page.getByLabel('60 Гц')).toHaveValue('6');
  await click('Применить и сохранить');
  await expect(page.getByText('Настройки сохранены и применены.')).toBeVisible();
  await click('Моя волна');
  await click('Мини-плеер');
  await size(500, 260);
  await shot(page, 'mini');
  await size(420, 220);
  await shot(page, 'mini-small');
  await click('Убрать из избранного Яндекса · После дождя');
  await expect(button(page, 'Добавить в избранное Яндекса · После дождя')).toBeVisible();
  await click('Добавить в избранное Яндекса · После дождя');
  await click('Действия с текущим треком');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await click('Пауза');
  await click('Воспроизвести');
  await click('Развернуть');
  await size(760, 520);
  await shot(page, 'wave-small');
  await click('Библиотека');
  await shot(page, 'library-small');
  await click('Настройки');
  await expect(page.locator('.settings-list')).toBeVisible();
  await size(1440, 900);
  await click('Моя волна');
  await shot(page, 'wave-wide');
  await click('Следующий трек волны');
  await expect(page.locator('footer')).toContainText('Тихая вода');
  expect(errors).toEqual([]);
});

test('signal, pause, transport, volume and seek', async ({ page }) => {
  const errors = await launch(page);
  const click = (label: string) => button(page, label).click();
  const signal = () =>
    page.locator('canvas.sea').evaluate((node: HTMLCanvasElement) => {
      const data = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data;
      return data.some((value, i) => i % 4 === 3 && value !== 0);
    });
  const calls = () =>
    page.evaluate(() => (window as any).calls.filter((c: string) => c === 'bass_level').length);
  await click('Слушать');
  await expect.poll(signal).toBe(true);
  await expect(page.locator('.kicker .bars i').first()).toHaveAttribute('style', /scaleY/);
  await page.evaluate(() => {
    (window as any).bass = 0;
  });
  await expect.poll(signal).toBe(false);
  await page.evaluate(() => {
    (window as any).bass = 0.15;
  });
  await expect.poll(signal).toBe(true);
  await click('Пауза');
  await expect(page.locator('.kicker .bars i').first()).not.toHaveAttribute('style', /scaleY/);
  await expect.poll(signal).toBe(false);
  const stopped = await calls();
  await page.waitForTimeout(350);
  expect(await calls()).toBe(stopped);
  await click('Продолжить');
  await expect.poll(signal).toBe(true);
  const seek = page.getByLabel('Позиция воспроизведения');
  const bounds = await seek.boundingBox();
  await seek.click({ position: { x: bounds!.width * 0.75, y: 9 } });
  await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(170);
  await page.getByLabel('Громкость').press('ArrowRight');
  await expect(page.getByLabel('Громкость')).toHaveValue('0.63');
  await click('Выключить звук');
  await expect(page.getByLabel('Громкость')).toHaveValue('0');
  await click('Включить звук');
  await expect(page.getByLabel('Громкость')).toHaveValue('0.63');
  await click('Остановить');
  await expect(seek).toBeDisabled();
  expect(errors).toEqual([]);
});

test('local playlists, likes, queue and track versions', async ({ page }) => {
  const errors = await launch(page);
  const click = (label: string) => button(page, label).click();
  const dialog = page.getByRole('dialog');
  const submit = async (name: string, label: string) => {
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('main h1')).toHaveText(name);
  };
  await click('Создать плейлист');
  await submit('Вечерний город', 'Создать');
  await click('Переименовать');
  await submit('Мои треки', 'Сохранить');
  await click('Библиотека');
  await click('Добавить в избранное библиотеки · Тихая вода');
  await click('Избранное');
  await click('Из библиотеки');
  await expect(page.locator('.track-row')).toHaveCount(4);
  await click('Действия · Тихая вода');
  await click('В плейлист');
  await dialog.getByRole('button', { name: 'Мои треки' }).click();
  await click('Мои треки');
  await expect(page.locator('.track-row')).toHaveCount(1);
  await click('Слушать список');
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await click('Удалить плейлист');
  await dialog.getByRole('button', { name: 'Удалить плейлист' }).click();
  await expect(page.locator('main h1')).toHaveText('Плейлисты');
  await expect(button(page, 'Мои треки')).toHaveCount(0);
  await shot(page, 'playlists');
  await click('Яндекс Музыка');
  await page.locator('.tile').filter({ hasText: 'Вечер' }).click();
  await expect(page.locator('.track-row')).toHaveCount(9);
  await click('Библиотека');
  await click('Слушать · После дождя');
  await click('Следующий трек');
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await click('Предыдущий трек');
  await expect(page.locator('footer')).toContainText('После дождя');
  await click('Действия · На исходе');
  await shot(page, 'track');
  await click('Привязать версию');
  await expect(page.getByLabel('ID трека Яндекса')).toHaveValue('1');
  await page.getByLabel('Источник').selectOption('local');
  await click('Выбрать файл');
  await click('Сохранить привязку');
  await expect(page.locator('.binding')).toContainText('/music/1.flac');
  await expect(page.locator('.toast')).toHaveCount(0);
  await shot(page, 'versions');
  await click('Удалить привязку');
  await expect(page.locator('.binding')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('welcome, account, import and custom wallpaper', async ({ page }) => {
  const errors = await launch(page, true);
  const click = (label: string) => button(page, label).click();
  await shot(page, 'welcome');
  await click('Войти в Яндекс');
  await shot(page, 'account');
  await page.getByLabel('OAuth-токен').fill('fixture');
  await click('Подключить аккаунт');
  await expect(button(page, 'Слушать')).toBeVisible();
  await click('Добавить музыку');
  await click('Выбрать файлы');
  await expect(page.locator('.track-row')).toHaveCount(1);
  await click('Настройки');
  await page.getByText('Оформление', { exact: true }).click();
  await click('Выбрать картинку');
  await expect(page.locator('.custom .wallpaper')).toBeAttached();
  await page.getByLabel('Размытие фона').press('Home');
  await click('Сохранить оформление');
  await expect(page.getByText('Оформление сохранено.')).toBeVisible();
  await click('Моя волна');
  await expect(page.locator('.custom-orb canvas')).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await shot(page, 'custom');
  await click('Ника');
  await click('Отключить аккаунт');
  await page.getByRole('dialog').getByRole('button', { name: 'Отключить' }).click();
  await expect(button(page, 'Войти в Яндекс')).toBeVisible();
  expect(errors).toEqual([]);
});

test('remote likes, request retry and reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await launch(page);
  const click = (label: string) => button(page, label).click();
  await click('Слушать');
  await expect(button(page, 'Убрать из избранного Яндекса · После дождя')).toBeVisible();
  await page.evaluate(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const original = ipc.invoke;
    let fail = true;
    ipc.invoke = async (cmd: string, args: unknown) => {
      if (cmd === 'yandex_liked_page' && fail) {
        fail = false;
        throw new Error('Сеть недоступна');
      }
      return original(cmd, args);
    };
  });
  await click('Избранное');
  await expect(page.getByRole('alert')).toHaveText('Сеть недоступна');
  await click('Повторить');
  await expect(page.locator('.track-row')).toHaveCount(3);
  await click('Убрать из избранного Яндекса · Тихая вода');
  await expect(page.locator('.track-row')).toHaveCount(2);
  await click('Моя волна');
  await click('Открыть визуализатор');
  await page.keyboard.press('Escape');
  await expect(page.locator('.wave')).toBeVisible();
  expect(errors).toEqual([]);
});

test('five logo clicks trigger the effect and respect the cooldown', async ({ page }) => {
  // The gesture has a four-second deadline, independent of host CPU load.
  await page.clock.install({ time: new Date(2025, 0, 1) });
  await page.clock.pauseAt(new Date(2025, 0, 1, 0, 0, 5));
  const errors = await launch(page);
  await button(page, 'Выключить звук').click();
  await expect(page.getByLabel('Громкость')).toHaveValue('0');
  const brand = button(page, 'NOCTURN');
  await brand.click({ clickCount: 4, delay: 35 });
  await expect(page.locator('.nocturn-egg')).toHaveCount(0);
  await page.clock.fastForward(250);
  await brand.click();
  await expect(page.locator('.nocturn-egg.hiss')).toBeVisible();
  await page.clock.fastForward(701);
  await expect(page.locator('.nocturn-egg.blast')).toBeVisible();
  await page.clock.fastForward(2400);
  await expect(page.locator('.nocturn-egg')).toHaveCount(0);
  await brand.click({ clickCount: 5 });
  await expect(page.locator('.nocturn-egg')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('dragging previews sound before release, writes once and leaves transport enabled', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Слушать').click();
  const range = page.getByLabel('Громкость');
  const r = (await range.boundingBox())!;
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + r.width * 0.62, y);
  await page.mouse.down();
  await page.mouse.move(r.x + 5, y, { steps: 10 });
  const updates = () =>
    page.evaluate(() => ((window as any).volumes as { value: number; persist: boolean }[]) || []);
  await expect.poll(async () => (await updates()).some((u) => u.value < 0.1 && !u.persist)).toBe(true);
  expect((await updates()).filter((u) => u.persist)).toHaveLength(0);
  await expect(button(page, 'Пауза')).toBeEnabled();
  await page.mouse.move(r.x + r.width * 0.76, y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await updates()).filter((u) => u.persist).length).toBe(1);
  const final = (await updates()).at(-1)!;
  expect(final.persist).toBe(true);
  expect(final.value).toBeGreaterThan(0.7);
  expect(Number(await range.inputValue())).toBe(final.value);
  expect(errors).toEqual([]);
});

test('covers use bounded IPC, resolve missing metadata and reuse active artwork', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Слушать').click();
  const cover = page.locator('footer .cover img');
  await expect(cover).toHaveAttribute('src', /^data:image/);
  await expect(page.locator('.tiles img').first()).toHaveAttribute('src', /^data:image/);
  const requests = () =>
    page.evaluate(() => (window as any).artRequests as { trackId: string; hint: string | null }[]);
  await expect
    .poll(async () => (await requests()).some((r) => r.trackId === '2' && r.hint === null))
    .toBe(true);
  await button(page, 'Следующий трек волны').click();
  await button(page, 'Открыть визуализатор').click();
  await expect(page.locator('.orb img')).toHaveAttribute('src', /^data:image/);
  expect((await requests()).filter((r) => r.trackId === '2')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('events advance exactly once and stale attempts cannot advance the new song', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Слушать').click();
  await expect(page.locator('footer')).toContainText('После дождя');
  await page.waitForFunction(() => !!(window as any).handlers['audio-progress']);
  const emit = (phase: string) =>
    page.evaluate((phase) => {
      const w = window as any;
      for (let i = 0; i < 2; ++i)
        w.handlers['audio-progress']({
          payload: { attempt: 1, phase, position: 172, volume: 0.5, duration: 172 },
        });
      return w.calls.filter((c: string) => c === 'audio_command').length;
    }, phase);
  const count = await emit('playing');
  await page.waitForTimeout(770);
  expect(await emit('ended')).toBe(count);
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await emit('ended');
  expect(
    await page.evaluate(() => (window as any).calls.filter((c: string) => c === 'yandex_wave_next').length)
  ).toBe(2);
  expect(errors).toEqual([]);
});

test('direct switches cancel a pending download before committing a new queue', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Библиотека').click();
  await page.evaluate(() => {
    const w = window as any,
      ipc = w.__TAURI_INTERNALS__,
      original = ipc.invoke;
    ipc.invoke = (cmd: string, p: any) => {
      if (cmd === 'yandex_play_track')
        return new Promise((_, reject) => {
          w.reject = reject;
        });
      if (cmd === 'cancel_pending_play') {
        w.reject('Запрос заменён');
        return Promise.resolve();
      }
      return original(cmd, p);
    };
  });
  await button(page, 'Слушать · На исходе').click();
  await page.waitForFunction(() => !!(window as any).reject);
  await button(page, 'Слушать · Тихая вода').click();
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as any).calls.filter((c: string) => c === 'queue_replace').length)
  ).toBe(1);
  expect(errors).toEqual([]);
});

test('station options create sessions and track actions pass the actual catalog id', async ({ page }) => {
  const errors = await launch(page);
  const click = (label: string) => button(page, label).click();
  const mode = () => page.evaluate(() => (window as any).station);
  await click('Управление волной');
  await page.getByRole('combobox', { name: 'Музыка' }).selectOption('favorite');
  await page.getByRole('combobox', { name: 'Настроение' }).selectOption('calm');
  await shot(page, 'radio');
  await click('Запустить волну');
  await expect.poll(mode).toEqual({ kind: 'personal', mood: 'calm', diversity: 'favorite' });
  await expect(page.locator('.kicker')).toHaveText('По любимым трекам');
  for (const [kind, label] of [
    ['track', 'Волна по треку'],
    ['artist', 'Волна по исполнителю'],
  ]) {
    await click('Библиотека');
    await click('Действия · На исходе');
    await click(label);
    await expect.poll(mode).toEqual({ kind, trackId: '1' });
    await expect(button(page, 'Следующий трек волны')).toBeEnabled();
  }
  expect(errors).toEqual([]);
});

test('vibe requires five likes across pages and saves the ranked catalog selection', async ({ page }) => {
  const errors = await launch(page);
  await page.evaluate(() => {
    const w = window as any,
      ipc = w.__TAURI_INTERNALS__,
      original = ipc.invoke;
    ipc.invoke = async (cmd: string, p: any) => {
      if (cmd === 'yandex_liked_page') {
        const tracks = await original('yandex_playlist_tracks');
        return { page: p.page, total: 51, tracks: p.page ? tracks.slice(4, 5) : tracks.slice(0, 4) };
      }
      if (cmd === 'yandex_vibe') {
        w.mix = p;
        return (await original('yandex_playlist_tracks')).slice(5);
      }
      if (cmd === 'library_save_mix') {
        w.savedMix = p;
        const id = await original('library_create_playlist', { title: p.title });
        for (const t of p.tracks)
          await original('library_playlist_add', { playlist: id, track: Number(t.sourceId) });
        return id;
      }
      return original(cmd, p);
    };
  });
  const click = (label: string) => button(page, label).click();
  await click('Избранное');
  await click('Плейлист по вайбу');
  for (const name of ['После дождя', 'Тихая вода', 'Blossom', 'Phase Shift'])
    await click('Выбрать · ' + name);
  await expect(button(page, 'Собрать плейлист')).toBeDisabled();
  await shot(page, 'vibe');
  await click('Следующая страница');
  await click('Выбрать · Полынь');
  await page.getByLabel('Количество треков').selectOption('10');
  await click('Собрать плейлист');
  await expect(page.locator('.track-row')).toHaveCount(4);
  expect(await page.evaluate(() => (window as any).mix)).toEqual({
    count: 10,
    excludeLiked: true,
    ids: ['6', '2', '3', '5', '7'],
  });
  await page.getByLabel('Название подборки').fill('Ночное море');
  expect((await page.getByLabel('Название подборки').boundingBox())!.height).toBeLessThan(60);
  await shot(page, 'selection');
  await click('Сохранить в библиотеку');
  await expect(page.locator('main h1')).toHaveText('Ночное море');
  expect(await page.evaluate(() => (window as any).savedMix.tracks.map((t: any) => t.sourceId))).toEqual([
    '1',
    '4',
    '8',
    '9',
  ]);
  expect(errors).toEqual([]);
});

test('covers recover in place from missing or corrupt IPC data and report only stage flags', async ({
  page,
}) => {
  const errors = await launch(page);
  await page.evaluate(() => {
    const w = window as any,
      ipc = w.__TAURI_INTERNALS__,
      original = ipc.invoke;
    w.first = {};
    ipc.invoke = async (cmd: string, p: any) => {
      if (cmd === 'yandex_cover' && !w.first[p.trackId]) {
        w.first[p.trackId] = p;
        if (p.trackId === '6') return null;
        if (p.trackId === '2') return 'data:image/jpeg;base64,AAAA';
      }
      return original(cmd, p);
    };
  });
  await button(page, 'Слушать').click();
  await expect(page.locator('footer .cover img')).toBeVisible();
  await expect(page.locator('.tiles img').first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as any).coverStages))
    .toEqual(expect.arrayContaining(['empty', 'decode_error', 'retry', 'player', 'tile']));
  expect(await page.evaluate(() => (window as any).first['2'].albumId)).toBe('101');
  expect(errors).toEqual([]);
});


test('playlist picker adds remote and saved tracks directly, deduplicates and reorders', async ({ page }) => {
  const errors = await launch(page);
  const dialog = page.getByRole('dialog');
  await button(page, 'Создать плейлист').click();
  await dialog.getByRole('textbox').fill('Новая подборка');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.locator('main h1')).toHaveText('Новая подборка');
  await button(page, 'Добавить треки').click();
  await dialog.getByRole('textbox').fill('Тихая вода');
  await dialog.getByRole('button', { name: 'Найти', exact: true }).click();
  await dialog.getByRole('button', { name: 'Добавить · Тихая вода', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Уже в плейлисте · Тихая вода' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Библиотека', exact: true }).click();
  await dialog.getByRole('button', { name: 'Добавить · После дождя', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Уже в плейлисте · После дождя' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(page.locator('main .track-row')).toHaveCount(2);
  await button(page, 'Действия · После дождя').click();
  await dialog.getByRole('button', { name: 'Выше в плейлисте', exact: true }).click();
  await expect(page.locator('main .track-row').first()).toContainText('После дождя');
  await button(page, 'Действия · Тихая вода').click();
  await dialog.getByRole('button', { name: 'Убрать из плейлиста', exact: true }).click();
  await dialog.getByRole('button', { name: 'Убрать', exact: true }).click();
  await expect(page.locator('main .track-row')).toHaveCount(1);
  expect(errors).toEqual([]);
});


test('artist catalogue uses exact IDs, album navigation and track playback', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Поиск').click();
  await button(page, 'Исполнители').click();
  await page.getByRole('textbox').fill('Мира');
  await button(page, 'Найти').click();
  await page.getByRole('button', { name: /Мира Ли.*Исполнитель/ }).click();
  await expect(page.locator('main h1')).toHaveText('Мира Ли');
  await expect(page.locator('main .track-row')).toHaveCount(1);
  await button(page, 'Альбомы').click();
  await page.getByRole('button', { name: /Тестовый альбом/ }).click();
  await expect(page.locator('main h1')).toHaveText('Тестовый альбом');
  await button(page, 'Слушать · Тихая вода').click();
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await button(page, 'Назад').click();
  await expect(page.locator('main h1')).toHaveText('Мира Ли');
  expect(errors).toEqual([]);
});


test('remote list transport advances, repeats and returns to a previous track', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Плейлисты').click();
  await button(page, 'Яндекс Музыка').click();
  await page.locator('.tile').filter({ hasText: 'Вечер' }).click();
  await button(page, 'Слушать · После дождя').click();
  await expect(page.locator('footer')).toContainText('После дождя');
  await button(page, 'Следующий трек').click();
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await button(page, 'Предыдущий трек').click();
  await expect(page.locator('footer')).toContainText('После дождя');
  await button(page, 'Повтор: выкл.').click();
  await button(page, 'Повтор: все').click();
  await expect(button(page, 'Повтор: один')).toBeVisible();
  await page.waitForFunction(() => !!(window as any).handlers['audio-progress']);
  await page.evaluate(() => {
    const w = window as any;
    w.handlers['audio-progress']({ payload: { attempt: 3, phase: 'ended', position: 234, duration: 234, volume: 0.62 } });
  });
  await expect.poll(() => page.evaluate(() => (window as any).calls.filter((c: string) => c === 'yandex_play_track').length)).toBe(4);
  await expect(page.locator('footer')).toContainText('После дождя');
  expect(errors).toEqual([]);
});

test('wave history replay uses ordinary playback without advancing recommendations', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Слушать').click();
  await expect(page.locator('footer')).toContainText('После дождя');
  await button(page, 'Следующий трек волны').click();
  await expect(page.locator('footer')).toContainText('Тихая вода');
  await button(page, 'Предыдущий трек').click();
  await expect(page.locator('footer')).toContainText('После дождя');
  await expect.poll(() => page.evaluate(() => (window as any).calls.filter((c: string) => c === 'yandex_play_track').length)).toBe(1);
  expect(await page.evaluate(() => (window as any).calls.filter((c: string) => c === 'yandex_wave_next').length)).toBe(2);
  expect(errors).toEqual([]);
});


test('cloud likes stay consistent across saved tracks and remote catalogue', async ({ page }) => {
  const errors = await launch(page);
  await button(page, 'Библиотека').click();
  const row = page.locator('main .track-row').filter({ hasText: 'На исходе' });
  await row.getByRole('button', { name: 'Добавить в избранное Яндекса · На исходе', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Убрать из избранного Яндекса · На исходе', exact: true })).toBeVisible();
  await button(page, 'Избранное').click();
  await expect(page.locator('main .track-row').filter({ hasText: 'На исходе' })).toBeVisible();
  // Simulate an unlike in another client, then explicitly refresh.
  await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke('yandex_set_like', { trackId: '1', liked: false }));
  await button(page, 'Обновить избранное').click();
  await expect(page.locator('main .track-row').filter({ hasText: 'На исходе' })).toHaveCount(0);
  await button(page, 'Библиотека').click();
  await expect(row.getByRole('button', { name: 'Добавить в избранное Яндекса · На исходе', exact: true })).toBeEnabled();
  await button(page, 'Избранное').click();
  await button(page, 'Из библиотеки').click();
  await expect(page.locator('main .track-row').filter({ hasText: 'На исходе' })).toBeVisible();
  expect(errors).toEqual([]);
});
