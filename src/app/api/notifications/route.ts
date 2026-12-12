import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { listNotifications } from '@/modules/notifications/notification.service';
import { parseReadQuery } from '@/modules/read-models/query';
import { NotificationListQuerySchema } from '@/shared/validation/g2-schemas';

export async function GET(request: Request) {
  try {
    const { viewer } = await requireAuth(request);
    return jsonOk(
      await listNotifications(viewer, parseReadQuery(request, NotificationListQuerySchema))
    );
  } catch (error) {
    return jsonError(error);
  }
}
