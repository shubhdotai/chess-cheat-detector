import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Chessboard } from 'react-chessboard';

export type Suspicion = 'none' | 'discounted' | 'flag' | 'streak';

export interface Ply {
  ply: number;        // 1-based half-move index
  moveNo: number;     // full move number
  color: 'w' | 'b';
  san: string;
  from: string;
  to: string;
  fen: string;        // position AFTER this move
  clock: number | null;
  time: number | null;
  analyzed: boolean;
  matched: boolean;
  cpl: number | null;
  bestSan: string | null;  // engine's preferred move when it differs
  bestUci: string | null;
  suspicion: Suspicion;
}

const SUS = {
  none:       { color: 'rgba(247, 211, 91, 0.45)', label: '',                 tag: '' },
  discounted: { color: 'rgba(91, 141, 239, 0.45)', label: 'Engine match',     tag: 'low signal' },
  flag:       { color: 'rgba(224, 129, 58, 0.60)', label: 'Engine top move',  tag: 'notable' },
  streak:     { color: 'rgba(229, 72, 77, 0.65)',  label: 'Engine streak',    tag: 'strong' },
} as const;

const ARROW_COLOR = '#2bb673';

const fmtTime = (s: number | null) =>
  s === null ? '–' : s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${s.toFixed(1)}s`;

export default function GameReview({ startFen, plies }: { startFen: string; plies: Ply[] }) {
  const [idx, setIdx] = useState(0); // half-moves played (0 = start)
  const [playing, setPlaying] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [boardWidth, setBoardWidth] = useState(480);

  const total = plies.length;
  const clamp = useCallback((n: number) => Math.max(0, Math.min(total, n)), [total]);
  const go = useCallback((n: number) => setIdx(clamp(n)), [clamp]);

  // responsive board sizing
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoardWidth(Math.min(560, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // autoplay
  useEffect(() => {
    if (!playing) return;
    if (idx >= total) { setPlaying(false); return; }
    const t = setTimeout(() => setIdx((i) => clamp(i + 1)), 850);
    return () => clearTimeout(t);
  }, [playing, idx, total, clamp]);

  // keyboard nav
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const k = e.key;
      if (k === 'ArrowLeft') { go(idx - 1); }
      else if (k === 'ArrowRight') { go(idx + 1); }
      else if (k === 'Home') { go(0); }
      else if (k === 'End') { go(total); }
      else if (k === ' ') { e.preventDefault(); setPlaying((p) => !p); }
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [idx, total, go]);

  const fen = idx === 0 ? startFen : plies[idx - 1].fen;
  const last = idx > 0 ? plies[idx - 1] : null;

  const squareStyles = useMemo(() => {
    if (!last) return {};
    const c = SUS[last.suspicion].color;
    return { [last.from]: { background: c }, [last.to]: { background: c } } as Record<string, CSSProperties>;
  }, [last]);

  const arrows = useMemo(() => {
    if (last && last.analyzed && !last.matched && last.bestUci) {
      return [[last.bestUci.slice(0, 2), last.bestUci.slice(2, 4), ARROW_COLOR]];
    }
    return [];
  }, [last]);

  const rows = useMemo(() => {
    const r: { no: number; w?: Ply; b?: Ply }[] = [];
    for (let i = 0; i < plies.length; i += 2) {
      r.push({ no: plies[i].moveNo, w: plies[i], b: plies[i + 1] });
    }
    return r;
  }, [plies]);

  return (
    <div className="review">
      <div className="board-col">
        <div className="board-wrap" ref={wrapRef}>
          <Chessboard
            position={fen}
            boardWidth={boardWidth}
            arePiecesDraggable={false}
            boardOrientation={flipped ? 'black' : 'white'}
            customSquareStyles={squareStyles as never}
            customArrows={arrows as never}
            customBoardStyle={{ borderRadius: '10px', boxShadow: '0 6px 24px rgba(0,0,0,0.35)' }}
            customDarkSquareStyle={{ backgroundColor: '#6b7280' }}
            customLightSquareStyle={{ backgroundColor: '#cbd2dc' }}
            animationDuration={180}
          />
        </div>

        <div className="controls-row">
          <button className="ctrl-btn" onClick={() => go(0)} title="Start (Home)">⏮</button>
          <button className="ctrl-btn" onClick={() => go(idx - 1)} title="Previous (←)">◀</button>
          <button className="ctrl-btn play" onClick={() => setPlaying((p) => !p)} title="Play / pause (Space)">
            {playing ? '⏸' : '▶'}
          </button>
          <button className="ctrl-btn" onClick={() => go(idx + 1)} title="Next (→)">▶</button>
          <button className="ctrl-btn" onClick={() => go(total)} title="End (End)">⏭</button>
          <button className="ctrl-btn" onClick={() => setFlipped((f) => !f)} title="Flip board">⇅</button>
          <span className="ply-count">{idx} / {total}</span>
        </div>

        <MoveDetail last={last} />
      </div>

      <div className="movelist">
        {rows.map((row) => (
          <div className="mrow" key={row.no}>
            <span className="mno">{row.no}.</span>
            <HalfMove p={row.w} active={idx} onJump={go} />
            <HalfMove p={row.b} active={idx} onJump={go} />
          </div>
        ))}
      </div>
    </div>
  );
}

function HalfMove({ p, active, onJump }: { p?: Ply; active: number; onJump: (n: number) => void }) {
  if (!p) return <span className="half empty" />;
  const s = SUS[p.suspicion];
  return (
    <span
      className={`half ${active === p.ply ? 'active' : ''}`}
      onClick={() => onJump(p.ply)}
      title={p.analyzed ? `${p.matched ? 'engine top move' : 'differs from engine'} · ${fmtTime(p.time)}` : ''}
    >
      <span className="san">
        {p.suspicion !== 'none' && <span className="dot" style={{ background: s.color }} />}
        {p.san}{p.matched ? ' ✓' : ''}
      </span>
      <span className="mtime">{fmtTime(p.time)}</span>
    </span>
  );
}

function MoveDetail({ last }: { last: Ply | null }) {
  if (!last) return <div className="detail muted">Use ← → or the controls to step through the game.</div>;
  const s = SUS[last.suspicion];
  const moveLabel = `${last.moveNo}${last.color === 'w' ? '.' : '...'} ${last.san}`;

  let body: ReactNode;
  if (!last.analyzed) {
    body = <span className="muted">Opening move — not analyzed.</span>;
  } else if (last.suspicion === 'none') {
    body = (
      <>Played <b>{last.san}</b>{last.bestSan ? <> — engine preferred <b>{last.bestSan}</b></> : null}
        {last.cpl !== null && <> · lost {last.cpl} cp</>}.</>
    );
  } else if (last.suspicion === 'discounted') {
    body = <>Engine's top move, but the position was forced or already winning — <b>weak evidence</b>.</>;
  } else if (last.suspicion === 'flag') {
    body = <>Engine's #1 choice in a position with real alternatives — the kind of move that <b>raises the score</b>.</>;
  } else {
    body = <>Continues a run of engine-perfect moves in open positions — the <b>strongest signal</b>.</>;
  }

  return (
    <div className={`detail sus-${last.suspicion}`}>
      <div className="detail-head">
        <span className="detail-move">{moveLabel}</span>
        {s.label && <span className="detail-badge" style={{ background: s.color }}>{s.label} · {s.tag}</span>}
      </div>
      <div className="detail-body">{body}</div>
      <div className="detail-meta">
        time {fmtTime(last.time)} · clock {fmtTime(last.clock)}
        {last.analyzed && <> · {last.matched ? 'matched engine' : 'off engine'}</>}
      </div>
    </div>
  );
}
