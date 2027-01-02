import { useRef, useState, type CSSProperties } from 'react';
import {
  ListMusic,
  Maximize2,
  Pause,
  PictureInPicture2,
  Play,
  SkipBack,
  SkipForward,
  SlidersVertical,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useApp } from './app';
import { clock } from './model';
import { Brand } from './Brand';
import { TrackCover } from './TrackCover';
import { Icon, Like, Meta } from './ui';
import { RepeatIcon, ShuffleIcon } from './Library';

// Keep dragging local. Commit the final value once so a slow IPC response cannot
// disable a slider mid-gesture or overwrite the user's last pointer position.
function Range({
  max,
  value,
  label,
  step,
  disabled,
  commit,
  preview,
}: {
  max: number;
  value: number;
  label: string;
  step: number;
  disabled: boolean;
  commit: (v: number) => void;
  preview?: (v: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const dragging = useRef(false);
  const finish = (el: HTMLInputElement) => {
    if (!dragging.current) return;
    dragging.current = false;
    commit(el.valueAsNumber);
    setDraft(undefined);
  };
  const n = draft ?? Math.min(value, max);
  return (
    <input
      type="range"
      min={0}
      max={max}
      step={step}
      disabled={disabled}
      value={n}
      aria-label={label}
      aria-valuetext={max === 1 ? Math.round(n * 100) + '%' : clock(n)}
      style={{ '--progress': (100 * n) / max + '%' } as CSSProperties}
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerUp={(e) => finish(e.currentTarget)}
      onLostPointerCapture={(e) => finish(e.currentTarget)}
      onPointerCancel={(e) => finish(e.currentTarget)}
      onChange={(e) => {
        if (dragging.current) {
          setDraft(e.target.valueAsNumber);
          preview?.(e.target.valueAsNumber);
        } else commit(e.target.valueAsNumber);
      }}
    />
  );
}
function Volume() {
  const { player: p } = useApp();
  const { position, commit, preview, toggle } = p.volume;
  return (
    <div className="volume">
      <Icon label={position ? 'Выключить звук' : 'Включить звук'} onClick={toggle}>
        {position ? <Volume2 /> : <VolumeX />}
      </Icon>
      <Range
        max={1}
        value={position}
        step={0.01}
        label="Громкость"
        disabled={false}
        commit={commit}
        preview={preview}
      />
    </div>
  );
}
export function Player() {
  const { player: p, page, go, setModal, profile, tracks } = useApp();
  const { busy, playing, compact, audio, external } = p;
  const current = p.currentTrack;
  const timeline = (
    <div className="timeline">
      <time>{clock(audio.position)}</time>
      <Range
        label="Позиция воспроизведения"
        max={audio.duration || 1}
        disabled={busy || !audio.duration || !['playing', 'paused'].includes(audio.phase)}
        step={0.1}
        value={audio.position}
        commit={(seconds) => void p.audioAction({ type: 'seek', seconds })}
      />
      <time>{audio.duration ? clock(audio.duration) : '—:—'}</time>
    </div>
  );
  function toggle() {
    if (p.canPlay) p.transport('toggle');
    else if (tracks.length) void p.playQueue(tracks[0], tracks);
    else if (profile) void p.loadRadio('listen');
    else if (compact) void p.toggleCompact().then(() => go('library'));
    else setModal({ type: 'import' });
  }
  const transport = (
    <div className="transport">
      {!compact && <ShuffleIcon remote={!!p.remoteQueue} disabled={!!p.mediaTitle && p.queueAttempt === undefined && !p.remoteQueue} />}
      <Icon label="Предыдущий трек" disabled={busy || !p.canPrevious} onClick={() => p.transport('previous')}>
        <SkipBack className="solid" />
      </Icon>
      <Icon label={playing ? 'Пауза' : 'Воспроизвести'} className="play" disabled={busy} onClick={toggle}>
        {playing ? <Pause className="solid" /> : <Play className="solid" />}
      </Icon>
      <Icon label="Следующий трек" disabled={busy || !p.canNext} onClick={() => p.transport('next')}>
        <SkipForward className="solid" />
      </Icon>
      {!compact && <RepeatIcon remote={!!p.remoteQueue} disabled={!!p.mediaTitle && p.queueAttempt === undefined && !p.remoteQueue} />}
    </div>
  );
  const stop = (
    <Icon label="Остановить" disabled={!p.canSwitch || (!p.switching && audio.phase === 'idle')} onClick={() => p.transport('stop')}>
      <Square size={15} className="solid" />
    </Icon>
  );
  const queue = (
    <Icon
      label="Очередь воспроизведения"
      aria-pressed={page === 'queue'}
      onClick={() => {
        if (compact) void p.toggleCompact();
        go('queue');
      }}
    >
      <ListMusic />
    </Icon>
  );
  const title = p.mediaTitle || p.selected?.title || 'Ничего не играет';
  const detail = external
    ? 'Моя волна · YouTube'
    : p.waveRun?.source === 'local'
      ? (p.mediaArtist ? p.mediaArtist + ' · ' : '') + 'Локальная версия'
      : p.mediaArtist ||
        (p.mediaTitle
          ? current && 'sourceKind' in current && current.sourceKind === 'local'
            ? 'На устройстве'
            : 'Яндекс Музыка'
          : p.selected?.artists || 'Выберите трек');
  const favorite = current && !external && <Like track={current} />;
  const mini = compact && !external;
  const now = (
    <div className="now">
      <button
        className="track-info"
        disabled={!!external}
        aria-label={current ? 'Действия с текущим треком' : 'К библиотеке'}
        onClick={() => {
          if (current) setModal({ type: 'track', track: current });
          else {
            if (compact) void p.toggleCompact();
            go('library');
          }
        }}
      >
        <TrackCover url={p.cover} track={!p.mediaTitle ? p.selected : undefined} />
        {!mini && <Meta title={title} artist={detail} />}
      </button>
      {mini ? (
        <div className="meta">
          <strong title={title}>{title}</strong>
          <div className="mini-artist">
            <span title={detail}>{detail}</span>
            {favorite}
          </div>
        </div>
      ) : (
        favorite
      )}
    </div>
  );
  if (mini)
    return (
      <footer className="mini">
        <div className="mini-head">
          <Brand volume={audio.volume} external={false} />
          <Icon label="Развернуть" onClick={() => void p.toggleCompact()}>
            <Maximize2 size={17} />
          </Icon>
        </div>
        {now}
        {timeline}
        <div className="mini-bottom">
          {queue}
          {stop}
          {transport}
          <Volume />
        </div>
      </footer>
    );
  return (
    <footer className="player">
      {now}
      {external ? (
        <p>Управление в YouTube-плеере</p>
      ) : (
        <>
          <div className="center-controls">
            {transport}
            {timeline}
          </div>
          <div className="tools">
            {stop}
            {queue}
            <Icon label="Эквалайзер" aria-pressed={page === 'sound'} onClick={() => go('sound')}>
              <SlidersVertical size={19} />
            </Icon>
            <Volume />
            <Icon label="Мини-плеер" disabled={busy} onClick={() => void p.toggleCompact()}>
              <PictureInPicture2 />
            </Icon>
          </div>
        </>
      )}
    </footer>
  );
}
