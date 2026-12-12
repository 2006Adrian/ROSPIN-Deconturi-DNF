import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import { revisionWorkflowHook } from '@/modules/expenses/revision-hook';
import { notificationWorkflowHook } from '@/modules/notifications/notification-hook';
import { WorkflowHookRegistry } from '@/modules/workflow/hook-registry';
import { WorkflowService, workflowService } from '@/modules/workflow/workflow.service';

const withG2 = new WorkflowService({
  hooks: new WorkflowHookRegistry([revisionWorkflowHook, notificationWorkflowHook]),
});

export function getWorkflowService() {
  return getFeatureFlags().NOTIFICATIONS_ENABLED ? withG2 : workflowService;
}
