import type { TenantAuth } from '../../core/identity/context.js';
import { departmentGroup } from '../../experience/chat/service.js';

/** Keeps the department's chat group (if it has one) in step with who is in the department. */
export async function departmentChanged(auth: TenantAuth, departmentId: string): Promise<void> {
  await departmentGroup(auth.institutionId, departmentId, false);
}
