import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { TrackData } from "./types.ts";
import { App } from "./App.tsx";
import { LoopEngine } from "./engine.ts";
import "./styles.css";

// Everything the pre-build step (`pnpm analyze`) wrote lives under out/.
const outUrl = `${import.meta.env.BASE_URL}out/`;

const res = await fetch(`${outUrl}tracks.json`);
if (!res.ok) throw new Error("out/tracks.json is missing — run `pnpm analyze`");
const data = (await res.json()) as TrackData;

// The covers are laid out in a different order on every load.
for (let i = data.tracks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [data.tracks[i], data.tracks[j]] = [data.tracks[j], data.tracks[i]];
}

const engine = new LoopEngine(data, outUrl);
engine.preload();

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
    <StrictMode>
        <App data={data} engine={engine} outUrl={outUrl} />
    </StrictMode>,
);
