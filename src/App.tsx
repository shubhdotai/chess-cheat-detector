import { useState } from 'react';
import { Chess } from 'chess.js';
import { Engine } from './engine';
import { scorePlayer, band, evidenceWeight, type MoveRec, type PlayerScore } from './score';
import GameReview, { type Ply, type Suspicion } from './GameReview';

// Stockfish lite-single build, served from /public. See README.
const ENGINE_PATH = '/stockfish/stockfish-18-lite-single.js';
const DEPTH = 16;             // reference Python uses 18; lower = faster in-browser
const SKIP_OPENING_PLIES = 8; // ignore book moves

// move-classification thresholds (mirror the Python analyze() stage)
const FORCED_LEGAL_MAX = 2;
const ONLY_MOVE_GAP_CP = 450;
const WON_POSITION_CP = 800;
const TRIVIAL_WIN_CP = 1200;
const NEAR_BEST_CP = 25;
const GOOD_MOVE_CP = 60;
const STREAK_HIGHLIGHT = 3;   // run length of meaningful matches that turns red

interface Result {
  white: PlayerScore | null;
  black: PlayerScore | null;
  names: { white: string; black: string };
  startFen: string;
  plies: Ply[];
}

const clkToSeconds = (s: string) =>
  s.split(':').map(Number).reduce((acc, v) => acc * 60 + v, 0);

const pct = (x: number | null) => (x === null ? 'n/a' : `${(100 * x).toFixed(0)}%`);

async function fetchPgn(input: string): Promise<string> {
  const t = input.trim();
  if (t.includes('\n') || t.startsWith('[')) return t; // pasted PGN
  const m = t.match(/lichess\.org\/(\w+)/);
  const id = (m ? m[1] : t).slice(0, 8);
  const res = await fetch(`https://lichess.org/game/export/${id}?clocks=true`);
  if (!res.ok) throw new Error(`Lichess fetch failed (${res.status})`);
  return res.text();
}

export default function App() {
  const [input, setInput] = useState('');
  const [status, setStatus] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  async function analyze() {
    setStatus('busy');
    setError('');
    setResult(null);
    try {
      const pgn = await fetchPgn(input);
      const chess = new Chess();
      chess.loadPgn(pgn);
      const headers = chess.header();
      const tc = (headers['TimeControl'] || '').match(/(\d+)\+(\d+)/);
      const base = tc ? parseInt(tc[1], 10) : null;
      const inc = tc ? parseInt(tc[2], 10) : 0;

      const moves = chess.history({ verbose: true });
      const startFen = moves.length ? moves[0].before : new Chess().fen();
      const clks = [...pgn.matchAll(/\[%clk\s+([\d:.]+)\]/g)].map((m) => clkToSeconds(m[1]));
      setProgress({ done: 0, total: moves.length });

      const engine = new Engine(ENGINE_PATH);
      await engine.init();

      const recs: MoveRec[] = [];
      const plies: Ply[] = [];
      const prev: Record<'w' | 'b', number | null> = { w: base, b: base };

      for (let ply = 0; ply < moves.length; ply++) {
        const mv = moves[ply];
        const color = mv.color as 'w' | 'b';
        const clock = ply < clks.length ? clks[ply] : null;

        let time: number | null = null;
        if (base !== null && clock !== null && prev[color] !== null) {
          time = Math.max(0, (prev[color] as number) - clock + inc);
        }

        let matched = false;
        let cpl: number | null = null;
        let bestSan: string | null = null;
        let bestUci: string | null = null;
        let suspicion: Suspicion = 'none';
        const analyzed = ply >= SKIP_OPENING_PLIES;

        if (analyzed) {
          const board = new Chess(mv.before);
          const legal = board.moves().length;

          const evB = await engine.analyse(mv.before, DEPTH);
          const evA = await engine.analyse(mv.after, DEPTH);
          const before = evB.bestScore;
          const second = evB.secondScore;
          const afterCp = -evA.bestScore; // flip from opponent POV to mover POV

          const played = (mv.lan || mv.from + mv.to + (mv.promotion || '')).toLowerCase();
          matched = evB.best.toLowerCase() === played;
          bestUci = evB.best || null;
          const sharpness = Math.abs(before - second);
          cpl = Math.max(0, before - afterCp);

          if (!matched && bestUci) {
            try {
              const m = new Chess(mv.before).move({
                from: bestUci.slice(0, 2),
                to: bestUci.slice(2, 4),
                promotion: (bestUci.slice(4, 5) || undefined) as never,
              });
              bestSan = m?.san ?? null;
            } catch { /* engine line not legal here; ignore */ }
          }

          const forced =
            legal <= FORCED_LEGAL_MAX ||
            sharpness >= ONLY_MOVE_GAP_CP ||
            (sharpness >= 250 && before >= WON_POSITION_CP);
          const clearlyWinning = before >= WON_POSITION_CP || afterCp >= TRIVIAL_WIN_CP;

          const rec: MoveRec = {
            color, matched,
            nearBest: matched || cpl <= NEAR_BEST_CP,
            good: cpl <= GOOD_MOVE_CP,
            cpl, time,
            evalBefore: before, evalAfter: afterCp,
            sharpness, legal, forced, clearlyWinning,
          };
          recs.push(rec);

          const weight = evidenceWeight(rec);
          suspicion = !matched ? 'none' : weight < 0.6 ? 'discounted' : 'flag';
        }

        plies.push({
          ply: ply + 1, moveNo: Math.floor(ply / 2) + 1, color, san: mv.san,
          from: mv.from, to: mv.to, fen: mv.after, clock, time,
          analyzed, matched, cpl, bestSan, bestUci, suspicion,
        });

        if (clock !== null) prev[color] = clock;
        setProgress({ done: ply + 1, total: moves.length });
      }
      engine.quit();

      elevateStreaks(plies);

      const white = recs.filter((r) => r.color === 'w');
      const black = recs.filter((r) => r.color === 'b');
      setResult({
        white: scorePlayer(white, black),
        black: scorePlayer(black, white),
        names: { white: headers['White'] || 'White', black: headers['Black'] || 'Black' },
        startFen, plies,
      });
      setStatus('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
  }

  return (
    <div className="app">
      <h1>Chess Cheat Detector</h1>
      <p className="disclaimer">
        ⚠️ This is a probabilistic estimate, not proof. The score is a heuristic and can be
        wrong — it is rating-blind and unreliable on short games. Never accuse anyone based on it;
        use Lichess's official report system instead.
      </p>

      <div className="controls">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Lichess game URL, game ID, or paste a PGN"
          spellCheck={false}
        />
        <button onClick={analyze} disabled={status === 'busy' || !input.trim()}>
          {status === 'busy' ? 'Analyzing…' : 'Analyze'}
        </button>
      </div>

      {status === 'busy' && progress.total > 0 && (
        <div className="progress">
          <div className="bar" style={{ width: `${(100 * progress.done) / progress.total}%` }} />
          <span>{progress.done} / {progress.total} moves</span>
        </div>
      )}
      {status === 'error' && <p className="error">{error}</p>}

      {result && (
        <>
          <div className="cards">
            <ScoreCard title={`White — ${result.names.white}`} s={result.white} />
            <ScoreCard title={`Black — ${result.names.black}`} s={result.black} />
          </div>
          <div className="legend">
            <span><i style={{ background: 'rgba(247,211,91,0.7)' }} />last move</span>
            <span><i style={{ background: 'rgba(91,141,239,0.8)' }} />engine match (low signal)</span>
            <span><i style={{ background: 'rgba(224,129,58,0.85)' }} />engine top move (notable)</span>
            <span><i style={{ background: 'rgba(229,72,77,0.9)' }} />engine streak (strong)</span>
            <span><svg width="20" height="10"><line x1="0" y1="5" x2="18" y2="5" stroke="#2bb673" strokeWidth="3" markerEnd="" /></svg>engine's preferred move</span>
          </div>
          <GameReview startFen={result.startFen} plies={result.plies} />
        </>
      )}
    </div>
  );
}

// Turn runs of >= STREAK_HIGHLIGHT consecutive meaningful matches (per color) red.
function elevateStreaks(plies: Ply[]) {
  for (const color of ['w', 'b'] as const) {
    const seq = plies.filter((p) => p.color === color && p.analyzed);
    let run: Ply[] = [];
    const flush = () => {
      if (run.length >= STREAK_HIGHLIGHT) run.forEach((p) => (p.suspicion = 'streak'));
      run = [];
    };
    for (const p of seq) {
      if (p.suspicion === 'flag') run.push(p);
      else flush();
    }
    flush();
  }
}

const barColor = (v: number) =>
  v >= 0.7 ? '#e5484d' : v >= 0.45 ? '#e0813a' : v >= 0.25 ? '#d6a514' : '#5b8def';

function Signal({ label, sub, value }: { label: string; sub: string; value: number }) {
  return (
    <div className="sig">
      <div className="sig-top">
        <span>{label}</span>
        <span className="v">{Math.round(value * 100)}%</span>
      </div>
      <div className="sig-bar">
        <div style={{ width: `${Math.round(value * 100)}%`, background: barColor(value) }} />
      </div>
      <div className="sig-sub">{sub}</div>
    </div>
  );
}

function ScoreCard({ title, s }: { title: string; s: PlayerScore | null }) {
  if (!s) return <div className="card"><h2>{title}</h2><p>Not enough moves.</p></div>;
  const b = band(s.likelihood);

  const primary = Math.max(s.sMatch, s.sStreak);
  const fromStreak = s.sStreak >= s.sMatch;
  const qBonus = (1 - primary) * 0.10 * s.sQuality;        // points (0..1) added by move quality
  const sampleAdj = s.base - (primary + qBonus);           // negative only when low-sample
  const lowSample = s.nMeaningful < 8 && Math.abs(sampleAdj) > 0.005;

  return (
    <div className={`card ${b.toLowerCase()}`}>
      <h2>{title}</h2>
      <div className="score">{s.likelihood.toFixed(0)}%</div>
      <div className="bandtag">{b}</div>

      <div className="calc">
        <div className="calc-title">How this score is built</div>

        <Signal
          label="Engine-match signal"
          sub={`${pct(s.weightedMatchRate)} of moves matched the engine`}
          value={s.sMatch}
        />
        <Signal
          label="Engine-streak signal"
          sub={`${s.streak} engine-best moves in a row`}
          value={s.sStreak}
        />

        <div className="calc-line strong">
          <span>Stronger of the two {fromStreak ? '(streak)' : '(match)'}</span>
          <span className="v">{Math.round(primary * 100)}%</span>
        </div>
        <div className="calc-line add">
          <span>+ move quality <i>ACPL {s.acpl === null ? 'n/a' : s.acpl.toFixed(1)}</i></span>
          <span className="v">+{(qBonus * 100).toFixed(1)}%</span>
        </div>
        {lowSample && (
          <div className="calc-line minus">
            <span>− low-sample caution <i>{s.nMeaningful} moves</i></span>
            <span className="v">{(sampleAdj * 100).toFixed(1)}%</span>
          </div>
        )}
        <div className="calc-line add">
          <span>+ timing boost <i>{s.cv === null ? 'no clocks' : `CV ${s.cv.toFixed(2)}`}</i></span>
          <span className="v">+{s.timingBoost.toFixed(1)}%</span>
        </div>
        <div className="calc-line total">
          <span>Final likelihood</span>
          <span className="v">≈ {s.likelihood.toFixed(0)}%</span>
        </div>
      </div>

      {lowSample && <p className="warn">⚠ low sample ({s.nMeaningful} meaningful moves) — unreliable</p>}

      <details className="raw">
        <summary>Raw metrics</summary>
        <ul>
          <li>Engine match: {s.matched}/{s.n} ({pct(s.matchRate)}) · weighted {pct(s.weightedMatchRate)}</li>
          <li>Meaningful: {s.nMeaningful} moves · match {pct(s.meaningfulMatchRate)} · near-best {pct(s.nearBestRate)}</li>
          <li>Accuracy: {s.acpl === null ? 'n/a' : `ACPL ${s.acpl.toFixed(1)}`}</li>
          <li>Longest streak: {s.streak} meaningful ({s.rawStreak} raw)</li>
          <li>Timing: {s.cv === null ? 'no clock data' :
            `mean ${s.meanTime?.toFixed(1)}s · CV ${s.cv.toFixed(2)} · corr ${s.corr === null ? 'n/a' : s.corr.toFixed(2)}`}</li>
        </ul>
      </details>
    </div>
  );
}
