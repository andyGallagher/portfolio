/**
 * Shape of public/out/tracks.json, as written by the analysis step.
 * A copy of the types in the analysis package (which lives outside this
 * post), so keep the two in step.
 */

export type TrackLoop = {
    /** Path relative to the out dir. */
    src: string;
    /** Loop region inside the file, in seconds. The file carries wrapped
     * padding either side of this region so the seam is continuous. */
    start: number;
    end: number;
    /** end - start: the length of the source loop at its native tempo. */
    duration: number;
};

export type TrackDiscogs = {
    url: string;
    releaseId: number;
    masterId: number | null;
    releaseTitle: string;
    label: string | null;
    catno: string | null;
    country: string | null;
    format: string | null;
};

export type Track = {
    slug: string;
    title: string;
    artist: string;
    year: number | null;
    /** Never had a release of its own; shown in place of a year. */
    unreleased: boolean;
    /** Native tempo of the loop. */
    bpm: number;
    bars: number;
    beats: number;
    /** Playback rate that lands the loop on targetBpm (vinyl-style pitch). */
    rate: number;
    /** The same thing as a pitch fader reading, e.g. -6.3 (%). */
    pitchPercent: number;
    /** Integrated loudness of the loop as supplied. */
    lufs: number;
    truePeakDb: number;
    /** Gain that lands the loop on targetLufs. */
    gainDb: number;
    /** Path relative to the out dir. */
    image: string;
    loop: TrackLoop;
    discogs: TrackDiscogs | null;
};

export type TrackData = {
    targetBpm: number;
    targetLufs: number;
    tracks: Track[];
};
