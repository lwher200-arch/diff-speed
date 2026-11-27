// A faster drop-in for makefun-diff 1.0.0.
//
// The same answer, by the same rule the reference states in its header:
// lines cut after every "\n", the common prefix kept, then the common suffix
// of what is left, between them Myers's greedy search with the deletion
// winning a tie, no edge-diagonal pruning, every equal run followed as far
// as it goes, and the first path to reach both ends as the script; the patch
// then follows the reference's hunk rule (3 kept lines of context, runs at
// most 6 kept lines apart sharing a hunk, "%" after a line with no newline).
//
// Where it differs from the reference is only how the search runs:
//   - every distinct line is interned once to an integer id, so the search
//     compares integers, never strings;
//   - the search keeps, per edit count d, one flat Int32Array of the furthest
//     old-line count reached on each diagonal (the classic V array), instead
//     of one linked path object per diagonal per step, so the hot loop
//     allocates nothing;
//   - the script is recovered afterwards by walking those V arrays back down
//     with the same tie-break the forward pass used, which is the same path
//     the reference's linked lists hold.
//
// Nothing else changes: the patch builder below follows the reference's
// construction line for line, and run() returns exactly diffPatch's string.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * A text's lines as split parts (no "\n" appended: split already hands back
 * zero-copy views of the text), each with its interned id. Only the last
 * line of a text can lack its "\n", and it gets its id from the bare map, so
 * a bare "abc" never equals a mid-text "abc\n". Returns { parts, ids }.
 */
function tokenize(text, idOf, idOfBare) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = [];
  const lineIds = new Int32Array(last + 1);
  let count = 0;
  for (let i = 0; i < last; i++) {
    lines.push(parts[i]);
    lineIds[count++] = idOf(parts[i]);
  }
  if (parts[last] !== '') {
    lines.push(parts[last]);
    lineIds[count++] = idOfBare(parts[last]);
  }
  lines.length = count;
  return { parts: lines, ids: lineIds.subarray(0, count) };
}

/**
 * The runs of the edit script of the middle lines (after the common prefix
 * and suffix are cut): [{ kind, count }], in order. a and b are Int32Arrays
 * of interned line ids, n and m their lengths.
 *
 * Forward: for d = 0, 1, 2, ... and each diagonal k = x - y from -d to d in
 * steps of 2, the furthest old-line count reached on k is the deletion's
 * (one old line past the (d-1)-point on k-1) or the insertion's (the
 * (d-1)-point on k+1), whichever lies further into the old text, the
 * deletion when both reach one point; a move past the end of either text is
 * no candidate. From that point the path follows every line equal in both
 * as far as it goes. The first k, scanning upward, whose snake reaches both
 * ends ends the search at that d. Every d's V array is kept, so the path
 * can be walked back down afterwards with the same tie-break.
 */
function editRuns(a, b, n, m) {
  const maxEdit = n + m;
  // vs[d] is the V array of edit count d: index k + d holds the furthest old
  // count on diagonal k, or -1 where no path reaches that diagonal.
  const vs = new Array(maxEdit + 1);
  // d = 0: the snake from (0, 0).
  const v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  v0[0] = x;
  vs[0] = v0;
  let dEnd = 0;
  let kEnd = 0;
  if (x < n || y < m) {
    let done = false;
    for (let d = 1; d <= maxEdit && !done; d++) {
      const v = new Int32Array(2 * d + 1);
      v.fill(-1);
      const prev = vs[d - 1];
      // The two edge diagonals take one candidate each; the middle ones take
      // both, and their prev indices are always in range there, so the loop
      // below carries no range checks. jd/ji/jv run alongside k, step 2.
      // k = -d: insertion only, from prev[0].
      {
        const pv = prev[0];
        if (pv >= 0 && pv + d <= m) {
          let xx = pv;
          let yy = pv + d;
          while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
          v[0] = xx;
          if (xx >= n && yy >= m) { dEnd = d; kEnd = -d; done = true; }
        }
      }
      if (!done) {
        // k = d: deletion only, from prev[2d-2].
        const pv = prev[2 * d - 2];
        if (pv >= 0) {
          const c = pv + 1;
          if (c <= n) {
            let xx = c;
            let yy = c - d;
            while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
            v[2 * d] = xx;
            if (xx >= n && yy >= m) { dEnd = d; kEnd = d; done = true; }
          }
        }
      }
      if (!done) {
        let jd = 0;
        let ji = 2;
        for (let k = -d + 2; k <= d - 2; k += 2, jd += 2, ji += 2) {
          // Deletion's candidate: one old line past the (d-1)-point on k-1.
          const pvD = prev[jd];
          const xDel = pvD >= 0 && pvD + 1 <= n ? pvD + 1 : -1;
          // Insertion's candidate: the (d-1)-point on k+1, old count unchanged.
          const pvI = prev[ji];
          const xIns = pvI >= 0 && pvI - k <= m ? pvI : -1;
          // The further into the old text, the deletion when both reach one
          // point; -1 loses to any real point, and both -1 means no path.
          const x0 = xDel >= xIns ? xDel : xIns;
          if (x0 < 0) continue;
          // The snake from the edit's landing point.
          let xx = x0;
          let yy = x0 - k;
          while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
          v[ji] = xx;
          if (xx >= n && yy >= m) {
            dEnd = d;
            kEnd = k;
            done = true;
            break;
          }
        }
      }
      vs[d] = v;
    }
    if (!done) throw new Error('makefun-diff: the search ended without reaching both ends');
  }
  // Walk the V arrays back down: at (d, k) the point is (V_d[k], V_d[k] - k).
  // The snake's length is the point minus the edit's landing point, and the
  // edit is the deletion when the (d-1)-point on k-1 reaches at least as far
  // into the old text as the one on k+1 (the forward tie-break, mirrored).
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  let cx = n;
  let cy = m;
  for (let d = dEnd; d > 0; d--) {
    const prev = vs[d - 1];
    const k = cx - cy;
    const oPrev = d - 1;
    let xDel = -1;
    if (k >= -d + 2) {
      const pv = prev[k + d - 2];
      if (pv >= 0) {
        const c = pv + 1;
        if (c <= n) xDel = c;
      }
    }
    let xIns = -1;
    if (k <= d - 2) {
      const pv = prev[k + d];
      if (pv >= 0 && pv - k <= m) xIns = pv;
    }
    const byDeletion = xDel >= xIns;
    const x0 = byDeletion ? xDel : xIns;
    const y0 = x0 - k;
    push(KEEP, cx - x0);
    if (byDeletion) {
      push(DELETE, 1);
      cx = x0 - 1;
      cy = y0;
    } else {
      push(INSERT, 1);
      cx = x0;
      cy = y0 - 1;
    }
  }
  push(KEEP, cx);
  runs.reverse();
  return runs;
}

/** A line as the patch writes it: its op and the part, pushed as pieces (a bare line gets "%" on a line of its own after it). */
function written(out, op, part, bare) {
  if (bare) out.push(op, part, '\n%\n');
  else out.push(op, part, '\n');
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const ids = new Map();
  const bareIds = new Map();
  let nextId = 0;
  const idOf = (s) => {
    let id = ids.get(s);
    if (id === undefined) { id = nextId++; ids.set(s, id); }
    return id;
  };
  const idOfBare = (s) => {
    let id = bareIds.get(s);
    if (id === undefined) { id = nextId++; bareIds.set(s, id); }
    return id;
  };
  const ta = tokenize(input.old, idOf, idOfBare);
  const tb = tokenize(input.new, idOf, idOfBare);
  const a = ta.parts;
  const b = tb.parts;
  const aIds = ta.ids;
  const bIds = tb.ids;
  const n = a.length;
  const m = b.length;
  const oldBare = n > 0 && !input.old.endsWith('\n');
  const newBare = m > 0 && !input.new.endsWith('\n');
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) written(out, KEEP, a[at], oldBare && at === n - 1);
      for (let i = 0; i < c.dels; i++) written(out, DELETE, a[c.o + i], oldBare && c.o + i === n - 1);
      for (let i = 0; i < c.ins; i++) written(out, INSERT, b[c.p + i], newBare && c.p + i === m - 1);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) written(out, KEEP, a[at], oldBare && at === n - 1);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
