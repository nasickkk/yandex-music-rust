export type Page =
  | 'wave'
  | 'search'
  | 'library'
  | 'favorites'
  | 'playlists'
  | 'playlist'
  | 'remotePlaylist'
  | 'artist'
  | 'album'
  | 'queue'
  | 'settings'
  | 'account'
  | 'versions'
  | 'appearance'
  | 'visualizer'
  | 'sound';
export type Profile = {
  displayName: string | null;
  login: string | null;
  hasPlus: boolean;
  serviceAvailable: boolean;
};
export type LibraryTrack = {
  id: number;
  sourceKind: 'local' | 'yandex';
  sourceId: string;
  title: string;
  artists: string;
  favorite: boolean;
};
export type Playlist = { id: number; title: string; count: number };
export type RemotePlaylist = {
  coverUrl?: string | null;
  owner: string;
  kind: string;
  title: string;
  count: number | null;
};
export type ArtistRef = { id: string | null; name: string };
export type ArtistInfo = { id: string; name: string; coverUrl?: string | null };
export type AlbumInfo = { id: string; title: string; artists: string; coverUrl?: string | null };
export type RemoteTrack = {
  id: string;
  title: string;
  artists: string;
  artistRefs?: ArtistRef[];
  albumId?: string | null;
  albumTitle?: string | null;
  durationMs?: number | null;
  coverUrl?: string | null;
};
export type Track = LibraryTrack | RemoteTrack;
export type RadioPage = { generation: number; tracks: RemoteTrack[] };
export type Modal =
  | { type: 'create'; track?: Track }
  | { type: 'rename'; playlist: Playlist }
  | { type: 'delete'; playlist: Playlist }
  | { type: 'track'; track: Track; playlist?: number }
  | { type: 'add'; track: Track }
  | { type: 'remove'; track: LibraryTrack; playlist?: number }
  | { type: 'playlist-picker'; playlist: Playlist; members: LibraryTrack[] }
  | { type: 'import' | 'wave' | 'logout' };
export function isSaved(t: Track): t is LibraryTrack {
  return 'sourceId' in t;
}
export function yandexId(t: Track) {
  return isSaved(t) ? (t.sourceKind === 'yandex' ? t.sourceId : null) : t.id;
}
export function trackKey(t: Track) {
  return isSaved(t) ? t.sourceKind + ':' + t.sourceId : 'yandex:' + t.id;
}
export function clock(seconds: number) {
  const t = Math.max(0, Math.floor(seconds));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}
export function trackCount(n: number) {
  const tens = n % 100,
    unit = n % 10;
  return (
    n +
    ' ' +
    (tens >= 11 && tens <= 14 ? 'треков' : unit === 1 ? 'трек' : unit >= 2 && unit <= 4 ? 'трека' : 'треков')
  );
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
