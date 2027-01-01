import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCurrentCover } from './TrackCover';
import type { ExternalView, ExternalReply } from './YoutubeFrame';
import { message, type LibraryTrack, type RemoteTrack, type RadioPage } from './model';
type RepeatMode = 'off' | 'all' | 'one';
type QueueState = { tracks: LibraryTrack[]; selectedId: number | null; repeatMode: RepeatMode };
type WaveRun = { generation: number; attempt: number; source: 'local' | 'yandex' };
export type WaveNext = {
  upcoming: RemoteTrack[];
  generation: number;
  batchId: string;
  track: RemoteTrack;
  source: 'local' | 'yandex' | 'youtube';
  audio: AudioStatus;
  notice: string | null;
  external: ExternalView | null;
};
type AudioStatus = {
  attempt: number;
  phase: 'idle' | 'playing' | 'paused' | 'ended';
  position: number;
  duration: number | null;
  volume: number;
};
type AudioAction =
  | { type: 'play'; path: string }
  | { type: 'pause' | 'resume' | 'stop' | 'status' }
  | { type: 'seek'; seconds: number }
  | { type: 'volume'; value: number };
const name = (path: string) => path.split(/[/\\]/).pop() || path;

export function usePlayback(
  tracks: LibraryTrack[],
  libraryVersion: number,
  setError: (error: string) => void,
  notify: (message: string) => void
) {
  const files = useMemo(
    () => tracks.filter((t) => t.sourceKind === 'local').map((t) => t.sourceId),
    [tracks]
  );
  const [radio, setRadio] = useState<RadioPage>();
  const [loadingRadio, setLoadingRadio] = useState(false);
  const loading = useRef(false);
  const [queue, setQueue] = useState<QueueState>({ tracks: [], selectedId: null, repeatMode: 'off' });
  const [queueAttempt, setQueueAttempt] = useState<number>();
  const queueRevision = useRef(0);
  useEffect(() => {
    let active = true;
    const before = queueRevision.current;
    invoke<QueueState>('queue_read')
      .then((q) => {
        if (active && before === queueRevision.current) setQueue(q);
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [libraryVersion]);
  const [current, setCurrent] = useState<string>();
  const [remote, setRemote] = useState<RemoteTrack>();
  const cover = useCurrentCover(remote, current);
  const [waveRun, setWaveRun] = useState<WaveRun>();
  const [external, setExternal] = useState<ExternalView>();
  const [audio, setAudio] = useState<AudioStatus>({
    attempt: 0,
    phase: 'idle',
    position: 0,
    duration: null,
    volume: 1,
  });
  const [audioBusy, setAudioBusy] = useState(false);
  const [compact, setCompact] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const mediaAction = useRef<(action: string) => void>(() => {});
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    listen<string>('system-media-action', (e) => {
      if (alive) mediaAction.current(e.payload);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((e) => {
        if (alive) setMediaError(message(e));
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    invoke<AudioStatus>('audio_command', { action: { type: 'status' } })
      .then((s) => {
        if (!control.current && revision.current === 0) setAudio(s);
      })
      .catch((e) => setError(message(e)));
  }, []);
  const control = useRef(false);
  const polling = useRef(false);
  const revision = useRef(0);
  const handledEnd = useRef(0);
  const feedbackObserved = useRef('');
  const feedbackPending = useRef(false);

  async function audioAction(action: AudioAction) {
    if (control.current || external) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);
    setError('');
    try {
      const result =
        action.type === 'volume'
          ? await invoke<AudioStatus>('sound_volume', { value: action.value })
          : await invoke<AudioStatus>('audio_command', { action });
      setAudio(result);
      if (action.type === 'play') {
        setQueueAttempt(undefined);
        setCurrent(action.path);
        setRemote(undefined);
        setWaveRun(undefined);
      }
      if (action.type === 'stop') {
        setQueueAttempt(undefined);
        setWaveRun(undefined);
      }
      return result;
    } catch (e) {
      setError(message(e));
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }

  async function playRemote(track: RemoteTrack) {
    if (control.current || external) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);
    setError('');
    try {
      const result = await invoke<AudioStatus>('yandex_play_track', { trackId: track.id });
      setAudio(result);
      setQueueAttempt(undefined);
      setCurrent(undefined);
      setRemote(track);
      setWaveRun(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }

  function acceptWave(result: WaveNext) {
    setQueueAttempt(undefined);
    setAudio(result.audio);
    setCurrent(undefined);
    setRemote(result.track);
    setRadio({ generation: result.generation, tracks: result.upcoming });
    if (result.external && compact) {
      setCompact(false);
      void invoke('compact_window', { compact: false }).catch((e) => setError(message(e)));
    }
    setExternal(result.external || undefined);
    if (result.source === 'youtube') setWaveRun(undefined);
    else setWaveRun({ generation: result.generation, attempt: result.audio.attempt, source: result.source });
    if (result.notice) notify(result.notice);
  }
  function externalTerminal(reply: ExternalReply<WaveNext>, halt: boolean) {
    const generation = external?.generation;
    setExternal(undefined);
    setWaveRun(undefined);
    if (reply.next) acceptWave(reply.next);
    else if (reply.effect === 'advance' && !halt && generation !== undefined) void playWave(generation);
    else notify('Волна остановлена.');
  }
  async function playWave(generation: number, expectedAttempt: number | null = null, skip = false) {
    if (control.current) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);
    setError('');
    try {
      const result = await invoke<WaveNext>('yandex_wave_next', { generation, expectedAttempt, skip });
      acceptWave(result);
    } catch (e) {
      setError(message(e));
      setWaveRun(undefined);
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }

  async function playQueue(track: LibraryTrack, list?: LibraryTrack[]) {
    if (control.current || external) return;
    control.current = true;
    revision.current++;
    queueRevision.current++;
    setAudioBusy(true);
    setError('');
    setQueueAttempt(undefined);
    try {
      if (list) {
        const q = await invoke<QueueState>('queue_replace', {
          ids: list.map((t) => t.id),
          selected: track.id,
          repeat: queue.repeatMode,
        });
        setQueue(q);
      } else {
        await invoke('queue_select', { id: track.id });
        setQueue((q) => ({ ...q, selectedId: track.id }));
      }
      const result =
        track.sourceKind === 'local'
          ? await invoke<AudioStatus>('audio_command', { action: { type: 'play', path: track.sourceId } })
          : await invoke<AudioStatus>('yandex_play_track', { trackId: track.sourceId });
      setAudio(result);
      setQueueAttempt(result.attempt);
      setWaveRun(undefined);
      if (track.sourceKind === 'local') {
        setCurrent(track.sourceId);
        setRemote(undefined);
      } else {
        setCurrent(undefined);
        setRemote({ id: track.sourceId, title: track.title, artists: track.artists });
      }
    } catch (e) {
      setError(message(e));
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }
  function queueNext(delta: number, automatic = false): LibraryTrack | undefined {
    const index = queue.tracks.findIndex((t) => t.id === queue.selectedId);
    if (index < 0) return delta > 0 ? queue.tracks[0] : undefined;
    if (automatic && queue.repeatMode === 'one') return queue.tracks[index];
    const next = index + delta;
    if (queue.repeatMode === 'all' && queue.tracks.length)
      return queue.tracks[(next + queue.tracks.length) % queue.tracks.length];
    return queue.tracks[next];
  }
  async function editQueue(shuffle: boolean) {
    if (control.current || external) return;
    control.current = true;
    queueRevision.current++;
    setAudioBusy(true);
    setError('');
    try {
      if (shuffle) {
        const tracks = [...queue.tracks];
        for (let i = tracks.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
        }
        setQueue(
          await invoke<QueueState>('queue_replace', {
            ids: tracks.map((t) => t.id),
            selected: queue.selectedId,
            repeat: queue.repeatMode,
          })
        );
      } else {
        const repeat: RepeatMode =
          queue.repeatMode === 'off' ? 'all' : queue.repeatMode === 'all' ? 'one' : 'off';
        await invoke('queue_repeat', { repeat });
        setQueue((q) => ({ ...q, repeatMode: repeat }));
      }
    } catch (e) {
      setError(message(e));
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }

  useEffect(() => {
    if (external || audio.phase !== 'playing' || (!current && !remote)) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (control.current || polling.current) return;
      const before = revision.current;
      polling.current = true;
      try {
        const result = await invoke<AudioStatus>('audio_command', { action: { type: 'status' } });
        if (cancelled || before !== revision.current) return;
        setAudio((old) =>
          old.attempt === result.attempt &&
          old.position === result.position &&
          old.phase === result.phase &&
          old.duration === result.duration &&
          old.volume === result.volume
            ? old
            : result
        );
        if (queueAttempt !== undefined && (result.attempt !== queueAttempt || result.phase === 'idle'))
          setQueueAttempt(undefined);
        if (waveRun && (result.attempt !== waveRun.attempt || result.phase === 'idle')) {
          setWaveRun(undefined);
          return;
        }
        if (
          waveRun?.source === 'yandex' &&
          result.attempt === waveRun.attempt &&
          result.phase === 'playing' &&
          result.position > 0
        ) {
          const key = waveRun.generation + ':' + waveRun.attempt;
          if (!feedbackPending.current && feedbackObserved.current !== key) {
            feedbackPending.current = true;
            void invoke<boolean>('yandex_wave_observe', {
              generation: waveRun.generation,
              expectedAttempt: waveRun.attempt,
            })
              .then((done) => {
                if (done) feedbackObserved.current = key;
              })
              .catch(() => {
                feedbackObserved.current = key;
                if (!cancelled && before === revision.current)
                  notify('Обратная связь Яндексу не подтверждена.');
              })
              .finally(() => {
                feedbackPending.current = false;
              });
          }
        }
        if (result.phase === 'ended' && result.attempt !== handledEnd.current) {
          handledEnd.current = result.attempt;
          const next = current ? files[files.indexOf(current) + 1] : undefined;
          if (waveRun && result.attempt === waveRun.attempt)
            void playWave(waveRun.generation, waveRun.attempt);
          else if (queueAttempt === result.attempt) {
            const track = queueNext(1, true);
            if (track) void playQueue(track);
          } else if (next) void audioAction({ type: 'play', path: next });
        }
      } catch (e) {
        if (!cancelled && before === revision.current) setError(message(e));
      } finally {
        polling.current = false;
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [current, remote, files, waveRun, external, queue, queueAttempt, audio.phase]);

  function step(delta: number) {
    if (queueAttempt !== undefined) {
      const t = queueNext(delta);
      if (t) void playQueue(t);
      return;
    }
    if (!current) return;
    const next = files[files.indexOf(current) + delta];
    if (next) void audioAction({ type: 'play', path: next });
  }
  function transport(action: string) {
    if (control.current || external || (loading.current && !waveRun)) return;
    if (action === 'pause') {
      if (audio.phase === 'playing') void audioAction({ type: 'pause' });
      return;
    }
    if (action === 'stop') {
      if (audio.phase !== 'idle') void audioAction({ type: 'stop' });
      return;
    }
    if (action === 'next') {
      if (waveRun) void playWave(waveRun.generation, waveRun.attempt, true);
      else step(1);
      return;
    }
    if (action === 'previous') {
      if (!waveRun) step(-1);
      return;
    }
    if (action === 'toggle' && audio.phase === 'playing') {
      void audioAction({ type: 'pause' });
      return;
    }
    if (action === 'play' && audio.phase === 'playing') return;
    if (action !== 'play' && action !== 'toggle') return;
    if (audio.phase === 'paused') {
      void audioAction({ type: 'resume' });
      return;
    }
    if (queueAttempt !== undefined || (!current && !remote)) {
      const t = queue.tracks.find((t) => t.id === queue.selectedId) || queue.tracks[0];
      if (t) {
        void playQueue(t);
        return;
      }
    }
    if (remote) void playRemote(remote);
    else if (current) void audioAction({ type: 'play', path: current });
  }
  mediaAction.current = transport;
  const mediaPosition = Math.floor(audio.position);
  const mediaPhase = external ? 'idle' : audio.phase;
  const local = useMemo(
    () => (current ? tracks.find((t) => t.sourceKind === 'local' && t.sourceId === current) : undefined),
    [current, tracks]
  );
  const mediaTitle = remote?.title || local?.title || (current ? name(current) : '');
  const mediaArtist = remote?.artists || local?.artists || '';
  useEffect(() => {
    let active = true;
    invoke('media_publish', {
      now: {
        attempt: audio.attempt,
        title: mediaTitle,
        artist: mediaArtist,
        phase: mediaPhase,
        position: mediaPosition,
        duration: audio.duration,
      },
    })
      .then(() => {
        if (active) setMediaError('');
      })
      .catch(() => {
        if (active) setMediaError('Системное управление Windows недоступно.');
      });
    return () => {
      active = false;
    };
  }, [audio.attempt, mediaTitle, mediaArtist, mediaPhase, mediaPosition, audio.duration]);
  async function toggleCompact() {
    if (external || control.current) return;
    try {
      await invoke('compact_window', { compact: !compact });
      setCompact(!compact);
    } catch (e) {
      setCompact(false);
      setError(message(e));
    }
  }

  async function loadRadio(action: 'start' | 'listen' | 'more') {
    if (loading.current || control.current || external || (waveRun && action !== 'more')) return;
    if (action === 'listen' && radio) {
      await playWave(radio.generation);
      return;
    }
    loading.current = true;
    setLoadingRadio(true);
    setError('');
    try {
      if (action === 'more' && radio) {
        const batch = await invoke<RadioPage>('yandex_wave_more', { generation: radio.generation });
        setRadio((old) =>
          old?.generation === batch.generation
            ? {
                ...old,
                tracks: [
                  ...old.tracks,
                  ...batch.tracks.filter((t) => !old.tracks.some((o) => o.id === t.id)),
                ],
              }
            : old
        );
        if (!batch.tracks.length) notify('Новых рекомендаций пока нет');
      } else {
        const data = await invoke<RadioPage>('yandex_wave_start');
        setRadio(data);
        if (action === 'listen') await playWave(data.generation);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      loading.current = false;
      setLoadingRadio(false);
    }
  }
  function resetAccount() {
    setRadio(undefined);
    setWaveRun(undefined);
    if (remote) {
      setRemote(undefined);
      setQueueAttempt(undefined);
      revision.current++;
      setAudio((a) => ({ ...a, position: 0, duration: null, phase: 'idle' }));
    }
  }
  const canPrevious =
    !waveRun && (queueAttempt !== undefined ? !!queueNext(-1) : !!current && files.indexOf(current) > 0);
  const canNext =
    !!waveRun ||
    (queueAttempt !== undefined ? !!queueNext(1) : !!current && files.indexOf(current) < files.length - 1);
  const selected = queue.tracks.find((t) => t.id === queue.selectedId) ?? queue.tracks[0];
  const currentTrack =
    queueAttempt !== undefined &&
    selected &&
    (selected.sourceKind === 'local' ? selected.sourceId === current : selected.sourceId === remote?.id)
      ? selected
      : (remote ?? local);
  return {
    audio,
    audioAction,
    playQueue,
    playRemote,
    queue,
    queueAttempt,
    editQueue,
    selected,
    transport,
    radio,
    loadRadio,
    waveRun,
    resetAccount,
    external,
    externalTerminal,
    compact,
    toggleCompact,
    mediaError,
    mediaTitle,
    mediaArtist,
    cover,
    currentTrack,
    canPrevious,
    canNext,
    busy: audioBusy || loadingRadio,
    playing: audio.phase === 'playing',
    canPlay: !!(remote || current || selected),
  };
}
export type Playback = ReturnType<typeof usePlayback>;
