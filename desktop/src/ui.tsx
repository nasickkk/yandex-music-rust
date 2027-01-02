import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Disc3,
  Ellipsis,
  HardDrive,
  Heart,
  Pause,
  Play,
  Search,
  X,
} from 'lucide-react';
import { useApp } from './app';
import { TrackCover } from './TrackCover';
import { clock, isSaved, trackKey, yandexId, type Track, type LibraryTrack, type RemoteTrack } from './model';

export function Icon({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon ' + className} title={label} aria-label={label} {...rest}>
      {children}
    </button>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Disc3 size={34} />
      <h3>{title}</h3>
      {children}
    </div>
  );
}
export function Bars() {
  return (
    <span className="bars" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
export function Meta({ title, artist }: { title: string; artist?: string | null }) {
  return (
    <span className="meta">
      <strong title={title}>{title}</strong>
      {artist && <span title={artist}>{artist}</span>}
    </span>
  );
}
export function Like({ track, localOnly = false }: { track: Track; localOnly?: boolean }) {
  const { like, liked, pending, profile, likesReady, likesSyncing } = useApp();
  const cloud = !localOnly && !!yandexId(track);
  const active = liked(track, localOnly);
  const place = cloud ? 'Яндекса' : 'библиотеки';
  const label = active ? 'Убрать из избранного ' : 'Добавить в избранное ';
  return (
    <Icon
      label={label + place + ' · ' + track.title}
      className={active ? 'liked' : ''}
      disabled={pending || (cloud && (!profile || !likesReady || likesSyncing))}
      title={cloud && !profile ? 'Подключите Яндекс Музыку' : cloud && !likesReady ? 'Обновите избранное Яндекса' : label + place + ' · ' + track.title}
      aria-pressed={active}
      onClick={() => like(track, localOnly)}
    >
      <Heart size={19} fill={active ? 'currentColor' : 'none'} />
    </Icon>
  );
}
export function ArtForTrack({ track }: { track: Track }) {
  const { profile, player, isCurrent } = useApp();
  if (!isSaved(track)) return <TrackCover url={track.coverUrl} remoteId={track.id} albumId={track.albumId} />;
  return (
    <TrackCover
      url={isCurrent(track) ? player.cover : null}
      track={track}
      enabled={track.sourceKind === 'local' || !!profile}
    />
  );
}
export function TrackList({
  items,
  list,
  playlist,
  queue = false,
  remoteList = false,
  localLikes = false,
}: {
  items: Track[];
  list?: LibraryTrack[];
  playlist?: number;
  queue?: boolean;
  remoteList?: boolean;
  localLikes?: boolean;
}) {
  const { player, isCurrent, setModal } = useApp();
  const [limit, setLimit] = useState(60);
  return (
    <div className="track-list">
      {items.slice(0, limit).map((t, i) => {
        const current = isCurrent(t),
          playing = current && player.playing;
        const local = isSaved(t) && t.sourceKind === 'local';
        const action = () => {
          if (
            !player.switching &&
            current &&
            (player.playing || player.audio.phase === 'paused') &&
            (!queue || player.queueAttempt !== undefined)
          )
            player.transport('toggle');
          else if (isSaved(t)) void player.playQueue(t, list);
          else if (remoteList) void player.playRemote(t, items.filter((x): x is RemoteTrack => !isSaved(x)), player.remoteQueue?.repeatMode);
          else void player.playRemote(t);
        };
        return (
          <div
            key={trackKey(t) + ':' + i}
            className={
              'track-row' +
              (current ? ' current' : '') +
              (queue && isSaved(t) && t.id === player.queue.selectedId ? ' chosen' : '')
            }
          >
            <button
              className="track-main"
              onClick={action}
              aria-label={(playing ? 'Пауза · ' : 'Слушать · ') + t.title}
              disabled={!player.canSwitch}
            >
              <span className="number">{playing ? <Bars /> : String(i + 1).padStart(2, '0')}</span>
              <span className="row-art">
                <ArtForTrack track={t} />
                <span className="peek">{playing ? <Pause /> : <Play />}</span>
              </span>
              <Meta title={t.title} artist={t.artists || (local ? 'На устройстве' : 'Яндекс Музыка')} />
            </button>
            <span className="source" title={local ? 'На устройстве' : 'Яндекс Музыка'}>
              {local ? <HardDrive size={17} /> : <Cloud size={18} />}
            </span>
            {!isSaved(t) && <time>{t.durationMs ? clock(t.durationMs / 1000) : '—'}</time>}
            <Like track={t} localOnly={localLikes} />
            <Icon
              label={'Действия · ' + t.title}
              onClick={() => setModal({ type: 'track', track: t, playlist })}
            >
              <Ellipsis />
            </Icon>
          </div>
        );
      })}
      {limit < items.length && (
        <button className="show-more" onClick={() => setLimit((n) => n + 60)}>
          Показать ещё
        </button>
      )}
    </div>
  );
}

export function Carousel({
  title,
  children,
  extra,
}: {
  title: string;
  children: ReactNode;
  extra?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState([true, true]);
  useEffect(() => {
    const el = ref.current!;
    function sync() {
      const nav = [el.scrollLeft <= 1, el.scrollLeft + el.clientWidth >= el.scrollWidth - 1];
      setEdges((old) => (nav.every((v, i) => old[i] === v) ? old : nav));
    }
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    const items = new MutationObserver(sync);
    items.observe(el, { childList: true });
    el.addEventListener('scroll', sync);
    sync();
    return () => {
      obs.disconnect();
      items.disconnect();
      el.removeEventListener('scroll', sync);
    };
  }, []);
  function slide(d: number) {
    const el = ref.current!;
    el.scrollBy({
      left: d * (el.clientWidth + 20),
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  return (
    <section className="carousel">
      <div className="section-title">
        <h2>{title}</h2>
        <div className="actions">
          {extra}
          {!edges.every(Boolean) && (
            <div className="arrows">
              <Icon label="Назад" disabled={edges[0]} onClick={() => slide(-1)}>
                <ChevronLeft />
              </Icon>
              <Icon label="Вперёд" disabled={edges[1]} onClick={() => slide(1)}>
                <ChevronRight />
              </Icon>
            </div>
          )}
        </div>
      </div>
      <div className="tiles" ref={ref}>
        {children}
      </div>
    </section>
  );
}
export function Filter({
  value,
  change,
  placeholder = 'Поиск по названию или исполнителю',
}: {
  value: string;
  change: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="filter">
      <Search size={20} />
      <input
        autoFocus
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => change(e.target.value)}
        maxLength={200}
      />
      {value && (
        <Icon label="Очистить" onClick={() => change('')}>
          <X size={17} />
        </Icon>
      )}
    </div>
  );
}
export function matches(t: Track, q: string) {
  return (t.title + ' ' + t.artists).toLowerCase().includes(q.toLowerCase().trim());
}
