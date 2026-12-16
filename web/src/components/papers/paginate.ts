/** Deals measured pieces onto pages. Knows nothing about React or the screen, so it is easy to test. */
export interface Piece {
  key: string;
  /** Stays on the same page as the next piece. */
  keep?: boolean;
}
export interface PieceGroup<P extends Piece> {
  kind: 'header' | 'section' | 'question';
  atoms: P[];
}

/** Pieces that must stay together: each one joined to the next while it says "keep". */
function chains<P extends Piece>(atoms: P[]): P[][] {
  const out: P[][] = [];
  let cur: P[] = [];
  for (const a of atoms) {
    cur.push(a);
    if (!a.keep) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

export function paginate<P extends Piece>(groups: PieceGroup<P>[], heightOf: (key: string) => number, room: number): P[][] {
  const pages: P[][] = [[]];
  let used = 0;
  const tall = (atoms: P[]) => atoms.reduce((a, x) => a + heightOf(x.key), 0);
  const turn = () => {
    pages.push([]);
    used = 0;
  };
  const put = (atoms: P[]) => {
    pages[pages.length - 1].push(...atoms);
    used += tall(atoms);
  };
  // A question moves whole to the next page. Only a long one may carry on over the page, between its parts.
  const splits = (g: PieceGroup<P>) => tall(g.atoms) > room * 0.45;
  const opening = (g: PieceGroup<P> | undefined) => (!g || g.kind === 'section' ? 0 : splits(g) ? tall(chains(g.atoms)[0]) : tall(g.atoms));
  groups.forEach((g, i) => {
    const h = tall(g.atoms);
    if (g.kind === 'section') {
      // A heading never sits alone at the foot of a page.
      if (used && used + h + opening(groups[i + 1]) > room) turn();
      return put(g.atoms);
    }
    if (used + h <= room) return put(g.atoms);
    if (!splits(g)) {
      if (used) turn();
      return put(g.atoms);
    }
    for (const chain of chains(g.atoms)) {
      const ch = tall(chain);
      if (ch <= room) {
        if (used && used + ch > room) turn();
        put(chain);
      } else
        // Taller than a whole page even when kept together: let the pieces fall where they fit.
        for (const a of chain) {
          if (used && used + heightOf(a.key) > room) turn();
          put([a]);
        }
    }
  });
  return pages;
}
