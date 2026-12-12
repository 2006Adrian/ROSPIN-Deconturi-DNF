import { requireAuth } from '@/modules/auth/session';
import { requireCsrf } from '@/modules/auth/csrf';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { markNotificationRead } from '@/modules/notifications/notification.service';
import { NotificationReadParamsSchema } from '@/shared/validation/g2-schemas';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    const { id } = NotificationReadParamsSchema.parse(await params);
    return jsonOk({ notification: await markNotificationRead(viewer, id) });
  } catch (error) {
    return jsonError(error);
  }
}
