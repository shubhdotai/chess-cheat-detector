# Chess Cheat Detector

A single-page app that analyzes a Lichess game (by URL, ID, or pasted PGN) and shows:
a replayable board that tints each move by how strongly it points to engine use (with an
arrow for the engine's preferred move when they differ), per-side cheating-likelihood
scores, and a move list with per-move time. Stockfish runs entirely in the browser via
WebAssembly.

> The board uses `react-chessboard` pinned to v4 (prop-based API). v5 moved to a different
> `options`-object API; if you upgrade, the props in `src/GameReview.tsx` need migrating.

## Setup

```bash
npm install
```

### Add the Stockfish engine

The engine isn't bundled in this repo. Download the two ~7 MB lite-single files
(single-threaded, no special headers needed) straight from the Stockfish.js release:

```bash
mkdir -p public/stockfish && cd public/stockfish
curl -LO https://github.com/nmrugg/stockfish.js/releases/download/v18.0.0/stockfish-18-lite-single.js
curl -LO https://github.com/nmrugg/stockfish.js/releases/download/v18.0.0/stockfish-18-lite-single.wasm
cd ../..
```

`ENGINE_PATH` in `src/App.tsx` already points at `/stockfish/stockfish-18-lite-single.js`.
Keep the `.js` and `.wasm` together — the loader fetches the `.wasm` sibling by URL.

> Note: `npm install stockfish` also works but pulls ~251 MB (it bundles every flavor).
> If you go that route, the files live in the package **root**, not `src/`:
> `cp node_modules/stockfish/stockfish-18-lite-single.* public/stockfish/`

## Run

```bash
npm run dev      # local dev server
npm run build    # production build -> dist/
```

## Deploy to Vercel

Push to a Git repo and import it on Vercel — it auto-detects Vite (build `npm run build`,
output `dist`). The `public/` folder (including the engine files) is served as static
assets. No environment variables or serverless functions needed.

### Optional: faster multithreaded engine

The lite-single build is single-threaded. For speed, use a multithreaded build
(`stockfish-18-lite.js`) and serve these headers (add `vercel.json`) to enable
SharedArrayBuffer:

```json
{
  "headers": [{
    "source": "/(.*)",
    "headers": [
      { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
      { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" }
    ]
  }]
}
```

Then add `engine.send('setoption name Threads value N')` in `engine.ts`.

## Tuning

- `DEPTH` in `src/App.tsx` — 16 by default for browser speed; set to 18 to match the
  reference Python calibration. Note each move runs two searches (before + after), so
  depth 18 on a long game can take several minutes single-threaded.
- Scoring knobs live at the top of `src/score.ts`.

## Note

The score is a heuristic, not proof — see the in-app disclaimer.
