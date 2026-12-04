import {
    type CSSProperties,
    type KeyboardEvent,
    useState,
    useSyncExternalStore,
} from "react";
import type { LoopEngine } from "./engine.ts";
import type { Track, TrackData } from "./types.ts";

const MIN_BPM = 110;
const MAX_BPM = 137;

type Props = { data: TrackData; engine: LoopEngine; outUrl: string };

export const App = ({ data, engine, outUrl }: Props) => {
    const { playing, queued, random } = useSyncExternalStore(
        engine.subscribe,
        engine.getState,
    );
    const [bpm, setBpm] = useState(data.targetBpm);
    const [failed, setFailed] = useState(false);

    const attempt = (action: Promise<void>) => {
        setFailed(false);
        action.catch(() => setFailed(true));
    };

    const changeBpm = (next: number) => {
        const clamped = Math.min(MAX_BPM, Math.max(MIN_BPM, next));
        setBpm(clamped);
        engine.setBpm(clamped);
    };

    // The field shows the tempo but can't be typed into; it moves a beat at
    // a time from the buttons or the arrow keys.
    const onBpmKey = (event: KeyboardEvent) => {
        const next = (() => {
            if (event.key === "ArrowUp") return bpm + 1;
            if (event.key === "ArrowDown") return bpm - 1;
            if (event.key === "Home") return MIN_BPM;
            if (event.key === "End") return MAX_BPM;
            return null;
        })();
        if (next === null) return;
        event.preventDefault();
        changeBpm(next);
    };

    const creditOf = (track: Track) => {
        if (track.unreleased) return `${track.artist} (Unreleased)`;
        if (track.year === null) return track.artist;
        return `${track.artist} (${track.year})`;
    };

    const labelOf = (track: Track) => {
        const label = `${track.title}, ${creditOf(track)}`;
        return track.slug === queued ? `${label} (cued)` : label;
    };

    const statusOf = (track: Track) => {
        if (track.slug === playing) return "playing";
        if (track.slug === queued) return "cued";
        return undefined;
    };

    return (
        // One beat at the current tempo; the cued border blinks to it.
        <div style={{ "--beat": `${60 / bpm}s` } as CSSProperties}>
            <div className="controls">
                <button
                    type="button"
                    className="play"
                    onClick={() => attempt(engine.toggle())}
                >
                    {playing === null ? "Play" : "Pause"}
                </button>
                <div className="bpm">
                    <label htmlFor="bpm">BPM</label>
                    <button
                        type="button"
                        aria-label="Slower"
                        disabled={bpm <= MIN_BPM}
                        onClick={() => changeBpm(bpm - 1)}
                    >
                        &minus;
                    </button>
                    <input
                        id="bpm"
                        type="text"
                        role="spinbutton"
                        aria-valuemin={MIN_BPM}
                        aria-valuemax={MAX_BPM}
                        aria-valuenow={bpm}
                        inputMode="none"
                        readOnly
                        value={bpm}
                        onKeyDown={onBpmKey}
                    />
                    <button
                        type="button"
                        aria-label="Faster"
                        disabled={bpm >= MAX_BPM}
                        onClick={() => changeBpm(bpm + 1)}
                    >
                        +
                    </button>
                </div>
                <label className="random">
                    <input
                        type="checkbox"
                        checked={random}
                        onChange={(event) => engine.setRandom(event.target.checked)}
                    />
                    Random
                </label>
            </div>
            <ul className="grid">
                {data.tracks.map((track) => (
                    <li key={track.slug}>
                        <button
                            type="button"
                            className="cover"
                            data-status={statusOf(track)}
                            aria-pressed={track.slug === playing}
                            aria-label={labelOf(track)}
                            onClick={() => attempt(engine.press(track))}
                        >
                            <img
                                src={`${outUrl}${track.image}`}
                                width={192}
                                height={192}
                                alt=""
                                draggable={false}
                            />
                        </button>
                        {/* Shown while the cover is hovered or focused.
                            The button carries the same text as its label,
                            so this copy is hidden from screen readers. */}
                        <div className="card" aria-hidden="true">
                            <span className="title">{track.title}</span>
                            <span>{creditOf(track)}</span>
                        </div>
                    </li>
                ))}
            </ul>
            {failed && (
                <p className="error" role="alert">
                    Couldn’t load that one. Press it again to retry.
                </p>
            )}
        </div>
    );
};
