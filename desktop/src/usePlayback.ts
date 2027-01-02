import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useProgress } from './useProgress';
import { useVolume } from './useVolume';
import { useCurrentCover } from './TrackCover';
import type { ExternalView, ExternalReply } from './YoutubeFrame';
import { message, type LibraryTrack, type RemoteTrack, type RadioPage } from './model';
export type RadioMode =
  | {
      kind: 'personal';
      mood?: 'any' | 'active' | 'fun' | 'calm' | 'sad';
      diversity?: 'any' | 'favorite' | 'discover' | 'popular';
    }
  | { kind: 'track' | 'artist'; trackId: string };
type RepeatMode = 'off' | 'all' | 'one';
type RemoteQueue = { tracks: RemoteTrack[]; selectedId: string; repeatMode: RepeatMode };
const nextRepeat = (mode: RepeatMode): RepeatMode => mode === 'off' ? 'all' : mode === 'all' ? 'one' : 'off';

// Keep the played prefix and current track stable; only mix upcoming tracks.
function shuffleUpcoming<T>(rows: T[], selected: number): T[] {
  const result = [...rows];
  const start = Math.max(0, selected + 1);
  for (let i = result.length - 1; i > start; i--) {
    const j = start + Math.floor(Math.random() * (i - start + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function remoteNext(queue: RemoteQueue | undefined, delta: number, automatic = false): RemoteTrack | undefined {
  if (!queue) return;
  const index = queue.tracks.findIndex((t) => t.id === queue.selectedId);
  if (index < 0) return;
  if (automatic && queue.repeatMode === 'one') return queue.tracks[index];
  const n = index + delta;
  return queue.repeatMode === 'all' ? queue.tracks[(n + queue.tracks.length) % queue.tracks.length] : queue.tracks[n];
}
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
export type AudioStatus = {
  attempt: number;
  phase: 'idle' | 'playing' | 'paused' | 'ended';
  position: number;
  duration: number | null;
  volume: number;
};
type AudioAction =
  | { type: 'play'; path: string }
  | { type: 'pause' | 'resume' | 'stop' | 'status' }
  | { type: 'seek'; seconds: number };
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
  const [station, setStation] = useState<RadioMode>({ kind: 'personal' });
  const [loadingRadio, setLoadingRadio] = useState(false);
  const loading = useRef(false);
  const [queue, setQueue] = useState<QueueState>({ tracks: [], selectedId: null, repeatMode: 'off' });
  const [queueAttempt, setQueueAttempt] = useState<number>();
  const [remoteQueue, setRemoteQueue] = useState<RemoteQueue>();
  const [waveHistory, setWaveHistory] = useState<RemoteTrack[]>([]);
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
  const volume = useVolume(audio.volume, setError);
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
      const result = await invoke<AudioStatus>('audio_command', { action });
      setAudio(result);
      if (action.type === 'play') {
        setRemoteQueue(undefined);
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

  // Keep at most one replacement. Drain the cancellation IPC before the
  // next load so a late cancellation cannot invalidate the new source.
  type Switch = () => Promise<void>;
  const switchingNow = useRef(false);
  const [switching, setSwitching] = useState(false);
  const replacement = useRef<Switch | undefined>(undefined);
  const cancel = useRef<Promise<void> | undefined>(undefined);
  async function switchTo(work: Switch) {
    if (external || loading.current) return;
    if (switchingNow.current) {
      replacement.current = work;
      cancel.current ??= invoke<void>('cancel_pending_play').catch(() => {});
      return;
    }
    if (control.current) return;
    control.current = switchingNow.current = true;
    setAudioBusy(true);
    setSwitching(true);
    try {
      let next: Switch | undefined = work;
      while (next) {
        replacement.current = undefined;
        revision.current++;
        setError('');
        try {
          await next();
        } catch (e) {
          if (!replacement.current) setError(message(e));
        }
        if (cancel.current) await cancel.current;
        cancel.current = undefined;
        next = replacement.current;
      }
    } finally {
      control.current = switchingNow.current = false;
      setSwitching(false);
      setAudioBusy(false);
    }
  }

  function playRemote(track: RemoteTrack, list?: RemoteTrack[], repeat: RepeatMode = 'off') {
    // Limit only the in-memory list, not the catalogue. Keep the requested item
    // even when a caller supplies a list that does not contain it.
    const distinct = new Map((list ?? [track]).map((t) => [t.id, t]));
    if (!distinct.has(track.id)) distinct.set(track.id, track);
    const rows = [...distinct.values()];
    return switchTo(async () => {
      const result = await invoke<AudioStatus>('yandex_play_track', { trackId: track.id });
      setAudio(result);
      setQueueAttempt(undefined);
      setCurrent(undefined);
      setRemote(track);
      setWaveRun(undefined);
      setRemoteQueue({ tracks: rows, selectedId: track.id, repeatMode: repeat });
    });
  }
  function playRemoteNext(delta: number, automatic = false) {
    const next = remoteNext(remoteQueue, delta, automatic);
    if (next && remoteQueue) void playRemote(next, remoteQueue.tracks, remoteQueue.repeatMode);
  }
  function editRemoteQueue(shuffle: boolean) {
    if (control.current || external || loading.current) return;
    setRemoteQueue((q) => {
      if (!q) return q;
      return shuffle
        ? { ...q, tracks: shuffleUpcoming(q.tracks, q.tracks.findIndex((t) => t.id === q.selectedId)) }
        : { ...q, repeatMode: nextRepeat(q.repeatMode) };
    });
  }
  function replayWaveHistory() {
    // A replay is deliberately ordinary playback, not a new radio recommendation.
    const previous = waveHistory[waveHistory.length - (remote?.id === waveHistory.at(-1)?.id ? 2 : 1)];
    if (!previous) return;
    const history = waveHistory;
    void playRemote(previous, history);
    notify('Повтор из истории. Мою волну можно продолжить на главной.');
  }

  function acceptWave(result: WaveNext) {
    setRemoteQueue(undefined);
    setQueueAttempt(undefined);
    setAudio(result.audio);
    if (result.source === 'yandex') setWaveHistory((old) => [...old, result.track].slice(-100));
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
      // A failed skip can have stopped the device and consumed a recommendation.
      await Promise.allSettled([
        invoke<AudioStatus>('audio_command', { action: { type: 'status' } }).then(setAudio),
        invoke<RemoteTrack[]>('yandex_wave_pending', { generation }).then((page) =>
          setRadio((old) => (old?.generation === generation ? { ...old, tracks: page } : old))
        ),
      ]);
    } finally {
      control.current = false;
      setAudioBusy(false);
    }
  }

  function playQueue(track: LibraryTrack, list?: LibraryTrack[]) {
    return switchTo(async () => {
      const result =
        track.sourceKind === 'local'
          ? await invoke<AudioStatus>('audio_command', { action: { type: 'play', path: track.sourceId } })
          : await invoke<AudioStatus>('yandex_play_track', { trackId: track.sourceId });
      setAudio(result);
      setRemoteQueue(undefined);
      setQueueAttempt(undefined);
      setWaveRun(undefined);
      if (track.sourceKind === 'local') {
        setCurrent(track.sourceId);
        setRemote(undefined);
      } else {
        setCurrent(undefined);
        setRemote({ id: track.sourceId, title: track.title, artists: track.artists });
      }
      // A failed decode/download must leave the previous queue intact.
      queueRevision.current++;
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
      queueRevision.current++;
      setQueueAttempt(result.attempt);
    });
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
        const tracks = shuffleUpcoming(queue.tracks, queue.tracks.findIndex((t) => t.id === queue.selectedId));
        setQueue(
          await invoke<QueueState>('queue_replace', {
            ids: tracks.map((t) => t.id),
            selected: queue.selectedId,
            repeat: queue.repeatMode,
          })
        );
      } else {
        const repeat = nextRepeat(queue.repeatMode);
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

  useProgress(
    !external && audio.phase === 'playing' && (current || remote) ? audio.attempt : undefined,
    revision,
    (result) => {
      if (control.current || loading.current || result.attempt !== audio.attempt || audio.phase !== 'playing')
        return;
      const before = revision.current;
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
              if (before === revision.current) notify('Обратная связь Яндексу не подтверждена.');
            })
            .finally(() => {
              feedbackPending.current = false;
            });
        }
      }
      if (result.phase === 'ended' && result.attempt !== handledEnd.current) {
        handledEnd.current = result.attempt;
        const next = current ? files[files.indexOf(current) + 1] : undefined;
        if (waveRun && result.attempt === waveRun.attempt) void playWave(waveRun.generation, waveRun.attempt);
        else if (queueAttempt === result.attempt) {
          const track = queueNext(1, true);
          if (track) void playQueue(track);
        } else if (remoteQueue) playRemoteNext(1, true);
        else if (next) void audioAction({ type: 'play', path: next });
      }
    }
  );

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
    if (action === 'stop' && switchingNow.current) {
      void switchTo(async () => {
        setAudio(await invoke<AudioStatus>('audio_command', { action: { type: 'stop' } }));
        setQueueAttempt(undefined);
        setWaveRun(undefined);
      });
      return;
    }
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
      else if (remoteQueue) playRemoteNext(1);
      else step(1);
      return;
    }
    if (action === 'previous') {
      if (waveRun) replayWaveHistory();
      else if (remoteQueue) playRemoteNext(-1);
      else step(-1);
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
    if (remote) void playRemote(remote, remoteQueue?.tracks, remoteQueue?.repeatMode);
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

  async function loadRadio(action: 'start' | 'listen' | 'more', mode?: RadioMode) {
    if (loading.current || control.current || external || (waveRun && action !== 'more' && !mode)) return;
    if (action === 'listen' && radio && !mode) {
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
        const data = await invoke<RadioPage>('yandex_wave_start', { mode: mode ?? null });
        setWaveRun(undefined);
        setWaveHistory([]);
        setStation(mode ?? { kind: 'personal' });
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
    setRemoteQueue(undefined);
    setWaveHistory([]);
    setStation({ kind: 'personal' });
    setWaveRun(undefined);
    if (remote) {
      setRemote(undefined);
      setQueueAttempt(undefined);
      revision.current++;
      setAudio((a) => ({ ...a, position: 0, duration: null, phase: 'idle' }));
    }
  }
  const canPrevious = waveRun
    ? waveHistory.length > (remote?.id === waveHistory.at(-1)?.id ? 1 : 0)
    : remoteQueue ? !!remoteNext(remoteQueue, -1)
    : queueAttempt !== undefined ? !!queueNext(-1) : !!current && files.indexOf(current) > 0;
  const canNext = !!waveRun ||
    (remoteQueue ? !!remoteNext(remoteQueue, 1)
      : queueAttempt !== undefined ? !!queueNext(1) : !!current && files.indexOf(current) < files.length - 1);
  const selected = queue.tracks.find((t) => t.id === queue.selectedId) ?? queue.tracks[0];
  const currentTrack =
    queueAttempt !== undefined &&
    selected &&
    (selected.sourceKind === 'local' ? selected.sourceId === current : selected.sourceId === remote?.id)
      ? selected
      : (remote ?? local);
  return {
    audio: { ...audio, volume: volume.position },
    volume,
    audioAction,
    playQueue,
    playRemote,
    queue,
    queueAttempt,
    editQueue,
    remoteQueue,
    editRemoteQueue,
    waveHistory,
    selected,
    transport,
    radio,
    station,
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
    switching,
    canSwitch: !external && !loadingRadio && (!audioBusy || switching),
    playing: audio.phase === 'playing',
    canPlay: !!(remote || current || selected),
  };
}
export type Playback = ReturnType<typeof usePlayback>;
