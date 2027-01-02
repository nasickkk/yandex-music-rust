import {
  AudioLines,
  Ellipsis,
  FolderOpen,
  Maximize,
  Minimize,
  Pause,
  Play,
  SkipForward,
  UserRound,
} from 'lucide-react';
import { useApp } from './app';
import { isSaved, trackKey, type Track } from './model';
import { Art, TrackCover } from './TrackCover';
import { RadialVisualizer } from './RadialVisualizer';
import { ArtForTrack, Bars, Carousel, Icon, Meta } from './ui';

function Sea({ large = false }: { large?: boolean }) {
  const { player, appearance } = useApp();
  return (
    <RadialVisualizer
      large={large}
      accent={appearance.style.accent}
      attempt={player.audio.attempt}
      playing={!player.external && player.playing}
    />
  );
}
export function Focus() {
  const { player, go, returnPage, profile } = useApp();
  return (
    <div className="focus">
      <Icon label="Свернуть визуализатор" className="expand" onClick={() => go(returnPage)}>
        <Minimize />
      </Icon>
      <div className="orb">
        <Sea large />
        <button
          className="disc"
          aria-label={player.playing ? 'Пауза' : 'Воспроизвести'}
          disabled={player.busy}
          onClick={() =>
            player.canPlay
              ? player.transport('toggle')
              : profile
                ? void player.loadRadio('listen')
                : go('library')
          }
        >
          <TrackCover url={player.cover} />
          <span className="peek">{player.playing ? <Pause /> : <Play />}</span>
        </button>
      </div>
      <h1>{player.mediaTitle || 'NOCTURN'}</h1>
      <p>{player.mediaArtist || (!player.mediaTitle ? 'Выберите трек для воспроизведения' : '')}</p>
    </div>
  );
}
function Tile({ track: t }: { track: Track }) {
  const { player, tracks, setModal } = useApp();
  return (
    <div className="tile">
      <button
        className="tile-main"
        aria-label={'Слушать отдельно · ' + t.title}
        disabled={!player.canSwitch}
        onClick={() => (isSaved(t) ? void player.playQueue(t, tracks) : void player.playRemote(t))}
      >
        <ArtForTrack track={t} />
        <span className="peek">
          <Play />
        </span>
        <Meta title={t.title} artist={t.artists || 'На устройстве'} />
      </button>
      <Icon
        className="tile-options"
        label={'Действия · ' + t.title}
        onClick={() => setModal({ type: 'track', track: t })}
      >
        <Ellipsis />
      </Icon>
    </div>
  );
}

export function Wave() {
  const { profile, go, tracks, player, setModal, importMusic, pending, appearance } = useApp();
  const { waveRun, radio, playing, busy } = player;
  const paused = waveRun && !playing;
  const custom = !!appearance.background;
  function listen() {
    if (!profile) go('account');
    else if (waveRun) player.transport('toggle');
    else void player.loadRadio('listen');
  }
  const actions = [
    { label: 'Добавить музыку', detail: 'Выбрать файлы', art: 1, action: () => importMusic() },
    { label: 'Импорт папки', detail: 'Найти аудиофайлы', art: 2, action: () => importMusic(true) },
    {
      label: 'Новый плейлист',
      detail: 'Собрать подборку',
      art: 4,
      action: () => setModal({ type: 'create' }),
    },
    { label: 'Оформление', detail: 'Выбрать свой фон', art: 6, action: () => go('appearance') },
    { label: 'Эквалайзер', detail: 'Настроить звук', art: 0, action: () => go('sound') },
  ];
  const items = radio?.tracks ?? tracks.slice(0, 20);
  return (
    <div className="wave">
      <div className="hero">
        <div className="scene" aria-hidden="true">
          {!custom && <Sea />}
        </div>
        {custom && (
          <div className="custom-orb">
            <Sea large />
            <TrackCover url={player.cover} />
          </div>
        )}
        <Icon label="Открыть визуализатор" className="expand" onClick={() => go('visualizer')}>
          <Maximize />
        </Icon>
        <div className="hero-text">
          <div className="kicker">
            <Bars />
            {player.station.kind === 'track'
              ? 'По треку'
              : player.station.kind === 'artist'
                ? 'По исполнителю'
                : player.station.kind === 'personal' && player.station.diversity === 'favorite'
                  ? 'По любимым трекам'
                  : 'Персональное радио'}
          </div>
          <h1>
            Моя <em>волна</em>
          </h1>
          <div className="actions">
            <button className="primary" disabled={busy || pending || profile === undefined} onClick={listen}>
              {!profile ? (
                <UserRound />
              ) : waveRun && playing ? (
                <Pause className="solid" />
              ) : (
                <Play className="solid" />
              )}
              {profile === undefined
                ? 'Подключение…'
                : !profile
                  ? 'Войти в Яндекс'
                  : waveRun && playing
                    ? 'Пауза'
                    : paused || radio
                      ? 'Продолжить'
                      : 'Слушать'}
            </button>
            {waveRun ? (
              <Icon
                label="Следующий трек волны"
                className="round"
                disabled={busy}
                onClick={() => player.transport('next')}
              >
                <SkipForward className="solid" />
              </Icon>
            ) : (
              <Icon label="Добавить музыку" className="round" onClick={() => setModal({ type: 'import' })}>
                <FolderOpen />
              </Icon>
            )}
            <Icon label="Управление волной" className="round" onClick={() => setModal({ type: 'wave' })}>
              <Ellipsis />
            </Icon>
          </div>
        </div>
      </div>
      {items.length > 0 ? (
        <Carousel
          key={radio?.generation ?? 'library'}
          title={radio ? 'Дальше в волне' : 'Из библиотеки'}
          extra={
            radio && items.length < 6 ? (
              <Icon
                label="Загрузить ещё рекомендации"
                onClick={() => void player.loadRadio('more')}
                disabled={busy}
              >
                <AudioLines />
              </Icon>
            ) : null
          }
        >
          {items.map((t) => (
            <Tile key={trackKey(t)} track={t} />
          ))}
        </Carousel>
      ) : radio ? (
        <div className="quiet">
          <h2>Пока нет новых рекомендаций</h2>
          <button disabled={busy} onClick={() => void player.loadRadio('more')}>
            Загрузить ещё
          </button>
        </div>
      ) : (
        <Carousel title="С чего начать">
          {actions.map((a) => (
            <button key={a.label} className="tile tile-main" disabled={pending} onClick={a.action}>
              <Art index={a.art} />
              <Meta title={a.label} artist={a.detail} />
            </button>
          ))}
        </Carousel>
      )}
    </div>
  );
}
