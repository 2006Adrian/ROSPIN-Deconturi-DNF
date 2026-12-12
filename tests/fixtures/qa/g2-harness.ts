import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postReject } from '@/app/api/expenses/[id]/reject/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { loadQaReceiptFixture, type QaHttpSession } from './synthetic-receipts';

export const QA_ORIGIN = 'http://localhost:3000';

/** The G2 profile under test. Budgets and advances stay off (#36, #37). */
export const G2_PROFILE = {
  XLSX_EXPORT_ENABLED: 'true',
  NOTIFICATIONS_ENABLED: 'true',
  PROJECT_BUDGETS_ENABLED: 'false',
  ADVANCES_ENABLED: 'false',
} as const;

const TRANSITIONS = {
  submit: postSubmit,
  approve: postApprove,
  reject: postReject,
  verify: postVerify,
  pay: postPay,
} as const;

export type QaTransition = keyof typeof TRANSITIONS;

export function transition(
  session: QaHttpSession,
  expenseId: string,
  action: QaTransition,
  body: { version: number; reason?: string }
): Promise<Response> {
  return TRANSITIONS[action](
    new Request(`${QA_ORIGIN}/api/expenses/${expenseId}/${action}`, {
      method: 'POST',
      headers: session.jsonHeaders(),
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: expenseId }) }
  );
}

async function expenseFrom(response: Response, status: number, step: string) {
  if (response.status !== status) {
    throw new Error(`${step} failed with HTTP ${response.status}: ${await response.text()}`);
  }
  return ((await response.json()) as { expense: ExpenseDto }).expense;
}

/** Runs a transition that must succeed and returns the new optimistic-lock version. */
export async function advance(
  session: QaHttpSession,
  expenseId: string,
  action: QaTransition,
  version: number,
  reason?: string
): Promise<number> {
  const body = reason ? { version, reason } : { version };
  return (await expenseFrom(await transition(session, expenseId, action, body), 200, action))
    .version;
}

/** Creates a complete draft with one STANDARD receipt per line, only through the HTTP routes. */
export async function createDraft(
  session: QaHttpSession,
  options: {
    readonly project?: string;
    readonly iban: string;
    readonly lines: readonly { readonly supplier: string; readonly amountMinor: number }[];
  }
): Promise<ExpenseDto> {
  let expense = await expenseFrom(
    await postExpense(
      new Request(`${QA_ORIGIN}/api/expenses`, {
        method: 'POST',
        headers: session.jsonHeaders(),
        body: JSON.stringify({ project: options.project ?? 'ROSDC', iban: options.iban }),
      })
    ),
    201,
    'create'
  );
  const known = new Set<string>();

  for (const line of options.lines) {
    const id = expense.id;
    expense = await expenseFrom(
      await postLine(
        new Request(`${QA_ORIGIN}/api/expenses/${id}/lines`, {
          method: 'POST',
          headers: session.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: line.supplier,
            documentType: 'INVOICE',
            documentNumber: `G2-${randomUUID().slice(0, 8)}`,
            amountMinor: line.amountMinor,
          }),
        }),
        { params: Promise.resolve({ id }) }
      ),
      201,
      'line'
    );
    const lineId = expense.lines!.find((item) => !known.has(item.id))!.id;
    known.add(lineId);

    const form = new FormData();
    form.append('version', String(expense.version));
    form.append('confirmedNoSensitiveData', 'true');
    const bytes = new Uint8Array(loadQaReceiptFixture('valid-receipt.png'));
    form.append('file', new File([bytes], 'bon.png', { type: 'image/png' }));
    expense = await expenseFrom(
      await postAttachment(
        new Request(`${QA_ORIGIN}/api/expenses/${id}/lines/${lineId}/attachments`, {
          method: 'POST',
          headers: session.multipartHeaders(),
          body: form,
        }),
        { params: Promise.resolve({ id, lineId }) }
      ),
      201,
      'upload'
    );
  }
  return expense;
}

/** Points the private attachment storage at a throwaway directory until `restore()`. */
export function temporaryStorage(): { readonly dir: string; restore(): void } {
  const previous = process.env.ATTACHMENTS_STORAGE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'rospin-qa-g2-'));
  process.env.ATTACHMENTS_STORAGE_DIR = dir;
  return {
    dir,
    restore() {
      if (previous === undefined) delete process.env.ATTACHMENTS_STORAGE_DIR;
      else process.env.ATTACHMENTS_STORAGE_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Removes everything a G2 test created, in foreign-key order. */
export async function deleteExpenses(db: PrismaClient, ids: readonly string[]): Promise<void> {
  const expenseId = { in: [...ids] };
  const attachments = await db.attachment.findMany({
    where: { expenseLine: { expenseId } },
    select: { id: true },
  });
  await db.notification.deleteMany({ where: { entityId: expenseId } });
  await db.expenseRevisionAttachment.deleteMany({ where: { expenseRevision: { expenseId } } });
  await db.expenseRevision.deleteMany({ where: { expenseId } });
  await db.auditLog.deleteMany({
    where: { entityId: { in: [...ids, ...attachments.map((item) => item.id)] } },
  });
  await db.expense.deleteMany({ where: { id: expenseId } });
}
