import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../http/async-handler.js';
import { AppError, ERROR_CODE } from '../../http/errors.js';
import { sendData } from '../../http/response.js';
import {
  deleteStoredUpload,
  getUploadProvider,
  getUploadRecord,
  isCloudinaryConfigured,
  readUploadBuffer,
  resolveUploadAccessUrl,
  saveUpload,
  toUploadRecord,
  validateUploadInput,
} from '../../infrastructure/uploads/index.js';
import { getUploadConfig } from '../../infrastructure/uploads/config.js';
import { PERMISSION, roleHasPermission } from '../../infrastructure/permissions/matrix.js';
import type { SessionUser } from '../../middleware/authenticate.js';
import { requireAuth } from '../../middleware/authenticate.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { getRequestPermissions } from '../../middleware/request-permissions.js';
import { permissionSetHasAny } from '../../infrastructure/permissions/resolve-user-permissions.js';
import { validateBody } from '../../middleware/validate-body.js';
import { isDatabaseEnabled } from '../../db/client.js';
import * as uploadRepository from '../../repositories/upload.repository.js';
import { getBorrower } from '../../db/persistence.js';
import { assertBorrowerReadAccess } from '../borrowers/access.js';

const PROFILE_PHOTO_PURPOSE = 'profile-photo';

const uploadSchema = z.object({
  purpose: z.string().min(1),
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().positive(),
  dataUrl: z.string().optional(),
  entityId: z.string().optional(),
});

function decodeDataUrl(dataUrl: string): Buffer {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);

  if (!match) {
    throw new AppError('Invalid upload payload.', ERROR_CODE.VALIDATION, 422);
  }

  return Buffer.from(match[2]!, 'base64');
}

function isCloudinaryDeliveryUrl(url: string): boolean {
  return url.startsWith('https://res.cloudinary.com/');
}

const BORROWER_KYC_PURPOSES = new Set([
  'borrower-photo',
  'guarantor-photo',
  'document',
  'id-document',
  'borrower-signature',
  'guarantor-signature',
  'officer-signature',
  'borrower-thumbprint',
  'guarantor-thumbprint',
]);

async function assertUploadAccess(
  uploadId: string,
  session: SessionUser,
  mode: 'read' | 'delete' = 'read',
): Promise<void> {
  if (roleHasPermission(session.role, PERMISSION.ACCESS_ADMIN_PORTAL)) {
    return;
  }

  const stored = await getUploadRecord(uploadId);
  if (!stored) {
    throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
  }

  const ownerUserId =
    stored.ownerUserId ??
    (isDatabaseEnabled() ? await uploadRepository.findUploadOwnerById(uploadId) : undefined);

  if (ownerUserId === undefined && isDatabaseEnabled()) {
    throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
  }

  const isOwner = ownerUserId !== null && ownerUserId !== undefined && ownerUserId === session.userId;

  if (stored.purpose === PROFILE_PHOTO_PURPOSE) {
    if (isOwner || stored.entityId === session.userId) {
      return;
    }
    throw new AppError('You do not have access to this upload.', ERROR_CODE.UNAUTHORIZED, 403);
  }

  if (mode === 'delete') {
    if (!isOwner) {
      throw new AppError('You do not have permission to delete this upload.', ERROR_CODE.UNAUTHORIZED, 403);
    }
    if (stored.entityId && BORROWER_KYC_PURPOSES.has(stored.purpose)) {
      const borrower = await getBorrower(stored.entityId);
      if (borrower && borrower.status !== 'PENDING') {
        throw new AppError(
          'Approved or active borrower documents cannot be deleted.',
          ERROR_CODE.UNAUTHORIZED,
          403,
        );
      }
    }
    return;
  }

  if (isOwner) {
    return;
  }

  if (BORROWER_KYC_PURPOSES.has(stored.purpose)) {
    if (
      roleHasPermission(session.role, PERMISSION.ACCESS_APPROVER_PORTAL) ||
      roleHasPermission(session.role, PERMISSION.ACCESS_AUDITOR_PORTAL)
    ) {
      return;
    }

    if (stored.entityId) {
      try {
        await assertBorrowerReadAccess(session, stored.entityId);
        return;
      } catch {
        throw new AppError('You do not have access to this upload.', ERROR_CODE.UNAUTHORIZED, 403);
      }
    }
  }

  throw new AppError('You do not have access to this upload.', ERROR_CODE.UNAUTHORIZED, 403);
}

export const uploadsRouter = Router();

uploadsRouter.use(requireAuth);

uploadsRouter.get(
  '/uploads/signature',
  requirePermission(PERMISSION.CAPTURE_DOCUMENTS),
  asyncHandler(async (_req, res) => {
    if (!isCloudinaryConfigured()) {
      throw new AppError('Cloudinary is not configured.', ERROR_CODE.NOT_FOUND, 404);
    }

    const provider = getUploadProvider();

    if (!provider.getSignedUploadParams) {
      throw new AppError('Signed uploads are not supported.', ERROR_CODE.NOT_FOUND, 404);
    }

    const params = await provider.getSignedUploadParams();
    sendData(res, {
      cloudName: params.cloudName,
      apiKey: params.apiKey,
      timestamp: params.timestamp,
      signature: params.signature,
      folder: params.folder,
    });
  }),
);

uploadsRouter.post(
  '/uploads',
  validateBody(uploadSchema),
  asyncHandler(async (req, res) => {
    const session = req.session;
    if (!session) {
      throw new AppError('Authentication required.', ERROR_CODE.UNAUTHORIZED, 401);
    }

    const input = req.body as z.infer<typeof uploadSchema>;
    if (
      input.purpose === PROFILE_PHOTO_PURPOSE &&
      input.entityId &&
      input.entityId !== session.userId &&
      !roleHasPermission(session.role, PERMISSION.ACCESS_ADMIN_PORTAL)
    ) {
      throw new AppError(
        'You do not have permission to upload a profile photo for another user.',
        ERROR_CODE.UNAUTHORIZED,
        403,
      );
    }

    const isOwnProfilePhoto =
      input.purpose === PROFILE_PHOTO_PURPOSE &&
      Boolean(input.entityId) &&
      input.entityId === session.userId;

    if (!isOwnProfilePhoto) {
      const permissions = await getRequestPermissions(req);
      if (!permissionSetHasAny(permissions, [PERMISSION.CAPTURE_DOCUMENTS])) {
        throw new AppError(
          'You do not have permission to perform this action.',
          ERROR_CODE.UNAUTHORIZED,
          403,
        );
      }
    }

    if (!input.dataUrl) {
      throw new AppError('Upload payload requires dataUrl until multipart is enabled.', ERROR_CODE.VALIDATION, 422);
    }

    const buffer = decodeDataUrl(input.dataUrl);
    const maxSizeBytes = getUploadConfig().maxSizeBytes;
    if (buffer.length > maxSizeBytes) {
      throw new AppError(
        `File exceeds maximum size of ${maxSizeBytes} bytes.`,
        ERROR_CODE.VALIDATION,
        422,
      );
    }

    let verifiedMime = input.mimeType;
    try {
      verifiedMime = validateUploadInput({
        mimeType: input.mimeType,
        sizeBytes: buffer.length,
        buffer,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^VALIDATION:/, '') : 'Invalid upload.';
      throw new AppError(message, ERROR_CODE.VALIDATION, 422);
    }

    const stored = await saveUpload({
      purpose: input.purpose,
      fileName: input.fileName,
      mimeType: verifiedMime,
      sizeBytes: buffer.length,
      entityId: input.entityId,
      buffer,
      ownerUserId: session.userId,
    });

    sendData(res, toUploadRecord(stored), 201);
  }),
);

uploadsRouter.get(
  '/uploads/:id',
  asyncHandler(async (req, res) => {
    await assertUploadAccess(req.params.id!, req.session!);
    const stored = await getUploadRecord(req.params.id!);

    if (!stored) {
      throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
    }

    const record = toUploadRecord(stored);
    sendData(res, {
      ...record,
      url: resolveUploadAccessUrl(stored) ?? record.url,
    });
  }),
);

uploadsRouter.post(
  '/uploads/:id/delete',
  asyncHandler(async (req, res) => {
    await assertUploadAccess(req.params.id!, req.session!, 'delete');
    const deleted = await deleteStoredUpload(req.params.id!);

    if (!deleted) {
      throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
    }

    res.status(204).end();
  }),
);

uploadsRouter.get(
  '/uploads/:id/content',
  asyncHandler(async (req, res) => {
    await assertUploadAccess(req.params.id!, req.session!);
    const stored = await getUploadRecord(req.params.id!);

    if (!stored) {
      throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
    }

    if (isCloudinaryDeliveryUrl(stored.url)) {
      res.redirect(302, stored.url);
      return;
    }

    const buffer = await readUploadBuffer(req.params.id!);

    if (!buffer) {
      throw new AppError('Upload not found.', ERROR_CODE.NOT_FOUND, 404);
    }

    res.setHeader('Content-Type', stored.mimeType);
    res.send(buffer);
  }),
);
