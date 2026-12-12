import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function readSource(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

/**
 * Static regression guards for the G0-10 review fixes that cannot be exercised in the Node-only
 * Vitest environment (no jsdom/testing-library). They assert the security-relevant wiring that
 * must not silently regress: cache invalidation before a same-route user switch, a full document
 * navigation, focus-restoration isolation, and the 360px CSS breakpoints.
 */
describe('G0-10 review guards (role switch, focus, lang, responsive CSS)', () => {
  it('fully wipes both API caches and forces a document navigation on role switch', () => {
    const topBar = readSource('src/components/shared/UnifiedTopBar.tsx');
    expect(topBar).toMatch(/defaultVolunteerApiClient\.clearClientCache\(\)/);
    expect(topBar).toMatch(/defaultStaffApiClient\.clearClientCache\(\)/);
    expect(topBar).toMatch(/window\.location\.assign\(target\)/);
    // The in-memory router must never be used for role switches (same-route state leak).
    expect(topBar).not.toMatch(/onNavigate\(target\)/);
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

  it('gives the expense detail panels different keys and loads their shared styles', () => {
    const detail = readSource('src/components/expense-detail/ExpenseDetailView.tsx');
    // Equal sibling keys made React leave an old panel on the page after every transition.
    const keys = [...detail.matchAll(/<(?:DuplicateReviewPanel|RevisionTimeline)\s+key=\{(.+)\}/g)];
    expect(keys).toHaveLength(2);
    expect(new Set(keys.map((match) => match[1])).size).toBe(2);
    expect(readSource('src/components/expense-detail/StaffShell.tsx')).toContain(
      "import '@/components/shared/rospin-shell.css'"
    );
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
