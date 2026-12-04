import type { Track, TrackData } from "./types.ts";

/**
 * Plays one loop at a time, all at the same tempo and loudness.
 *
 * - Tempo: plain varispeed. Each loop plays at (current bpm / its native
 *   bpm), so pitch moves with speed like a turntable. The tempo can be
 *   changed while a loop plays.
 * - Changing track: the pressed track is queued, and comes in from its top
 *   at the moment the playing loop reaches its end. Both loops are at the
 *   same tempo, so the beat carries straight through the change.
 * - Random: turning it on shuffles every track into a cycle. Each loop
 *   plays through twice and hands over to the next in the cycle, so nothing
 *   repeats until everything has played; then a fresh cycle is shuffled.
 * - The cut: the encoded files carry a little of the loop's own tail before
 *   its start. The incoming loop is started that far early and crossfaded
 *   up over it, so it is at full level by its first beat (the kick isn't
 *   softened) and neither side is chopped mid-waveform (which is what
 *   clicks).
 */

/** Length of the crossfade into a loop's first beat, and of a stop. */
const FADE_SECONDS = 0.008;
/** How far ahead of "now" audio is scheduled, so it lands on the audio
 * thread's clock rather than whenever the main thread got round to it. */
const LOOKAHEAD_SECONDS = 0.01;
/** A queued change is handed to the audio clock this long before the loop
 * ends. Until then it is only state, so it can be changed or cancelled. */
const COMMIT_SECONDS = 0.12;

const CURVE_POINTS = 64;
const fadeIn = Float32Array.from({ length: CURVE_POINTS }, (_, i) =>
    Math.sin((i / (CURVE_POINTS - 1)) * (Math.PI / 2)),
);
const fadeOut = Float32Array.from(fadeIn).reverse();

/** How many times a loop plays before random moves on. */
const RANDOM_PASSES = 2;

const dbToGain = (db: number) => 10 ** (db / 20);

const shuffle = <T>(items: T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
};

type Voice = {
    track: Track;
    source: AudioBufferSourceNode;
    fade: GainNode;
    /** Context time of the loop's first beat — or, after a tempo change,
     * of the start of the pass that was playing when it changed. */
    downbeat: number;
    /** Whole passes of the loop played before `downbeat`. */
    passes: number;
    /** Length of one pass of the loop as played, in seconds. */
    period: number;
};

export type EngineState = {
    /** Slug of the loop that is playing (or loading to play). */
    playing: string | null;
    /** Slug of the loop that will take over when the playing one ends. */
    queued: string | null;
    /** Whether a random next loop is cued behind each one that starts. */
    random: boolean;
};

export class LoopEngine {
    private readonly ctx = new AudioContext({ latencyHint: "interactive" });
    private readonly loading = new Map<string, Promise<AudioBuffer>>();
    private readonly buffers = new Map<string, AudioBuffer>();
    private readonly listeners = new Set<() => void>();
    private voice: Voice | null = null;
    private queued: Track | null = null;
    /** How many passes the playing loop must complete before the queued
     * track takes over. */
    private queuedAfter = 1;
    /** Random's running order: the tracks still to come in this cycle. */
    private cycle: Track[] = [];
    /** The track a start from silence is loading, until it sounds. */
    private starting: Track | null = null;
    /** The last track to play: what play resumes after a pause. */
    private last: Track | null = null;
    private bpm: number;
    private random = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    /** Bumped on every cold start/stop so a slow load can tell it was
     * superseded. */
    private request = 0;
    private state: EngineState = { playing: null, queued: null, random: false };

    constructor(
        private readonly data: TrackData,
        private readonly baseUrl: string,
    ) {
        this.bpm = data.targetBpm;
    }

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getState = () => this.state;

    /** Fetch and decode a loop. Safe to call before any user gesture. */
    load(track: Track): Promise<AudioBuffer> {
        const cached = this.loading.get(track.slug);
        if (cached) return cached;
        const loading = fetch(`${this.baseUrl}${track.loop.src}`)
            .then((res) => {
                if (!res.ok) throw new Error(`${res.status} ${track.loop.src}`);
                return res.arrayBuffer();
            })
            .then((bytes) => this.ctx.decodeAudioData(bytes))
            .then((buffer) => {
                this.buffers.set(track.slug, buffer);
                return buffer;
            });
        // Don't cache a failure: the next press should try again.
        loading.catch(() => this.loading.delete(track.slug));
        this.loading.set(track.slug, loading);
        return loading;
    }

    preload() {
        for (const track of this.data.tracks) void this.load(track).catch(() => {});
    }

    /**
     * A cover was pressed. Choosing a track by hand turns random off; then:
     * - Nothing playing: start it.
     * - Another track: queue it for the end of the playing loop (replacing
     *   anything already queued).
     * - The queued track: take it back out of the queue.
     * - The playing track: drop the queue if there is one, otherwise stop.
     *
     * Rejects if the loop can't be loaded.
     */
    async press(track: Track) {
        const wasRandom = this.random;
        this.random = false;
        this.cycle = [];
        // The track random had lined up is now simply the one chosen: it
        // comes in at the next loop end like any other.
        if (wasRandom && track.slug === this.queued?.slug) {
            return this.setQueued(track);
        }
        if (!this.voice) {
            // Pressing the one that's still loading calls it off.
            if (track.slug === this.starting?.slug) return this.stop();
            return this.start(track);
        }
        if (track.slug === this.voice.track.slug) {
            if (this.queued) return this.setQueued(null);
            return this.stop();
        }
        if (track.slug === this.queued?.slug) return this.setQueued(null);
        this.setQueued(track);
        try {
            await this.load(track);
        } catch (error) {
            if (this.queued === track) this.setQueued(null);
            throw error;
        }
    }

    /**
     * The play/pause button. Pause stops the loop; play turns random on
     * (with a fresh cycle) and brings back the loop that was paused, or a
     * random one if nothing has played yet. Rejects if the loop can't be
     * loaded.
     */
    async toggle() {
        if (this.voice || this.starting) return this.stop();
        const { tracks } = this.data;
        const track =
            this.last ?? tracks[Math.floor(Math.random() * tracks.length)];
        this.random = true;
        this.beginCycle(track ?? null);
        if (track) return this.start(track);
        this.publish();
    }

    setRandom(random: boolean) {
        if (random === this.random) return;
        this.random = random;
        if (random) {
            this.beginCycle(this.voice?.track ?? this.starting);
            this.cueRandom();
        } else {
            // While random is on, whatever is cued is random's pick:
            // turning it off takes that back.
            this.cycle = [];
            this.setQueued(null);
        }
        this.publish();
    }

    /** Shuffle a cycle of every track. `first` — the one playing as random
     * comes on — counts as its opening track; the rest are still to come. */
    private beginCycle(first: Track | null) {
        this.cycle = shuffle(
            this.data.tracks.filter((t) => t.slug !== first?.slug),
        );
    }

    /** With random on and nothing cued, cue the next track of the cycle
     * behind the playing one, for when it has played through twice. */
    private cueRandom() {
        if (!this.random || !this.voice || this.queued) return;
        const current = this.voice.track;
        if (this.cycle.length === 0) {
            // Everything has played: shuffle a new cycle of every track,
            // not opening with the one that just closed the last.
            const cycle = shuffle(this.data.tracks);
            if (cycle.length > 1 && cycle[0].slug === current.slug) {
                [cycle[0], cycle[1]] = [cycle[1], cycle[0]];
            }
            this.cycle = cycle;
        }
        const next = this.cycle.shift();
        if (!next || next.slug === current.slug) return;
        this.setQueued(next, RANDOM_PASSES);
        // A pick that fails to load is dropped; the playing loop carries on.
        this.load(next).catch(() => {
            if (this.queued === next) this.setQueued(null);
        });
    }

    /** Change the tempo everything plays at, including what's playing now. */
    setBpm(bpm: number) {
        if (bpm === this.bpm) return;
        this.bpm = bpm;
        const { voice } = this;
        if (!voice) return;

        const at = this.ctx.currentTime;
        const rate = this.rateFor(voice.track);
        const period = voice.track.loop.duration / rate;
        // Keep the loop's place: move its downbeat so that, at the new
        // speed, it is as far through the loop as it is right now. (One
        // that hasn't reached its first beat yet still lands where it was
        // scheduled.)
        if (at > voice.downbeat) {
            const passes = (at - voice.downbeat) / voice.period;
            voice.passes += Math.floor(passes);
            voice.downbeat = at - (passes % 1) * period;
        }
        voice.period = period;
        voice.source.playbackRate.setValueAtTime(rate, at);
        // The loop now ends at a different time.
        this.arm();
    }

    stop() {
        this.request++;
        this.starting = null;
        this.queued = null;
        clearTimeout(this.timer);
        const { voice } = this;
        this.voice = null;
        if (voice) {
            // It may have been cut before its fade-in was done; clear that
            // and hold the level so the fade-out has somewhere to start.
            voice.fade.gain.cancelScheduledValues(0);
            voice.fade.gain.setValueAtTime(1, this.ctx.currentTime);
            this.fadeOutAt(voice, this.ctx.currentTime + LOOKAHEAD_SECONDS);
        }
        this.publish();
    }

    /** Start from silence. */
    private async start(track: Track) {
        const request = ++this.request;
        this.starting = track;
        this.publish();
        let buffer: AudioBuffer;
        try {
            [buffer] = await Promise.all([this.load(track), this.ctx.resume()]);
        } catch (error) {
            if (request === this.request) {
                this.starting = null;
                this.publish();
            }
            throw error;
        }
        if (request !== this.request) return;
        const downbeat = this.ctx.currentTime + LOOKAHEAD_SECONDS + FADE_SECONDS;
        this.starting = null;
        this.voice = this.createVoice(track, buffer, downbeat);
        this.publish();
        this.cueRandom();
    }

    /** Queue `track` to take over once the playing loop has completed
     * `after` passes (or at its next end, if it already has). */
    private setQueued(track: Track | null, after = 1) {
        this.queued = track;
        this.queuedAfter = after;
        this.publish();
        this.arm();
    }

    /** Wake up shortly before the loop end the queued track comes in on. */
    private arm() {
        clearTimeout(this.timer);
        if (!this.voice || !this.queued) return;
        const wait = this.nextLoopEnd() - this.ctx.currentTime - COMMIT_SECONDS;
        this.timer = setTimeout(this.commit, Math.max(0, wait * 1000));
    }

    /** Hand the queued change to the audio clock. */
    private commit = () => {
        const { voice, queued } = this;
        if (!voice || !queued) return;
        const buffer = this.buffers.get(queued.slug);
        if (!buffer) {
            // Still loading: try again at whichever loop end follows it.
            this.load(queued).then(
                () => this.arm(),
                () => {},
            );
            return;
        }
        const end = this.nextLoopEnd();
        // The timer fired early, or late enough (a throttled background
        // tab) that the end it was for has gone by. Wait for this one.
        if (end - this.ctx.currentTime > COMMIT_SECONDS * 2) return this.arm();

        this.fadeOutAt(voice, end - FADE_SECONDS);
        this.voice = this.createVoice(queued, buffer, end);
        this.queued = null;
        this.publish();
        this.cueRandom();
    };

    /** The loop end the queued track comes in on: the first one that is
     * still far enough off to schedule a crossfade into, and by which the
     * playing loop has completed the passes asked of it. */
    private nextLoopEnd(): number {
        const { downbeat, period, passes: done } = this.voice as Voice;
        const earliest = this.ctx.currentTime + LOOKAHEAD_SECONDS + FADE_SECONDS;
        const passes = Math.max(
            1,
            this.queuedAfter - done,
            Math.ceil((earliest - downbeat) / period),
        );
        return downbeat + passes * period;
    }

    private rateFor(track: Track) {
        return this.bpm / track.bpm;
    }

    /** A looping voice whose first beat lands on `downbeat`, faded up over
     * the lead-in before it. */
    private createVoice(track: Track, buffer: AudioBuffer, downbeat: number): Voice {
        const { ctx } = this;
        const rate = this.rateFor(track);
        this.last = track;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;
        source.loop = true;
        source.loopStart = track.loop.start;
        source.loopEnd = track.loop.end;

        const level = ctx.createGain();
        level.gain.value = dbToGain(track.gainDb);
        const fade = ctx.createGain();
        fade.gain.value = 0;
        fade.gain.setValueCurveAtTime(fadeIn, downbeat - FADE_SECONDS, FADE_SECONDS);

        source.connect(level).connect(fade).connect(ctx.destination);
        // FADE_SECONDS of output is FADE_SECONDS * rate of the file.
        const leadIn = Math.min(FADE_SECONDS * rate, track.loop.start);
        source.start(downbeat - FADE_SECONDS, track.loop.start - leadIn);

        return {
            track,
            source,
            fade,
            downbeat,
            passes: 0,
            period: track.loop.duration / rate,
        };
    }

    private fadeOutAt(voice: Voice, at: number) {
        voice.fade.gain.setValueCurveAtTime(fadeOut, at, FADE_SECONDS);
        voice.source.stop(at + FADE_SECONDS + 0.005);
        voice.source.onended = () => voice.fade.disconnect();
    }

    private publish() {
        this.state = {
            playing: (this.voice?.track ?? this.starting)?.slug ?? null,
            queued: this.queued?.slug ?? null,
            random: this.random,
        };
        for (const listener of this.listeners) listener();
    }
}
