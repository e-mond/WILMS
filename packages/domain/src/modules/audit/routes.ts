import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../http/async-handler.js';
import { sendData } from '../../http/response.js';
import { appendAuditEntry, listAuditEntries } from '../../infrastructure/audit/audit-log.js';
import { PERMISSION } from '../../infrastructure/permissions/matrix.js';
import { requireAuth } from '../../middleware/authenticate.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validateBody } from '../../middleware/validate-body.js';

const createAuditEntrySchema = z.object({
  action: z.string().trim().min(1).max(120),
  targetEntityId: z.string().trim().min(1).max(120),
  targetEntityType: z.string().trim().min(1).max(80),
  reason: z.string().trim().max(500).optional(),
});

export const auditRouter = Router();

auditRouter.use(requireAuth);

auditRouter.post(
  '/audit',
  requirePermission(PERMISSION.ACCESS_ADMIN_PORTAL),
  validateBody(createAuditEntrySchema),
  asyncHandler(async (req, res) => {
    const input = req.body as z.infer<typeof createAuditEntrySchema>;
    const entry = appendAuditEntry({
      action: input.action,
      actorId: req.session!.userId,
      actorDisplayName: req.session!.displayName,
      targetEntityId: input.targetEntityId,
      targetEntityType: input.targetEntityType,
      reason: input.reason,
    });

    sendData(res, entry, 201);
  }),
);

auditRouter.get(
  '/audit-log',
  requirePermission(PERMISSION.VIEW_AUDIT_LOG),
  asyncHandler(async (req, res) => {
    sendData(
      res,
      await listAuditEntries({
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        action: req.query.action ? String(req.query.action) : undefined,
        actorId: req.query.actorId ? String(req.query.actorId) : undefined,
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
      }),
    );
  }),
);
