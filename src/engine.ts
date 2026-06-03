// Thin UCI wrapper around the Stockfish WASM web worker.

export interface PositionEval {
  best: string;        // engine's best move in UCI, e.g. "e2e4"
  bestScore: number;   // centipawns, side-to-move POV (mate mapped to large value)
  secondScore: number; // centipawns of the 2nd-best line
}

const MATE = 100000;

export class Engine {
  private worker: Worker;
  private listeners: ((line: string) => void)[] = [];

  constructor(enginePath: string) {
    this.worker = new Worker(enginePath);
    this.worker.onmessage = (e: MessageEvent) => {
      const line = typeof e.data === 'string' ? e.data : (e.data?.data ?? '');
      for (const cb of [...this.listeners]) cb(line);
    };
  }

  private send(cmd: string) {
    this.worker.postMessage(cmd);
  }

  private until(test: (line: string) => boolean): Promise<void> {
    return new Promise((resolve) => {
      const cb = (line: string) => {
        if (test(line)) {
          this.listeners = this.listeners.filter((c) => c !== cb);
          resolve();
        }
      };
      this.listeners.push(cb);
    });
  }

  async init(hashMb = 64) {
    this.send('uci');
    await this.until((l) => l.startsWith('uciok'));
    this.send(`setoption name Hash value ${hashMb}`);
    this.send('setoption name MultiPV value 2');
    this.send('isready');
    await this.until((l) => l.startsWith('readyok'));
  }

  analyse(fen: string, depth: number): Promise<PositionEval> {
    const score = (l: string): number | null => {
      const m = l.match(/ score (cp|mate) (-?\d+)/);
      if (!m) return null;
      const v = parseInt(m[2], 10);
      return m[1] === 'cp' ? v : v > 0 ? MATE - v : -MATE - v;
    };

    return new Promise((resolve) => {
      let best = '';
      let s1 = 0;
      let s2: number | null = null;

      const cb = (l: string) => {
        if (l.startsWith('info') && l.includes(' multipv ')) {
          const mv = l.match(/ multipv (\d+)/);
          const sc = score(l);
          const pv = l.match(/ pv (\S+)/);
          if (mv && sc !== null) {
            if (mv[1] === '1') { s1 = sc; if (pv) best = pv[1]; }
            else if (mv[1] === '2') { s2 = sc; }
          }
        } else if (l.startsWith('bestmove')) {
          const bm = l.split(' ')[1];
          if (bm && bm !== '(none)') best = bm;
          this.listeners = this.listeners.filter((c) => c !== cb);
          resolve({ best, bestScore: s1, secondScore: s2 ?? s1 - 10000 });
        }
      };

      this.listeners.push(cb);
      this.send(`position fen ${fen}`);
      this.send(`go depth ${depth}`);
    });
  }

  quit() {
    this.send('quit');
    this.worker.terminate();
  }
}
