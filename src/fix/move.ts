import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { sourceFiles, type Context } from '../context.js';
import { run } from '../exec.js';

const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
// NodeNext-style imports name the .js file that the .ts one compiles to
const COMPILED: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
const AS_JS: Record<string, string> = { '.ts': '.js', '.tsx': '.js', '.mts': '.mjs', '.cts': '.cjs' };

interface Alias {
  // "@/"
  prefix: string;
  // "src"
  dir: string;
}

interface Spec {
  start: number;
  end: number;
  value: string;
}

// through typescript itself, so `extends`, jsconfig.json and paths without baseUrl all count
function aliasesOf(root: string): Alias[] {
  const file = ['tsconfig.json', 'jsconfig.json'].map((f) => join(root, f)).find((f) => existsSync(f));
  if (!file) return [];
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  if (!config) return [];
  // only the options are needed; listing every file of a big project would be wasted work
  const { options } = ts.parseJsonConfigFileContent({ ...config, files: [], include: [] }, ts.sys, root, undefined, file);
  const base = options.baseUrl ?? (options.pathsBasePath as string | undefined) ?? root;
  const out: Alias[] = [];
  for (const [key, targets] of Object.entries(options.paths ?? {})) {
    const target = targets[0];
    if (!key.endsWith('/*') || !target?.endsWith('/*')) continue;
    const dir = relative(root, resolve(base, target.slice(0, -2)))
      .split(sep)
      .join('/');
    out.push({ prefix: key.slice(0, -1), dir });
  }
  return out;
}

const KINDS: Record<string, ts.ScriptKind> = {
  '.tsx': ts.ScriptKind.TSX,
  '.jsx': ts.ScriptKind.JSX,
  '.js': ts.ScriptKind.JS,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
};

function specifiers(file: string, text: string): Spec[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, KINDS[posix.extname(file)] ?? ts.ScriptKind.TS);
  const out: Spec[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) out.push({ start: node.getStart(sf) + 1, end: node.getEnd() - 1, value: node.text });
  };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) add(node.moduleSpecifier);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    else if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = node.expression.getText(sf);
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ['require', 'vi.mock', 'jest.mock', 'vi.importActual', 'jest.requireActual'].includes(callee)
      ) {
        add(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

// moves source files and rewrites every import that points at them
export class Mover {
  private files: Set<string>;
  private aliases: Alias[];

  constructor(private ctx: Context) {
    this.files = new Set(sourceFiles(ctx));
    this.aliases = aliasesOf(ctx.root);
  }

  private resolve(from: string, spec: string): string | null {
    let base: string | null = null;
    if (spec.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), spec));
    else {
      const alias = this.aliases.find((a) => spec.startsWith(a.prefix));
      if (alias) base = posix.normalize(posix.join(alias.dir, spec.slice(alias.prefix.length)));
    }
    if (base === null) return null;
    const ext = posix.extname(base);
    const candidates = [
      base,
      ...(COMPILED[ext] ?? []).map((e) => base.slice(0, -ext.length) + e),
      ...EXTS.map((e) => base + e),
      ...EXTS.map((e) => `${base}/index${e}`),
    ];
    return candidates.find((c) => this.files.has(c)) ?? null;
  }

  // same style as before: no extension, .js for .ts, or the real extension
  private styled(path: string, old: string): string {
    const ext = posix.extname(path);
    const oldExt = posix.extname(old);
    if (!EXTS.includes(oldExt)) return path.slice(0, -ext.length);
    if (COMPILED[oldExt] && AS_JS[ext]) return path.slice(0, -ext.length) + AS_JS[ext];
    return path;
  }

  private specFor(importer: string, target: string, old: string): string {
    if (!old.startsWith('.')) {
      const alias = this.aliases.find((a) => old.startsWith(a.prefix));
      if (alias && target.startsWith(`${alias.dir}/`)) return alias.prefix + this.styled(target.slice(alias.dir.length + 1), old);
    }
    let rel = posix.relative(posix.dirname(importer), target);
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return this.styled(rel, old);
  }

  // files that import `from`, for the preview
  affected(from: string): string[] {
    return [...this.files].filter(
      (f) => f !== from && this.mentions(f, from) && this.specs(f).some((spec) => this.resolve(f, spec.value) === from),
    );
  }

  private read(file: string): string {
    return readFileSync(join(this.ctx.root, file), 'utf8');
  }

  private specs(file: string): Spec[] {
    return specifiers(file, this.read(file));
  }

  // cheap filter before parsing: a file can only import `from` if it mentions its name (or its folder, for index files)
  private mentions(file: string, from: string): boolean {
    const name = posix.basename(from).replace(/\.[^.]+$/, '');
    return this.read(file).includes(name === 'index' ? posix.basename(posix.dirname(from)) : name);
  }

  private edits(file: string, from: string, to: string): (Spec & { next: string })[] {
    if (file !== from && !this.mentions(file, from)) return [];
    const out: (Spec & { next: string })[] = [];
    for (const spec of this.specs(file)) {
      const target = this.resolve(file, spec.value);
      if (!target) continue;
      if (file === from && spec.value.startsWith('.') && target !== from) out.push({ ...spec, next: this.specFor(to, target, spec.value) });
      else if (file !== from && target === from) out.push({ ...spec, next: this.specFor(file, to, spec.value) });
    }
    return out.filter((e) => e.next !== e.value);
  }

  async move(from: string, to: string): Promise<string[]> {
    if (existsSync(join(this.ctx.root, to))) throw new Error(`${to} already exists`);
    const changed: string[] = [];
    for (const file of this.files) {
      const edits = this.edits(file, from, to);
      if (!edits.length) continue;
      const abs = join(this.ctx.root, file);
      let text = readFileSync(abs, 'utf8');
      for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.next + text.slice(e.end);
      writeFileSync(abs, text);
      if (file !== from) changed.push(file);
    }
    mkdirSync(dirname(join(this.ctx.root, to)), { recursive: true });
    // git mv keeps the file's history attached
    const moved = this.ctx.tracked.has(from) && (await run('git', ['mv', from, to], { cwd: this.ctx.root })).code === 0;
    if (!moved) renameSync(join(this.ctx.root, from), join(this.ctx.root, to));
    this.files.delete(from);
    this.files.add(to);
    return changed;
  }
}
