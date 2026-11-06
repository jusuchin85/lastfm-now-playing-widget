export interface Track {
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly url: string | null;
  readonly artworkDataUrl?: string | null;
}

export interface PlayedTrack extends Track {
  readonly playedAt: string;
}

export interface Snapshot {
  readonly user: string;
  readonly nowPlaying: Track | null;
  readonly recentTracks: readonly PlayedTrack[];
  readonly fetchedAt: string;
  readonly freshUntil: string;
  readonly expiresAt: string;
  readonly cacheable: boolean;
}

interface WidgetDetails {
  readonly user: string;
  readonly profileUrl: string;
  readonly requestedCount: number;
  readonly recentTracks: readonly PlayedTrack[];
  readonly fetchedAt: string;
  readonly freshUntil: string;
  readonly expiresAt: string;
  readonly warning: string | null;
}

export type WidgetData = WidgetDetails &
  (
    | {
        readonly state: "playing";
        readonly nowPlaying: Track;
        readonly lastSeenPlaying: null;
      }
    | {
        readonly state: "idle" | "empty";
        readonly nowPlaying: null;
        readonly lastSeenPlaying: null;
      }
    | {
        readonly state: "stale";
        readonly nowPlaying: null;
        readonly lastSeenPlaying: Track | null;
      }
  );
