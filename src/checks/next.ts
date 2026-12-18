import ts from 'typescript';
import { projectDeps, readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { plural } from '../util.js';
import { appFiles, at, parse, walk } from './code.js';

const APP_PAGE = /(^|\/)app\/(.*\/)?page\.[jt]sx?$/;
const APP_LAYOUT = /(^|\/)app\/(.*\/)?layout\.[jt]sx?$/;
const ROOT_LAYOUT = /(^|\/)(src\/)?app\/layout\.[jt]sx?$/;
// generated images and emails can't use next/image
const NO_IMAGE = /(^|\/)(emails?|og)\/|(opengraph|twitter)-image\.[jt]sx?$|(^|\/)(icon|apple-icon)\.[jt]sx?$/;
// pages behind a login aren't indexed, their title matters less
const PRIVATE = /\/\((dashboard|admin|app|auth|private|protected)\)\/|\/(dashboard|admin|settings|account)\//;

const exportsName = (sf: ts.SourceFile, names: RegExp) =>
  sf.statements.some(
    (s) =>
      (ts.isVariableStatement(s) || ts.isFunctionDeclaration(s)) &&
      s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      (ts.isFunctionDeclaration(s)
        ? names.test(s.name?.text ?? '')
        : s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && names.test(d.name.text))),
  ) || sf.statements.some((s) => ts.isExportDeclaration(s) && names.test(s.getText(sf)));

const useClient = (text: string) => /^(\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*\s*['"]use client['"]/.test(text);

export const nextPractices: Check = {
  id: 'nextjs',
  level: 'project',
  category: 'performance',
  async run(ctx: Context) {
    if (!('next' in projectDeps(ctx))) return { status: 'skip', summary: 'Not a Next.js project' };
    const files = appFiles(ctx);
    const clientPages: Issue[] = [];
    const images: Issue[] = [];
    const titles: Issue[] = [];
    let rootLayout: string | undefined;
    let rootMeta = false;

    for (const f of files) {
      const text = readText(ctx, f);
      const page = APP_PAGE.test(f);
      const layout = APP_LAYOUT.test(f);
      if ((page || layout) && useClient(text)) {
        clientPages.push({
          file: f,
          message: `whole ${page ? 'page' : 'layout'} is "use client": it ships all its code to the browser and can't export metadata; move the interactive part into its own component`,
        });
      }
      if (ROOT_LAYOUT.test(f)) {
        rootLayout = f;
        const sf = parse(ctx, f);
        rootMeta = Boolean(sf && exportsName(sf, /^(metadata|generateMetadata)$/));
      }
      if (page && /\[[^\]]+\]/.test(f) && !PRIVATE.test(`/${f}`) && !useClient(text)) {
        const sf = parse(ctx, f);
        if (sf && !exportsName(sf, /^generateMetadata$/))
          titles.push({
            file: f,
            message: 'dynamic page without generateMetadata: every one of them gets the same title in search and in tabs',
          });
      }
      if (/<img\b/.test(text) && /\.[jt]sx$/.test(f) && !NO_IMAGE.test(f)) {
        const sf = parse(ctx, f);
        if (!sf) continue;
        walk(sf, (n) => {
          if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'img') {
            const src = n.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'src');
            // svg icons and data urls gain nothing from next/image
            if (src && /\.svg['"]|data:/.test(src.getText(sf))) return;
            images.push({ file: at(sf, n), message: '<img> instead of next/image: no resizing, lazy loading or modern formats' });
          }
        });
      }
    }
    if (rootLayout && !rootMeta)
      titles.unshift({ file: rootLayout, message: 'root layout exports no metadata: pages have no title or description' });

    const issues = [...clientPages, ...titles, ...images];
    if (!issues.length) return { status: 'ok', summary: 'Pages render on the server, images use next/image, titles are set' };
    const parts = [
      clientPages.length && `${plural(clientPages.length, 'page')} fully on the client`,
      titles.length && `${plural(titles.length, 'page')} without a proper title`,
      images.length && `${plural(images.length, '<img>')} instead of next/image`,
    ].filter(Boolean);
    return {
      status: clientPages.length > 2 || images.length > 3 || (rootLayout && !rootMeta) ? 'warn' : 'ok',
      summary: parts.join(', '),
      issues,
      advice: clientPages.length
        ? `Keep pages as server components and move "use client" down to the interactive parts, starting with ${clientPages[0].file}`
        : images.length
          ? `Switch <img> to next/image, starting with ${images[0].file}`
          : 'Export metadata from the root layout and generateMetadata from dynamic pages',
      minutes: 10 * Math.min(clientPages.length, 5) + 3 * Math.min(images.length, 10) + 5 * Math.min(titles.length, 5),
      score: Math.max(0.4, 1 - clientPages.length * 0.08 - images.length * 0.03 - titles.length * 0.05),
    };
  },
};
