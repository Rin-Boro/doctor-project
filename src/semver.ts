// Just enough semver for advisories and package.json specs. Advisory ranges are comparators and spans
// ("<4.17.21", ">=2.0.0 <2.0.5", "<=0.2.3 || 1.0.0 - 1.2.5"), so ^ and ~ only come up in specs.

type Ver = [number, number, number, string];

export function parse(v: string): Ver | null {
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([\w.-]+))?(?:\+[\w.-]+)?\s*$/.exec(v);
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0), m[4] ?? ''] : null;
}

function comparePre(a: string, b: string): number {
  if (a === b) return 0;
  // a release sorts after its prereleases
  if (!a) return 1;
  if (!b) return -1;
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const [nx, ny] = [Number(x[i]), Number(y[i])];
    const diff = !isNaN(nx) && !isNaN(ny) ? nx - ny : x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0;
    if (diff) return diff;
  }
  return 0;
}

export function compare(a: string, b: string): number {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return 0;
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || comparePre(x[3], y[3]);
}

function test(v: string, comparator: string): boolean {
  const m = /^(<=|>=|<|>|=)?\s*(.+)$/.exec(comparator.trim());
  if (!m) return false;
  const [, op = '=', ver] = m;
  if (ver === '*' || ver === 'x') return true;
  // "1.2" or "1.x" without an operator means the whole 1.2 line
  const partial = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(x|\*))?$/.exec(ver);
  if (op === '=' && partial && (partial[2] === undefined || /^[x*]$/.test(partial[2]) || partial[3])) {
    const [maj, min] = [Number(partial[1]), partial[2] && !/^[x*]$/.test(partial[2]) ? Number(partial[2]) : undefined];
    const lo = `${maj}.${min ?? 0}.0-0`;
    const hi = min === undefined ? `${maj + 1}.0.0-0` : `${maj}.${min + 1}.0-0`;
    return compare(v, lo) >= 0 && compare(v, hi) < 0;
  }
  const c = compare(v, ver.replace(/\.[x*]/g, '.0'));
  return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : c === 0;
}

export function satisfies(v: string, range: string): boolean {
  if (!parse(v)) return false;
  return range.split('||').some((set) => {
    const parts = set
      // npm writes "1.0.0 - 1.2.5" for an inclusive span
      .replace(/(\S+)\s+-\s+(\S+)/g, '>=$1 <=$2')
      .replace(/(<=|>=|<|>|=)\s+/g, '$1')
      .split(/[\s,]+/)
      .filter(Boolean);
    return parts.length === 0 || parts.every((p) => test(v, p));
  });
}

// what a breaking change would be for this version: a new major, or a new minor before 1.0
export function sameLine(a: string, b: string): boolean {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return false;
  return x[0] === y[0] && (x[0] > 0 || x[1] === y[1]);
}
