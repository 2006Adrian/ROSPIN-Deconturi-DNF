import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

function readSource(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(full));
    } else if (full.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

interface KeyedSiblingInfo {
  readonly tag: string;
  readonly keyExpression: string;
}

function getJsxKeyAttribute(
  node: ts.JsxElement | ts.JsxSelfClosingElement,
  sf: ts.SourceFile
): KeyedSiblingInfo | null {
  const opening = ts.isJsxElement(node) ? node.openingElement : node;
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText(sf) === 'key') {
      const keyExpression = prop.initializer
        ? prop.initializer.getText(sf).replace(/\s+/g, ' ').trim()
        : 'true';
      return {
        tag: opening.tagName.getText(sf),
        keyExpression,
      };
    }
  }
  return null;
}

function collectDirectKeyedFromExpr(
  expr: ts.Expression,
  sf: ts.SourceFile,
  out: KeyedSiblingInfo[]
): void {
  if (ts.isParenthesizedExpression(expr)) {
    collectDirectKeyedFromExpr(expr.expression, sf, out);
    return;
  }
  if (ts.isJsxElement(expr) || ts.isJsxSelfClosingElement(expr)) {
    const keyed = getJsxKeyAttribute(expr, sf);
    if (keyed) out.push(keyed);
    return;
  }
  if (ts.isConditionalExpression(expr)) {
    collectDirectKeyedFromExpr(expr.whenTrue, sf, out);
    collectDirectKeyedFromExpr(expr.whenFalse, sf, out);
    return;
  }
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    collectDirectKeyedFromExpr(expr.right, sf, out);
  }
}

function findDirectKeyedSiblingGroups(sourcePath: string): KeyedSiblingInfo[][] {
  const source = readFileSync(sourcePath, 'utf8');
  const sf = ts.createSourceFile(
    sourcePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const groups: KeyedSiblingInfo[][] = [];

  function visit(node: ts.Node): void {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const keyed: KeyedSiblingInfo[] = [];
      for (const child of node.children) {
        if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
          const info = getJsxKeyAttribute(child, sf);
          if (info) keyed.push(info);
        } else if (ts.isJsxExpression(child) && child.expression) {
          collectDirectKeyedFromExpr(child.expression, sf, keyed);
        }
      }
      if (keyed.length > 1) {
        groups.push(keyed);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return groups;
}

/**
 * Static regression guards for the G0-10 review fixes that cannot be exercised in the Node-only
 * Vitest environment (no jsdom/testing-library). They assert the security-relevant wiring that
 * must not silently regress: cache invalidation before a same-route user switch, a full document
 * navigation, focus-restoration isolation, and the 360px CSS breakpoints.
 */
describe('G0-10 review guards (role switch, focus, lang, responsive CSS)', () => {
  it('fully wipes both API caches on role switch (/demo_acc) and redirects cleanly on logout', () => {
    const demoLogin = readSource('src/components/volunteer/DemoLoginView.tsx');
    expect(demoLogin).toMatch(/defaultVolunteerApiClient\.clearClientCache\(\)/);
    expect(demoLogin).toMatch(/defaultStaffApiClient\.clearClientCache\(\)/);
    const productLogin = readSource('src/components/volunteer/ProductLoginView.tsx');
    expect(productLogin).toMatch(/defaultVolunteerApiClient\.clearClientCache\(\)/);
    expect(productLogin).toMatch(/defaultStaffApiClient\.clearClientCache\(\)/);
    const authRedirect = readSource('src/components/shared/auth-redirect.ts');
    expect(authRedirect).toMatch(/window\.location\.replace\(/);
  });

  it('keeps RejectModal focus restoration isolated from submitting/onCancel and traps escaped focus', () => {
    const modal = readSource('src/components/expense-detail/RejectModal.tsx');
    // Focus save/restore lives in an effect that depends only on `open`.
    expect(modal).toMatch(/\}, \[open\]\);/);
    expect(modal).not.toMatch(/\[open, submitting, onCancel\]/);
    expect(modal).toMatch(/!dialogRef\.current\.contains\(active\)/);
    // `autoFocus` runs before effects and would be saved as the trigger, so focus was lost on close.
    expect(modal).not.toMatch(/\bautoFocus\b/);
    expect(modal).toMatch(/reasonRef\.current\?\.focus\(\)/);
  });

  it('gives the expense detail panels different keys (AST-checked) and loads shared styles before staff styles', () => {
    const detailPath = resolve(
      process.cwd(),
      'src/components/expense-detail/ExpenseDetailView.tsx'
    );
    // Equal sibling keys made React leave an old panel on the page after every transition.
    // Parse with the TypeScript AST so prop reordering or multiline formatting cannot break or bypass the guard.
    const detailGroups = findDirectKeyedSiblingGroups(detailPath);
    const panelGroup = detailGroups.find(
      (group) =>
        group.some((item) => item.tag === 'DuplicateReviewPanel') &&
        group.some((item) => item.tag === 'RevisionTimeline')
    );
    expect(panelGroup).toBeDefined();
    const panelKeys = panelGroup!.filter(
      (item) => item.tag === 'DuplicateReviewPanel' || item.tag === 'RevisionTimeline'
    );
    expect(panelKeys).toHaveLength(2);
    expect(new Set(panelKeys.map((item) => item.keyExpression)).size).toBe(2);

    // Ensure no component or page anywhere in src/ shares identical direct sibling keys.
    const allTsxFiles = [
      ...walkTsxFiles(resolve(process.cwd(), 'src/components')),
      ...walkTsxFiles(resolve(process.cwd(), 'src/app')),
    ];
    for (const file of allTsxFiles) {
      for (const group of findDirectKeyedSiblingGroups(file)) {
        const expressions = group.map((item) => item.keyExpression);
        expect(
          new Set(expressions).size,
          `Duplicate direct sibling React keys in ${file}: ${expressions.join(', ')}`
        ).toBe(expressions.length);
      }
    }

    // StaffShell must load the shared rospin-shell.css before staff-shell.css so staff overrides stay predictable.
    const staffShell = readSource('src/components/expense-detail/StaffShell.tsx');
    const rospinImportIdx = staffShell.indexOf("import '@/components/shared/rospin-shell.css'");
    const staffImportIdx = staffShell.indexOf("import './staff-shell.css'");
    expect(rospinImportIdx).toBeGreaterThan(-1);
    expect(staffImportIdx).toBeGreaterThan(rospinImportIdx);

    // Shared rospin-shell.css must never collide with staff-* custom properties or class selectors.
    const rospinCss = readSource('src/components/shared/rospin-shell.css');
    expect(rospinCss).not.toMatch(/--staff-/);
    expect(rospinCss).not.toMatch(/\.staff-/);
  });

  it('syncs the document root language with the active locale', () => {
    const provider = readSource('src/components/shared/LocaleProvider.tsx');
    expect(provider).toMatch(/document\.documentElement\.lang = locale/);
  });

  it('defines every staff-* class used by the admin/coordinator/finance views', () => {
    const css = readSource('src/components/expense-detail/staff-shell.css');
    for (const className of [
      'staff-actions',
      'staff-expense-card',
      'staff-expense-head',
      'staff-expense-title',
      'staff-expense-meta',
    ]) {
      expect(css).toContain(`.${className}`);
    }
  });

  it('collapses mobile KPI/top-bar layouts and the empty admin finance column', () => {
    const staffCss = readSource('src/components/expense-detail/staff-shell.css');
    const topbarCss = readSource('src/components/shared/unified-topbar.css');
    expect(staffCss).toMatch(
      /@media \(max-width: 480px\)[\s\S]*?staff-kpi-grid[\s\S]*?minmax\(0, 1fr\)/
    );
    expect(staffCss).toContain('.staff-two-col--single');
    expect(topbarCss).toMatch(
      /@media \(max-width: 768px\)[\s\S]*?rospin-unified-header[\s\S]*?position: static/
    );
  });
});
