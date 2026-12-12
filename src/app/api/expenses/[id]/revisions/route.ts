import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { listExpenseRevisions } from '@/modules/read-models/expense-reads';
import { parseReadParams, parseReadQuery } from '@/modules/read-models/query';
import {
  ExpenseRevisionParamsSchema,
  ExpenseRevisionQuerySchema,
} from '@/shared/validation/g2-schemas';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { viewer } = await requireAuth(request);
    const { id } = parseReadParams(await params, ExpenseRevisionParamsSchema);
    return jsonOk(
      await listExpenseRevisions(viewer, id, parseReadQuery(request, ExpenseRevisionQuerySchema))
    );
  } catch (error) {
    return jsonError(error);
  }
}
