import { expect, type Page } from '@playwright/test';

// The bridge is injected by Playwright, never included in the Vite entry point.
export async function launch(page: Page, empty = false) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(
    ({ empty }) => {
      const w = window as any;
      const titles = [
        'На исходе',
        'Тихая вода',
        'Blossom',
        'Медленный свет',
        'Phase Shift',
        'После дождя',
        'Полынь',
        'Отражения',
        'Night Drive',
      ];
      const artists = [
        'Северный порт',
        'Мира Ли',
        'Hana',
        'Дом у моря',
        'Synk',
        'Yuna',
        'Маяк',
        'Aksel',
        'Reiko',
      ];
      const order = [5, 1, 2, 4, 6, 0, 3, 7, 8];
      const saved = empty
        ? []
        : [5, 1, 0, 2, 3, 7, 4, 6, 8].map((i) => ({
            id: i + 1,
            title: titles[i],
            artists: artists[i],
            sourceKind: i % 2 ? 'local' : 'yandex',
            sourceId: i % 2 ? '/music/' + i + '.flac' : String(i + 1),
            favorite: [5, 0, 3].includes(i),
          }));
      let lists = empty
        ? []
        : ['После полуночи', 'Медленное утро', 'В пути', 'Без слов', 'Для работы'].map((title, i) => ({
            title,
            id: i + 1,
            count: [38, 54, 23, 41, 60][i],
          }));
      const members: Record<number, number[]> = {};
      let queue = { tracks: saved, selectedId: saved[0]?.id, repeatMode: 'off' };
      let audio = { phase: 'idle', volume: 0.62, attempt: 0, position: 0, duration: 234 };
      const play = () => ({ ...audio, phase: 'playing', position: 102, attempt: audio.attempt + 1 });
      const coverPromise = new Promise<string[]>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const cvs = document.createElement('canvas');
          cvs.width = cvs.height = 240;
          resolve(
            titles.map((_, i) => {
              cvs
                .getContext('2d')!
                .drawImage(img, (i % 3) * 418 + 2, Math.floor(i / 3) * 418 + 2, 414, 414, 0, 0, 240, 240);
              return cvs.toDataURL('image/webp');
            })
          );
        };
        img.src = '/src/assets/artwork.webp';
      });
      let index = 0,
        entries: any[] = [],
        eq = { enabled: true, gains: [5, 1, -2, 2, 4] };
      const likes = new Set(['6', '2', '3']);
      const profile = { displayName: 'Ника', hasPlus: true, serviceAvailable: true };
      w.calls = [];
      w.bass = 0.23;
      w.handlers = {};
      const callbacks: Function[] = [];
      w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      w.__TAURI_INTERNALS__ = {
        transformCallback: (cb: Function) => callbacks.push(cb) - 1,
        invoke: async (cmd: string, p: any = {}) => {
          w.calls.push(cmd);
          const remote = async () => {
            await coverPromise;
            return order.map((i) => ({
              id: String(i + 1),
              title: titles[i],
              artists: artists[i],
              albumId: String(100 + i),
              artistRefs: [{ id: String(1000 + i), name: artists[i] }],
              durationMs: 234000,
              coverUrl: i === 1 ? null : 'https://avatars.yandex.net/get-music-content/' + i + '/400x400',
            }));
          };
          switch (cmd) {
            case 'queue_read':
              return structuredClone(queue);
            case 'queue_select':
              queue.selectedId = p.id;
              return;
            case 'queue_replace':
              queue = {
                tracks: p.ids.map((id: number) => saved.find((t) => t.id === id)),
                selectedId: p.selected,
                repeatMode: p.repeat,
              };
              return structuredClone(queue);
            case 'queue_repeat':
              queue.repeatMode = p.repeat;
              return;
            case 'yandex_profile':
              return empty ? null : profile;
            case 'yandex_login':
              return profile;
            case 'yandex_wave_observe':
              return true;
            case 'yandex_wave_start':
              w.station = p.mode;
              index = 0;
              return { generation: 1, tracks: await remote() };
            case 'yandex_wave_more':
              return { generation: 1, tracks: [] };
            case 'yandex_wave_next': {
              const tracks = await remote();
              audio = play();
              return {
                generation: 1,
                source: 'yandex',
                audio: { ...audio },
                track: tracks[index++],
                upcoming: tracks.slice(index),
                external: null,
                notice: null,
              };
            }
            case 'yandex_liked_ids':
              return [...likes];
            case 'yandex_set_like':
              if (p.liked) likes.add(p.trackId);
              else likes.delete(p.trackId);
              return;
            case 'yandex_liked_page':
              return { tracks: (await remote()).filter((t) => likes.has(t.id)), total: likes.size, page: 0 };
            case 'yandex_own_playlists':
              return [{ title: 'Вечер', kind: '1', owner: '1', count: 9 }];
            case 'yandex_playlist_tracks':
              return remote();
            case 'yandex_search':
              return {
                tracks: (await remote()).filter(
                  (t) => t.title.includes(p.query) || t.artists.includes(p.query)
                ),
                page: 0,
                lastPage: 0,
              };
            case 'yandex_artist_search':
              return { items: artists.flatMap((name, i) => name.includes(p.query) ? [{ id: String(1000 + i), name }] : []), page: 0, hasNext: false };
            case 'yandex_artist_info':
              return { id: p.artistId, name: artists[Number(p.artistId) - 1000] };
            case 'yandex_artist_tracks':
              return { items: (await remote()).filter((t) => t.artistRefs[0].id === p.artistId), page: 0, hasNext: false };
            case 'yandex_artist_albums':
              return { items: [{ id: '101', title: 'Тестовый альбом', artists: artists[Number(p.artistId) - 1000] }], page: 0, hasNext: false };
            case 'yandex_album_tracks':
              return { title: 'Тестовый альбом', artists: artists[1], year: 2020, tracks: (await remote()).filter((t) => t.albumId === p.albumId) };
            case 'yandex_track_artists':
              return (await remote()).find((t) => t.id === p.trackId)?.artistRefs ?? [];
            case 'yandex_playback_check':
              return { access: 'full', streamReady: true };
            case 'library_add':
              saved.push({ id: 42, favorite: false, ...p.tracks[0], title: titles[1], artists: artists[1] });
              return [42];
            case 'library_list':
              return structuredClone(
                p.playlist && members[p.playlist]
                  ? members[p.playlist].map((id) => saved.find((t) => t.id === id))
                  : saved
              );
            case 'library_playlists':
              return structuredClone(lists.map((l) => ({ ...l, count: members[l.id]?.length ?? l.count })));
            case 'library_favorite':
              saved.find((t) => t.id === p.id)!.favorite = p.favorite;
              return;
            case 'library_create_playlist':
              lists.push({ id: 42, title: p.title, count: 0 });
              members[42] = [];
              return 42;
            case 'library_rename_playlist':
              lists.find((t) => t.id === p.id)!.title = p.title;
              return;
            case 'library_playlist_add':
            case 'library_playlist_add_remote': {
              const item = cmd === 'library_playlist_add_remote' ? p.track : undefined;
              let id = p.track;
              if (item) {
                let found = saved.find((t) => t.sourceKind === 'yandex' && t.sourceId === item.sourceId);
                if (!found) {
                  found = { id: Math.max(0, ...saved.map((t) => t.id)) + 1, favorite: false, ...item };
                  saved.push(found!);
                }
                id = found!.id;
              }
              const list = (members[p.playlist] ??= saved.map((t) => t.id));
              if (!list.includes(id)) list.push(id);
              return;
            }
            case 'library_playlist_remove':
              members[p.playlist] = members[p.playlist].filter((id) => id !== p.track);
              return;
            case 'library_playlist_move': {
              const list = members[p.playlist];
              const index = list.indexOf(p.track);
              const other = index + p.direction;
              if (index >= 0 && other >= 0 && other < list.length)
                [list[index], list[other]] = [list[other], list[index]];
              return;
            }
            case 'library_delete_playlist':
              lists = lists.filter((t) => t.id !== p.id);
              return;
            case 'appearance_read':
              return { style: { accent: '#f4cb55', blur: 12, dim: 48, glass: 70 }, background: null };
            case 'appearance_import':
              return (await coverPromise)[1];
            case 'local_cover':
              return (await coverPromise)[Number(p.path.split('/').pop().split('.')[0])];
            case 'cover_stage':
              (w.coverStages ??= []).push(p.stage);
              return;
            case 'yandex_cover':
              (w.artRequests ??= []).push(p);
              return (await coverPromise)[Number(p.trackId) - 1];
            case 'plugin:dialog|open':
              return '/music/1.flac';
            case 'sound_read':
              return eq;
            case 'sound_save':
              eq = p.settings;
              return eq;
            case 'sound_volume':
              (w.volumes ??= []).push(p);
              audio.volume = p.value;
              return { ...audio };
            case 'audio_command':
              if (p.action.type === 'play') audio = play();
              if (p.action.type === 'seek') audio.position = p.action.seconds;
              if (p.action.type === 'stop') audio.phase = 'idle';
              if (p.action.type === 'pause') audio.phase = 'paused';
              if (p.action.type === 'resume') audio.phase = 'playing';
              return { ...audio };
            case 'yandex_play_track':
              audio = play();
              return { ...audio };
            case 'bass_level':
              return w.bass;
            case 'youtube_check':
              return { eligible: true };
            case 'list_replacements':
              return structuredClone(entries);
            case 'save_replacement':
              entries.push(p.entry);
              return;
            case 'remove_replacement':
              entries = [];
              return;
            case 'plugin:event|listen':
              w.handlers[p.event] = callbacks[p.handler];
              return 1;
            case 'plugin:event|unlisten':
              return;
            case 'media_publish':
            case 'compact_window':
            case 'appearance_save':
            case 'appearance_clear':
            case 'yandex_logout':
              return;
            default:
              throw new Error('Unmocked: ' + cmd);
          }
        },
      };
    },
    { empty }
  );
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.wave')).toBeVisible();
  return errors;
}
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first();
export async function shot(page: Page, name: string) {
  if (!process.env.CAPTURE_DIR) return;
  await page.waitForTimeout(540);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: process.env.CAPTURE_DIR + '/' + name + '.png' });
}
