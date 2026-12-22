import {
  BUSINESS_ADDRESS_MAX_LENGTH,
  BUSINESS_NAME_MAX_LENGTH,
  BUSINESS_PREMISES_NUMBER_MAX_LENGTH,
  OCCUPATION_OTHER_MAX_LENGTH,
  OTHER_OCCUPATION_VALUE,
} from '@wilms/shared-contracts';
import { normalizeBorrowerId, validateBorrowerId } from '@wilms/shared-validation';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { appendAuditEntry, listAuditEntries } from '../../infrastructure/audit/audit-log.js';
import { getDb, isDatabaseEnabled, runInTransaction, type WilmsDb } from '../../db/client.js';
import { borrowers as borrowersTable } from '../../db/schema/borrowers.js';
import {
  BORROWER_STATUS,
  deleteBorrower,
  getBorrower,
  listBorrowers,
  listGroups,
  nextBorrowerId,
  saveBorrower,
  type BorrowerRecord,
} from '../../db/persistence.js';
import { groups } from '../../db/schema/groups.js';
import * as userRepo from '../../repositories/user.repository.js';
import { resolveUploadAccessUrlById } from '../../infrastructure/uploads/index.js';
import { DEMO_USERS } from '../../seed/demo-users.js';
import {
  notifyRegistrationApproved,
  notifyRegistrationBlacklisted,
  notifyRegistrationEscalated,
  notifyRegistrationRejected,
  notifyRegistrationSubmitted,
} from '../../infrastructure/notifications/event-dispatch.js';
import * as draftRepo from '../../repositories/registration-draft.repository.js';
import {
  canDeleteRegistrationWorkflow,
  canEditRegistrationWorkflow,
  resolveRegistrationWorkflowStatus,
} from './registration-workflow.js';
import { processApprovedBorrower } from '../group-formation/service.js';
import * as loanService from '../loans/service.js';
import { buildBorrowerRiskSummary } from './borrower-risk.js';
import { formatBorrowerDisplayId } from './display-id.js';
import { resolveLocationIdsByNames } from '../locations/service.js';
import { normalizeGhanaPhone } from '../../infrastructure/sms/normalize-phone.js';

const AUDIT_ACTION = {
  BORROWER_REGISTERED: 'borrower.registered',
  BORROWER_APPROVED: 'borrower.approved',
  BORROWER_REJECTED: 'borrower.rejected',
  BORROWER_BLACKLISTED: 'borrower.blacklisted',
  BORROWER_ESCALATED: 'borrower.escalated',
  BORROWER_REGISTRATION_DELETED: 'borrower.registration-deleted',
} as const;

function deriveCityTown(district: string, community: string): string {
  const stripped = district.replace(/\s+(Metropolitan|Municipal|District|Assembly)\b.*$/i, '').trim();
  if (!stripped || stripped.toLowerCase() === community.trim().toLowerCase()) {
    return community;
  }
  return stripped;
}

function officerName(officerId: string): string {
  return DEMO_USERS.find((user) => user.id === officerId)?.displayName ?? officerId;
}

async function resolveOfficerDisplayName(officerId: string): Promise<string> {
  if (isDatabaseEnabled()) {
    const user = await userRepo.getUserById(officerId);
    if (user?.displayName?.trim()) {
      return user.displayName.trim();
    }
  }

  return officerName(officerId);
}

function uploadContentUrl(uploadId?: string | null): string | undefined {
  return uploadId ? `/uploads/${uploadId}/content` : undefined;
}

async function resolvePhotoUrl(uploadId?: string | null): Promise<string | undefined> {
  if (!uploadId) {
    return undefined;
  }

  return resolveUploadAccessUrlById(uploadId);
}

function assertValidBorrowerId(idType: string, idNumber: string): string {
  const normalized = normalizeBorrowerId(idType, idNumber);
  const validation = validateBorrowerId(idType, normalized);

  if (!validation.valid) {
    throw new Error(`VALIDATION:${validation.error ?? 'Invalid ID number.'}`);
  }

  return normalized;
}

async function buildBorrowerSequenceMap(): Promise<Map<string, number>> {
  const sorted = [...(await listBorrowers())].sort((left, right) =>
    left.registeredAt.localeCompare(right.registeredAt),
  );

  return new Map(sorted.map((record, index) => [record.id, index + 1]));
}

function toSummary(record: BorrowerRecord, sequence?: number) {
  return {
    id: record.id,
    displayId: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      sequence ?? 1,
    ),
    fullName: record.fullName,
    phone: record.phone,
    status: record.status,
    community: record.community,
    groupName: record.groupName,
    groupId: record.groupId,
    photoUrl: record.profile.photoUploadId
      ? `/uploads/${record.profile.photoUploadId}/content`
      : undefined,
  };
}

function toPending(record: BorrowerRecord, officerDisplayName: string) {
  return {
    id: record.id,
    displayId: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      1,
    ),
    fullName: record.fullName,
    phone: record.phone,
    community: record.community,
    registeredAt: record.registeredAt,
    registeredByOfficerName: officerDisplayName,
  };
}

function toRegistration(record: BorrowerRecord, sequence?: number) {
  const registrationStatus = resolveRegistrationWorkflowStatus(record.status, record.registeredAt);

  return {
    id: record.id,
    displayId: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      sequence ?? 1,
    ),
    fullName: record.fullName,
    phone: record.phone,
    status: record.status,
    registrationStatus,
    community: record.community,
    registeredAt: record.registeredAt,
    canEdit: canEditRegistrationWorkflow(registrationStatus),
    canDelete: canDeleteRegistrationWorkflow(registrationStatus),
    photoUrl: uploadContentUrl(record.profile.photoUploadId),
  };
}

function toDetail(record: BorrowerRecord, sequence?: number) {
  return {
    ...toSummary(record, sequence),
    community: record.community,
    registeredAt: record.registeredAt,
    idType: record.idType,
    idNumber: record.idNumber,
    nationalId: record.idNumber,
    alternativePhone: record.profile.guarantorPhone,
    email: record.profile.email,
    gpsAddress: record.profile.gpsAddress,
    houseAddress: record.profile.houseAddress,
    dateOfBirth: record.profile.dateOfBirth,
    gender: record.profile.gender,
    nationality: record.profile.nationality,
    businessName: record.profile.businessName,
    businessPremisesNumber: record.profile.businessPremisesNumber,
    typeOfWork: record.profile.typeOfWork,
    typeOfWorkOther: record.profile.typeOfWorkOther,
    city: record.profile.city,
    region: record.profile.region,
    district: record.profile.district,
    guarantorName: record.profile.guarantorName,
    guarantorPhone: record.profile.guarantorPhone,
  };
}

async function toReview(record: BorrowerRecord, officerDisplayName: string, sequence?: number) {
  const detail = toDetail(record, sequence);
  const [photoUrl, guarantorPhotoUrl, idDocumentUrl] = await Promise.all([
    resolvePhotoUrl(record.profile.photoUploadId),
    resolvePhotoUrl(record.profile.guarantorPhotoUploadId),
    resolvePhotoUrl(record.profile.idDocumentUploadId),
  ]);

  let groupDisplayId: string | undefined;
  if (record.groupId) {
    const groups = await listGroups();
    const matched = groups.find((group) => group.id === record.groupId);
    groupDisplayId = matched?.systemId;
  }

  return {
    ...detail,
    displayId: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      sequence ?? 1,
    ),
    groupDisplayId,
    dateOfBirth: record.profile.dateOfBirth ?? '',
    gender: record.profile.gender ?? '',
    email: record.profile.email,
    nationality: record.profile.nationality ?? '',
    idType: record.idType,
    idNumber: record.idNumber,
    houseAddress: record.profile.houseAddress ?? '',
    gpsAddress: record.profile.gpsAddress ?? '',
    city: record.profile.city ?? '',
    region: record.profile.region ?? '',
    district: record.profile.district ?? '',
    subDistrictUnit: record.profile.subDistrictUnit ?? '',
    electoralArea: record.profile.electoralArea ?? '',
    community: record.community,
    businessName: record.profile.businessName ?? '',
    businessPremisesNumber: record.profile.businessPremisesNumber ?? '',
    businessAddress: record.profile.businessAddress ?? '',
    typeOfWork: record.profile.typeOfWork ?? '',
    typeOfWorkOther: record.profile.typeOfWorkOther ?? '',
    guarantorName: record.profile.guarantorName ?? '',
    guarantorPhone: record.profile.guarantorPhone ?? '',
    guarantorRelationship: record.profile.guarantorRelationship ?? '',
    guarantorIdType: record.profile.guarantorIdType ?? '',
    guarantorIdNumber: record.profile.guarantorIdNumber ?? '',
    photoFileName: record.profile.photoFileName ?? '',
    photoMimeType: record.profile.photoMimeType ?? '',
    photoUrl,
    guarantorPhotoUrl,
    idDocumentUrl,
    photoUploadId: record.profile.photoUploadId ?? null,
    guarantorPhotoUploadId: record.profile.guarantorPhotoUploadId ?? null,
    idDocumentUploadId: record.profile.idDocumentUploadId ?? null,
    borrowerSignatureUploadId: record.profile.borrowerSignatureUploadId ?? null,
    borrowerThumbprintUploadId: record.profile.borrowerThumbprintUploadId ?? null,
    guarantorSignatureUploadId: record.profile.guarantorSignatureUploadId ?? null,
    guarantorThumbprintUploadId: record.profile.guarantorThumbprintUploadId ?? null,
    officerSignatureUploadId: record.profile.officerSignatureUploadId ?? null,
    borrowerThumbprintManual: Boolean(record.profile.borrowerThumbprintManual),
    guarantorThumbprintManual: Boolean(record.profile.guarantorThumbprintManual),
    registeredByOfficerId: record.registeredByOfficerId,
    registeredByOfficerName: officerDisplayName,
    status: record.status,
  };
}

function assertPending(record: BorrowerRecord | undefined): BorrowerRecord {
  if (!record) {
    throw new Error('NOT_FOUND');
  }

  if (record.status !== BORROWER_STATUS.PENDING) {
    throw new Error('VALIDATION');
  }

  return record;
}

export async function listBorrowerSummaries(options?: { limit?: number; offset?: number }) {
  const records = await listBorrowers(options);
  const sorted = [...records].sort((left, right) => left.registeredAt.localeCompare(right.registeredAt));
  const sequenceById = new Map(sorted.map((record, index) => [record.id, index + 1]));

  return records.map((record) => toSummary(record, sequenceById.get(record.id)));
}

/** Keyset/cursor page — newest registered first. */
export async function listBorrowerSummariesCursor(options: {
  limit: number;
  cursor?: { v: string; id: string } | null;
}) {
  const records = await listBorrowers({
    limit: options.limit,
    cursor: options.cursor ?? null,
  });
  const sorted = [...records].sort((left, right) => left.registeredAt.localeCompare(right.registeredAt));
  const sequenceById = new Map(sorted.map((record, index) => [record.id, index + 1]));

  return records.map((record) => ({
    ...toSummary(record, sequenceById.get(record.id)),
    registeredAt: record.registeredAt,
  }));
}

export async function listPendingApplications() {
  const pendingRecords = (await listBorrowers())
    .filter((record) => record.status === BORROWER_STATUS.PENDING)
    .sort((left, right) => left.registeredAt.localeCompare(right.registeredAt));

  const officerNames = new Map<string, string>();
  await Promise.all(
    [...new Set(pendingRecords.map((record) => record.registeredByOfficerId))].map(
      async (officerId) => {
        officerNames.set(officerId, await resolveOfficerDisplayName(officerId));
      },
    ),
  );

  const sequenceById = new Map(
    pendingRecords.map((record, index) => [record.id, index + 1]),
  );

  return pendingRecords.map((record) => ({
    ...toPending(record, officerNames.get(record.registeredByOfficerId) ?? record.registeredByOfficerId),
    displayId: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      sequenceById.get(record.id) ?? 1,
    ),
  }));
}

export async function listMyRegistrations(officerId: string) {
  const records = (await listBorrowers()).filter(
    (record) => record.registeredByOfficerId === officerId,
  );
  const sorted = [...records].sort((left, right) =>
    left.registeredAt.localeCompare(right.registeredAt),
  );
  const sequenceById = new Map(sorted.map((record, index) => [record.id, index + 1]));

  const submitted = records
    .map((record) => toRegistration(record, sequenceById.get(record.id)))
    .sort(
      (left, right) =>
        new Date(right.registeredAt).getTime() - new Date(left.registeredAt).getTime(),
    );

  if (!isDatabaseEnabled()) {
    return submitted;
  }

  const drafts = await draftRepo.listRegistrationDrafts(officerId);
  const draftRows = drafts.map((draft) => {
    const payload = draft.draftPayload;
    const fullName = typeof payload.fullName === 'string' ? payload.fullName : 'Draft registration';
    const phone = typeof payload.phone === 'string' ? payload.phone : '';
    const community =
      typeof payload.city === 'string' && payload.city
        ? payload.city
        : typeof payload.community === 'string'
          ? payload.community
          : '';

    return {
      id: draft.id,
      displayId: `DRAFT-${draft.id.slice(0, 8).toUpperCase()}`,
      fullName,
      phone,
      status: BORROWER_STATUS.PENDING,
      registrationStatus: resolveRegistrationWorkflowStatus('DRAFT', draft.updatedAt),
      community,
      registeredAt: draft.updatedAt,
      canEdit: true,
      canDelete: true,
      photoUrl: undefined,
      isDraft: true,
    };
  });

  return [...draftRows, ...submitted];
}

export async function listReviewedApplications(approverId: string) {
  void approverId;

  const reviewActions = new Set<string>([
    'BORROWER_APPROVED',
    'BORROWER_REJECTED',
    'BORROWER_BLACKLISTED',
  ]);

  const decisionByAction: Record<string, 'APPROVED' | 'REJECTED' | 'BLACKLISTED'> = {
    BORROWER_APPROVED: 'APPROVED',
    BORROWER_REJECTED: 'REJECTED',
    BORROWER_BLACKLISTED: 'BLACKLISTED',
  };

  const borrowers = await listBorrowers();
  const borrowerById = new Map(borrowers.map((record) => [record.id, record]));
  const entries = await listAuditEntries({ limit: 500 });

  return entries
    .filter((entry) => reviewActions.has(entry.action))
    .map((entry) => {
      const borrower = borrowerById.get(entry.targetEntityId);

      return {
        borrowerId: entry.targetEntityId,
        borrowerName: borrower?.fullName ?? entry.targetEntityDisplayId ?? 'Unknown borrower',
        community: borrower?.community ?? '—',
        decision: decisionByAction[entry.action] ?? 'REJECTED',
        reason: entry.reason,
        reviewedAt: entry.createdAt,
        reviewedBy: entry.actorDisplayName ?? entry.actorDisplayId ?? 'Approver',
        status: borrower?.status,
      };
    });
}

export async function getBorrowerDetail(id: string) {
  const record = await getBorrower(id);

  if (!record) {
    throw new Error('NOT_FOUND');
  }

  const sequenceById = await buildBorrowerSequenceMap();
  return toDetail(record, sequenceById.get(record.id));
}

export async function getBorrowerFullProfile(id: string) {
  const record = await getBorrower(id);

  if (!record) {
    throw new Error('NOT_FOUND');
  }

  const detail = toDetail(record);
  let loans: Awaited<ReturnType<typeof loanService.listBorrowerLoans>> = [];
  let progress: Awaited<ReturnType<typeof loanService.getLoanProgress>> | null = null;
  let groupRole: 'LEADER' | 'MEMBER' | null = null;
  let groupDisplayName = record.groupName || null;
  let collectorLabel: string | null = null;
  let collectorId: string | null = null;

  if (isDatabaseEnabled()) {
    loans = await loanService.listBorrowerLoans(id);
    const activeLoan =
      loans.find((loan) => loan.status === 'ACTIVE') ?? loans[0];

    if (activeLoan) {
      try {
        progress = await loanService.getLoanProgress(activeLoan.id);
      } catch {
        progress = null;
      }
    }

    if (record.groupId) {
      try {
        const { getGroupDetail } = await import('../groups/service.js');
        const { formatCollectorStaffLabel } = await import('@wilms/shared-utils');
        const group = await getGroupDetail(record.groupId);
        groupDisplayName = group.displayName || group.name || groupDisplayName;
        groupRole = group.leader?.borrowerId === id ? 'LEADER' : 'MEMBER';
        if (group.collector?.id && group.collector.id !== 'unassigned') {
          collectorId = group.collector.id;
          const collectorRow = await userRepo.listCollectors().then((rows) =>
            rows.find(({ user }) => user.id === group.collector.id),
          );
          collectorLabel = formatCollectorStaffLabel({
            fullName: group.collector.fullName,
            collectorCode: collectorRow?.collector?.collectorCode,
            staffId: collectorRow?.user.staffId,
          });
        }
      } catch {
        groupRole = record.groupId ? 'MEMBER' : null;
      }
    }
  } else if (record.groupId) {
    groupRole = 'MEMBER';
  }

  return {
    ...detail,
    groupName: groupDisplayName ?? detail.groupName,
    groupRole,
    collectorId,
    collectorLabel,
    loans,
    progress,
    risk: buildBorrowerRiskSummary(record, loans, progress),
  };
}

export async function getBorrowerReviewDetail(id: string) {
  const record = await getBorrower(id);

  if (!record) {
    throw new Error('NOT_FOUND');
  }

  const pendingRecords = (await listBorrowers())
    .filter((entry) => entry.status === BORROWER_STATUS.PENDING)
    .sort((left, right) => left.registeredAt.localeCompare(right.registeredAt));
  const sequenceById = new Map(
    pendingRecords.map((entry, index) => [entry.id, index + 1]),
  );

  const officerDisplayName = await resolveOfficerDisplayName(record.registeredByOfficerId);

  return await toReview(record, officerDisplayName, sequenceById.get(record.id));
}

const GHANA_PHONE_REGEX = /^(\+233|0)\d{9}$/;
const ALLOWED_ID_TYPES = new Set(['GHANA_CARD', 'VOTER_ID', 'PASSPORT']);
const inMemoryRegistrationLocks = new Set<string>();

function requireTrimmedField(value: unknown, label: string, maxLength?: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    throw new Error(`VALIDATION:${label} is required.`);
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new Error(`VALIDATION:${label} must be ${maxLength} characters or fewer.`);
  }
  return trimmed;
}

function optionalTrimmedField(value: unknown, label: string, maxLength: number): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > maxLength) {
    throw new Error(`VALIDATION:${label} must be ${maxLength} characters or fewer.`);
  }
  return trimmed;
}

function validateGhanaPhoneField(value: unknown, label: string): string {
  const trimmed = requireTrimmedField(value, label);
  if (!GHANA_PHONE_REGEX.test(trimmed)) {
    throw new Error(`VALIDATION:Enter a valid Ghana ${label.toLowerCase()} (+233 or 0 prefix).`);
  }
  return trimmed;
}

async function assertNoDuplicateOrBlacklistedBorrower(
  phone: string,
  idType: string,
  idNumber: string,
  tx?: WilmsDb,
): Promise<void> {
  const normalizedPhone = normalizeGhanaPhone(phone);

  if (isDatabaseEnabled() && tx) {
    const matches = await tx
      .select({
        id: borrowersTable.id,
        phone: borrowersTable.phone,
        idType: borrowersTable.idType,
        idNumber: borrowersTable.idNumber,
        status: borrowersTable.status,
      })
      .from(borrowersTable)
      .where(
        and(
          isNull(borrowersTable.deletedAt),
          or(
            and(
              eq(borrowersTable.idType, idType as typeof borrowersTable.$inferSelect.idType),
              eq(borrowersTable.idNumber, idNumber),
            ),
            sql`regexp_replace(${borrowersTable.phone}, '^\\+?233|^0', '') = ${normalizedPhone.replace(/^233/, '')}`,
          ),
        ),
      );

    for (const match of matches) {
      if (match.status === BORROWER_STATUS.BLACKLISTED) {
        throw new Error('VALIDATION:This person is blacklisted and cannot be registered.');
      }
      if (match.idType === idType && match.idNumber === idNumber) {
        throw new Error('DUPLICATE:A borrower with this ID type and number is already registered.');
      }
      if (normalizeGhanaPhone(match.phone) === normalizedPhone) {
        throw new Error('DUPLICATE:A borrower with this phone number is already registered.');
      }
    }
    return;
  }

  const existing = await listBorrowers();
  for (const record of existing) {
    const samePhone = normalizeGhanaPhone(record.phone) === normalizedPhone;
    const sameId = record.idType === idType && record.idNumber === idNumber;
    if (!samePhone && !sameId) {
      continue;
    }
    if (record.status === BORROWER_STATUS.BLACKLISTED) {
      throw new Error('VALIDATION:This person is blacklisted and cannot be registered.');
    }
    if (sameId) {
      throw new Error('DUPLICATE:A borrower with this ID type and number is already registered.');
    }
    if (samePhone) {
      throw new Error('DUPLICATE:A borrower with this phone number is already registered.');
    }
  }
}

export async function registerBorrower(payload: Record<string, unknown>, actorId: string) {
  const fullName = requireTrimmedField(payload.fullName, 'Full name');
  const phone = validateGhanaPhoneField(payload.phone, 'Phone number');
  const idType = requireTrimmedField(payload.idType ?? 'GHANA_CARD', 'ID type');
  if (!ALLOWED_ID_TYPES.has(idType)) {
    throw new Error('VALIDATION:Please select a valid ID type.');
  }
  const idNumber = assertValidBorrowerId(idType, String(payload.idNumber ?? ''));

  const community = requireTrimmedField(payload.city ?? payload.community, 'Community');
  const region = requireTrimmedField(payload.region, 'Region');
  const district = requireTrimmedField(payload.district, 'District');
  const houseAddress = requireTrimmedField(payload.houseAddress, 'Home address');
  const gpsAddress = requireTrimmedField(payload.gpsAddress, 'GPS address');

  const businessName = optionalTrimmedField(payload.businessName, 'Business name', BUSINESS_NAME_MAX_LENGTH) ?? '';
  const businessPremisesNumber = optionalTrimmedField(
    payload.businessPremisesNumber,
    'House / stall / shop number',
    BUSINESS_PREMISES_NUMBER_MAX_LENGTH,
  );
  const businessAddress = requireTrimmedField(
    payload.businessAddress,
    'Business address',
    BUSINESS_ADDRESS_MAX_LENGTH,
  );
  const typeOfWork = requireTrimmedField(payload.typeOfWork, 'Business type / occupation');
  const typeOfWorkOther = optionalTrimmedField(
    payload.typeOfWorkOther,
    'Other occupation details',
    OCCUPATION_OTHER_MAX_LENGTH,
  );
  if (typeOfWork === OTHER_OCCUPATION_VALUE && !typeOfWorkOther) {
    throw new Error('VALIDATION:Please specify the business type / occupation.');
  }

  const guarantorName = requireTrimmedField(payload.guarantorName, 'Guarantor full name');
  const guarantorPhone = validateGhanaPhoneField(payload.guarantorPhone, 'Guarantor phone number');
  const guarantorRelationship = requireTrimmedField(payload.guarantorRelationship, 'Guarantor relationship');
  const guarantorIdType = requireTrimmedField(payload.guarantorIdType, 'Guarantor ID type');
  if (!ALLOWED_ID_TYPES.has(guarantorIdType)) {
    throw new Error('VALIDATION:Please select a valid guarantor ID type.');
  }
  const guarantorIdNumber = assertValidBorrowerId(guarantorIdType, String(payload.guarantorIdNumber ?? ''));

  if (!isDatabaseEnabled()) {
    await assertNoDuplicateOrBlacklistedBorrower(phone, idType, idNumber);
  }

  const eligibility = await checkGuarantorEligibility({
    guarantorPhone,
    guarantorIdNumber,
    guarantorName,
    borrowerPhone: phone,
    borrowerIdNumber: idNumber,
  });
  if (!eligibility.isEligible) {
    throw new Error(`VALIDATION:${eligibility.message ?? 'Guarantor is not eligible.'}`);
  }

  const id = nextBorrowerId();
  const locationIds = await resolveLocationIdsByNames({
    regionName: region,
    districtName: district,
    communityName: community,
  });
  const record: BorrowerRecord = {
    id,
    fullName,
    phone,
    idType,
    idNumber,
    status: BORROWER_STATUS.PENDING,
    hasActiveLoan: false,
    groupName: '',
    community,
    regionId: locationIds.regionId,
    districtId: locationIds.districtId,
    communityId: locationIds.communityId,
    registeredAt: new Date().toISOString(),
    registeredByOfficerId: actorId,
    profile: {
      dateOfBirth: String(payload.dateOfBirth ?? ''),
      gender: String(payload.gender ?? 'FEMALE'),
      email: payload.email ? String(payload.email) : undefined,
      nationality: String(payload.nationality ?? 'Ghanaian'),
      houseAddress,
      gpsAddress,
      city: deriveCityTown(district, community),
      region,
      district,
      subDistrictUnit: payload.subDistrictUnit ? String(payload.subDistrictUnit) : undefined,
      electoralArea: payload.electoralArea ? String(payload.electoralArea) : undefined,
      businessName,
      businessPremisesNumber,
      businessAddress,
      typeOfWork,
      typeOfWorkOther,
      guarantorName,
      guarantorPhone,
      guarantorRelationship,
      guarantorIdType,
      guarantorIdNumber,
      photoFileName: String(payload.photoFileName ?? 'photo.jpg'),
      photoMimeType: String(payload.photoMimeType ?? 'image/jpeg'),
      photoUploadId: payload.photoUploadId ? String(payload.photoUploadId) : undefined,
      guarantorPhotoUploadId: payload.guarantorPhotoUploadId
        ? String(payload.guarantorPhotoUploadId)
        : undefined,
      idDocumentUploadId: payload.idDocumentUploadId
        ? String(payload.idDocumentUploadId)
        : undefined,
      borrowerSignatureUploadId: payload.borrowerSignatureUploadId
        ? String(payload.borrowerSignatureUploadId)
        : undefined,
      borrowerThumbprintUploadId: payload.borrowerThumbprintUploadId
        ? String(payload.borrowerThumbprintUploadId)
        : undefined,
      guarantorSignatureUploadId: payload.guarantorSignatureUploadId
        ? String(payload.guarantorSignatureUploadId)
        : undefined,
      guarantorThumbprintUploadId: payload.guarantorThumbprintUploadId
        ? String(payload.guarantorThumbprintUploadId)
        : undefined,
      officerSignatureUploadId: payload.officerSignatureUploadId
        ? String(payload.officerSignatureUploadId)
        : undefined,
      borrowerThumbprintManual: Boolean(payload.borrowerThumbprintManualPlaceholder),
      guarantorThumbprintManual: Boolean(payload.guarantorThumbprintManualPlaceholder),
    },
  };

  if (isDatabaseEnabled()) {
    const normalizedPhoneKey = `borrower:phone:${normalizeGhanaPhone(phone)}`;
    const normalizedIdKey = `borrower:id:${idType}:${idNumber}`;
    await runInTransaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${normalizedPhoneKey}))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${normalizedIdKey}))`);
      await assertNoDuplicateOrBlacklistedBorrower(phone, idType, idNumber, tx);
      await saveBorrower(record, tx);
    });
  } else {
    const phoneLock = `phone:${normalizeGhanaPhone(phone)}`;
    const idLock = `id:${idType}:${idNumber}`;
    if (inMemoryRegistrationLocks.has(phoneLock) || inMemoryRegistrationLocks.has(idLock)) {
      throw new Error('DUPLICATE:A concurrent registration with this phone or ID is already in progress.');
    }
    inMemoryRegistrationLocks.add(phoneLock);
    inMemoryRegistrationLocks.add(idLock);
    try {
      await assertNoDuplicateOrBlacklistedBorrower(phone, idType, idNumber);
      await saveBorrower(record);
    } finally {
      inMemoryRegistrationLocks.delete(phoneLock);
      inMemoryRegistrationLocks.delete(idLock);
    }
  }
  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_REGISTERED,
    actorId,
    targetEntityId: id,
    targetEntityType: 'borrower',
  });

  void notifyRegistrationSubmitted({
    borrowerId: record.id,
    borrowerName: record.fullName,
    borrowerPhone: record.phone,
    borrowerEmail: record.profile.email,
    officerUserId: actorId,
    reference: formatBorrowerDisplayId(
      { community: record.community, registeredAt: record.registeredAt },
      1,
    ),
  });

  return toSummary(record);
}

export async function approveBorrower(id: string, actorId: string, actorDisplayName?: string) {
  const record = assertPending(await getBorrower(id));

  if (record.registeredByOfficerId === actorId) {
    throw new Error(
      'FORBIDDEN:You cannot approve a borrower registration you submitted. Ask another authorised approver.',
    );
  }

  record.status = BORROWER_STATUS.APPROVED;
  await saveBorrower(record);

  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_APPROVED,
    actorId,
    actorDisplayName,
    targetEntityId: id,
    targetEntityType: 'borrower',
  });

  await processApprovedBorrower({
    borrowerId: record.id,
    fullName: record.fullName,
    community: record.community,
    approvedAt: new Date().toISOString(),
  });

  const refreshed = (await getBorrower(id)) ?? record;
  let collectorName: string | undefined;
  if (refreshed.groupId && isDatabaseEnabled()) {
    try {
      const { getGroupDetail } = await import('../groups/service.js');
      const group = await getGroupDetail(refreshed.groupId);
      collectorName =
        group.collector?.id && group.collector.id !== 'unassigned'
          ? group.collector.fullName
          : undefined;
    } catch {
      collectorName = undefined;
    }
  }
  void notifyRegistrationApproved({
    borrowerId: refreshed.id,
    borrowerName: refreshed.fullName,
    borrowerPhone: refreshed.phone,
    borrowerEmail: refreshed.profile.email,
    groupName: refreshed.groupName || undefined,
    collectorName,
  });

  return toSummary(refreshed);
}

export async function rejectBorrower(
  id: string,
  reason: string,
  actorId: string,
  actorDisplayName?: string,
) {
  const record = assertPending(await getBorrower(id));
  record.status = BORROWER_STATUS.REJECTED;
  record.rejectionReason = reason.trim();
  await saveBorrower(record);

  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_REJECTED,
    actorId,
    actorDisplayName,
    targetEntityId: id,
    targetEntityType: 'borrower',
    reason: record.rejectionReason,
  });

  void notifyRegistrationRejected({
    borrowerId: record.id,
    borrowerName: record.fullName,
    borrowerPhone: record.phone,
    borrowerEmail: record.profile.email,
    reason: record.rejectionReason,
    officerUserId: record.registeredByOfficerId,
    actorUserId: actorId,
  });

  return toSummary(record);
}

export async function blacklistBorrower(
  id: string,
  reason: string,
  actorId: string,
  actorDisplayName?: string,
) {
  const record = assertPending(await getBorrower(id));
  record.status = BORROWER_STATUS.BLACKLISTED;
  record.rejectionReason = reason.trim();
  await saveBorrower(record);

  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_BLACKLISTED,
    actorId,
    actorDisplayName,
    targetEntityId: id,
    targetEntityType: 'borrower',
    reason: record.rejectionReason,
  });

  void notifyRegistrationBlacklisted({
    borrowerId: record.id,
    borrowerName: record.fullName,
    borrowerPhone: record.phone,
    reason: record.rejectionReason,
    officerUserId: record.registeredByOfficerId,
    actorUserId: actorId,
  });

  return toSummary(record);
}

export async function escalateBorrower(
  id: string,
  reason: string,
  actorId: string,
  actorDisplayName?: string,
) {
  const record = assertPending(await getBorrower(id));
  const note = reason.trim() || 'Additional review required.';
  record.rejectionReason = note;
  await saveBorrower(record);

  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_ESCALATED,
    actorId,
    actorDisplayName,
    targetEntityId: id,
    targetEntityType: 'borrower',
    reason: note,
  });

  void notifyRegistrationEscalated({
    borrowerId: record.id,
    borrowerName: record.fullName,
    borrowerPhone: record.phone,
    officerUserId: record.registeredByOfficerId,
    actorUserId: actorId,
  });

  return toSummary(record);
}

export async function deleteRegistration(id: string, officerId: string) {
  const record = await getBorrower(id);

  if (!record) {
    throw new Error('NOT_FOUND');
  }

  if (record.registeredByOfficerId !== officerId) {
    throw new Error('UNAUTHORIZED');
  }

  if (record.status !== BORROWER_STATUS.PENDING) {
    throw new Error('VALIDATION');
  }

  await deleteBorrower(id);
  appendAuditEntry({
    action: AUDIT_ACTION.BORROWER_REGISTRATION_DELETED,
    actorId: officerId,
    targetEntityId: id,
    targetEntityType: 'borrower',
  });
}

export async function checkPhone(phone: string) {
  const duplicate = (await listBorrowers()).some((record) => record.phone === phone);
  return { available: !duplicate, duplicate };
}

export async function checkId(idType: string, idNumber: string) {
  const normalized = normalizeBorrowerId(idType, idNumber);
  const duplicate = (await listBorrowers()).some(
    (record) => record.idType === idType && record.idNumber === normalized,
  );
  return { available: !duplicate, duplicate };
}

export async function checkName(fullName: string) {
  const matches = (await listBorrowers())
    .filter((record) => record.fullName.toLowerCase().includes(fullName.toLowerCase()))
    .map((record) => ({ id: record.id, fullName: record.fullName }));
  return { matches, hasSimilar: matches.length > 0 };
}

export async function checkActiveLoan(phone: string) {
  const borrower = (await listBorrowers()).find((record) => record.phone === phone);
  return { hasActiveLoan: Boolean(borrower?.hasActiveLoan), borrowerId: borrower?.id };
}

export async function checkBlacklist(input: { phone?: string; idType?: string; idNumber?: string }) {
  const blocked = (await listBorrowers()).some((record) => {
    if (record.status !== BORROWER_STATUS.BLACKLISTED) {
      return false;
    }

    if (input.phone && record.phone === input.phone) {
      return true;
    }

    return Boolean(
      input.idType &&
        input.idNumber &&
        record.idType === input.idType &&
        record.idNumber === normalizeBorrowerId(input.idType, input.idNumber),
    );
  });

  return { blocked };
}

export async function checkGuarantorEligibility(input: {
  guarantorPhone: string;
  guarantorIdNumber?: string;
  guarantorName: string;
  borrowerPhone?: string;
  borrowerIdNumber?: string;
  excludeBorrowerId?: string;
  isGroupLeader?: boolean;
  isApprovedCommunityLeader?: boolean;
}) {
  const { evaluateGuarantorEligibility } = await import('./guarantor-eligibility.js');
  const { getGuarantorLimits } = await import('../settings/guarantor-limits.js');
  const limits = await getGuarantorLimits();
  const borrowers = await listBorrowers();

  let derivedIsGroupLeader = Boolean(input.isGroupLeader);
  if (!derivedIsGroupLeader && isDatabaseEnabled()) {
    const matchingBorrowerIds = borrowers
      .filter(
        (record) =>
          record.phone?.trim() &&
          normalizeGhanaPhone(record.phone) === normalizeGhanaPhone(input.guarantorPhone),
      )
      .map((record) => record.id);

    if (matchingBorrowerIds.length > 0) {
      const db = getDb();
      const leaderRows = await db
        .select({ leaderBorrowerId: groups.leaderBorrowerId })
        .from(groups)
        .where(and(inArray(groups.leaderBorrowerId, matchingBorrowerIds), isNull(groups.deletedAt)));
      derivedIsGroupLeader = leaderRows.length > 0;
    }
  }

  const result = evaluateGuarantorEligibility(
    {
      ...input,
      isGroupLeader: derivedIsGroupLeader,
    },
    borrowers,
    {
      maxGuarantees: limits.maxGuarantorGuarantees,
      maxLeaderGuarantees: limits.maxLeaderGuarantorGuarantees,
    },
  );

  const guarantorIsBlacklisted = borrowers.some(
    (record) =>
      record.status === BORROWER_STATUS.BLACKLISTED &&
      record.phone?.trim() &&
      normalizeGhanaPhone(record.phone) === normalizeGhanaPhone(input.guarantorPhone),
  );

  if (guarantorIsBlacklisted) {
    return {
      ...result,
      isEligible: false,
      validationStatus: 'INVALID' as const,
      message: 'This person is blacklisted and cannot act as a guarantor.',
    };
  }

  return result;
}

export async function searchGuarantors(
  query: string,
  context?: { borrowerPhone?: string; borrowerIdNumber?: string },
) {
  const { searchGuarantors: search } = await import('./guarantor-search.js');
  return search(query, context);
}

export async function lookupGuarantorForRegistration(input: {
  phone: string;
  borrowerPhone?: string;
  borrowerIdNumber?: string;
  excludeBorrowerId?: string;
}) {
  const { lookupGuarantorForRegistration: lookup } = await import('./guarantor-search.js');
  const result = await lookup(input);

  // Align leader detection with eligibility checks used at registration submit.
  const eligibility = await checkGuarantorEligibility({
    guarantorPhone: result.phone,
    guarantorName: result.name,
    borrowerPhone: input.borrowerPhone,
    borrowerIdNumber: input.borrowerIdNumber,
    excludeBorrowerId: input.excludeBorrowerId,
  });

  return {
    ...result,
    isGroupLeader: eligibility.validationStatus === 'EXEMPT',
    eligibility,
  };
}

export async function listRegistrationDraftsForOfficer(officerId: string) {
  if (!isDatabaseEnabled()) {
    return [];
  }

  const { listRegistrationDrafts } = await import(
    '../../repositories/registration-draft.repository.js'
  );
  return listRegistrationDrafts(officerId);
}

export async function getRegistrationDraft(id: string, officerId: string) {
  if (!isDatabaseEnabled()) {
    throw new Error('NOT_FOUND');
  }

  const { getRegistrationDraft } = await import(
    '../../repositories/registration-draft.repository.js'
  );
  const draft = await getRegistrationDraft(id, officerId);

  if (!draft) {
    throw new Error('NOT_FOUND');
  }

  return draft;
}

export async function createRegistrationDraft(
  officerId: string,
  draftPayload: Record<string, unknown> = {},
) {
  if (!isDatabaseEnabled()) {
    throw new Error('VALIDATION:Database is required for registration drafts.');
  }

  const { createRegistrationDraft } = await import(
    '../../repositories/registration-draft.repository.js'
  );
  return createRegistrationDraft(officerId, draftPayload);
}

export async function updateRegistrationDraft(
  id: string,
  officerId: string,
  draftPayload: Record<string, unknown>,
  lastCompletedStep: number,
) {
  if (!isDatabaseEnabled()) {
    throw new Error('NOT_FOUND');
  }

  const { updateRegistrationDraft } = await import(
    '../../repositories/registration-draft.repository.js'
  );
  const draft = await updateRegistrationDraft(id, officerId, draftPayload, lastCompletedStep);

  if (!draft) {
    throw new Error('NOT_FOUND');
  }

  return draft;
}

export async function deleteRegistrationDraft(id: string, officerId: string) {
  if (!isDatabaseEnabled()) {
    throw new Error('NOT_FOUND');
  }

  const { deleteRegistrationDraft } = await import(
    '../../repositories/registration-draft.repository.js'
  );
  const deleted = await deleteRegistrationDraft(id, officerId);

  if (!deleted) {
    throw new Error('NOT_FOUND');
  }
}

export async function submitRegistrationDraft(id: string, officerId: string) {
  const draft = await getRegistrationDraft(id, officerId);
  const payload = {
    ...draft.draftPayload,
    registeredByOfficerId: officerId,
  };
  const result = await registerBorrower(payload, officerId);
  await deleteRegistrationDraft(id, officerId);
  return result;
}
