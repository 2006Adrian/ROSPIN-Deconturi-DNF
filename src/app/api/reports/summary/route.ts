import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { expenseSummary } from '@/modules/read-models/expense-reads';
import { parseReadQuery } from '@/modules/read-models/query';
import { ReportSummaryQuerySchema } from '@/shared/validation/g2-schemas';

export async function GET(request: Request) {
  try {
    const { viewer } = await requireAuth(request);
    return jsonOk(await expenseSummary(viewer, parseReadQuery(request, ReportSummaryQuerySchema)));
  } catch (error) {
    return jsonError(error);
  }
}
