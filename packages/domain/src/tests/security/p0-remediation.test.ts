import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../http/app.js';
import { getRuntimeSessionSecret } from '../../config/env.js';
import { validateEnvironment } from '../../config/validate-env.js';
import { encodeSessionToken } from '../../middleware/authenticate.js';
import { listAuditEntries } from '../../infrastructure/audit/audit-log.js';
import { BORROWER_STATUS, saveBorrower, saveGroup, type BorrowerRecord } from '../../db/persistence.js';
import * as dbClient from '../../db/client.js';
import * as groupService from '../../modules/groups/service.js';
import { assertSessionActive, invalidateUserSessions } from '../../modules/auth/session.service.js';
import { saveUpload } from '../../infrastructure/uploads/upload.service.js';

const JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(8)]).toString('base64')}`;

let server: http.Server;
let baseUrl = '';

async function apiRequest(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  return { status: response.status, json };
}

function makeToken(userId: string, role: 'SUPER_ADMIN' | 'COLLECTOR' | 'REGISTRATION_OFFICER' | 'APPROVER' | 'AUDITOR', sessionVersion = 1): string {
  return encodeSessionToken({
    userId,
    role,
    displayName: `${role} User`,
    expiresAt: Date.now() + 60 * 60 * 1000,
    sessionVersion,
    status: 'ACTIVE',
  });
}

function validRegistrationPayload(overrides: Record<string, unknown> = {}) {
  return {
    fullName: 'Abena Mensah',
    dateOfBirth: '1990-05-14',
    gender: 'FEMALE',
    phone: '0241112233',
    nationality: 'Ghanaian',
    idType: 'VOTER_ID',
    idNumber: '0123456789',
    houseAddress: 'Plot 12 Market Street',
    gpsAddress: 'GA-123-4567',
    city: 'Makola',
    region: 'Greater Accra',
    district: 'Accra Metropolitan',
    businessName: '',
    businessPremisesNumber: 'Stall 14',
    businessAddress: 'Makola Central Market',
    typeOfWork: 'trader_provisions',
    guarantorName: 'Akosua Boateng',
    guarantorPhone: '0209998877',
    guarantorRelationship: 'Sister',
    guarantorIdType: 'GHANA_CARD',
    guarantorIdNumber: 'GHA-123456789-0',
    ...overrides,
  };
}

describe('P0 security & data integrity regression suite', () => {
  beforeAll(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  describe('SEC-01: session secret fails closed', () => {
    it('rejects missing/dev-default secret in production and accepts valid secret', () => {
      const prevEnv = process.env.NODE_ENV;
      const prevSecret = process.env.WILMS_SESSION_SECRET;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.WILMS_SESSION_SECRET;

        expect(() => getRuntimeSessionSecret()).toThrow(/WILMS_SESSION_SECRET/);
        const report = validateEnvironment();
        expect(report.errors.some((e) => e.includes('WILMS_SESSION_SECRET'))).toBe(true);

        process.env.WILMS_SESSION_SECRET = 'wilms-dev-session-secret-change-me';
        expect(() => getRuntimeSessionSecret()).toThrow(/WILMS_SESSION_SECRET/);

        process.env.WILMS_SESSION_SECRET = 'a-strong-random-production-secret-32chars';
        expect(getRuntimeSessionSecret()).toBe('a-strong-random-production-secret-32chars');
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevSecret === undefined) {
          delete process.env.WILMS_SESSION_SECRET;
        } else {
          process.env.WILMS_SESSION_SECRET = prevSecret;
        }
      }
    });

    it('creates and verifies valid session tokens', async () => {
      const token = makeToken('user-super-admin-p0', 'SUPER_ADMIN');
      const res = await apiRequest('/auth/session', { token });
      expect(res.status).toBe(200);
      expect((res.json?.data as { authenticated?: boolean })?.authenticated).toBe(true);
    });
  });

  describe('SEC-02: upload ownership and authorization', () => {
    it('blocks cross-user profile-photo access and unauthorized deletion', async () => {
      const collectorAToken = makeToken('collector-a-p0', 'COLLECTOR');
      const collectorBToken = makeToken('collector-b-p0', 'COLLECTOR');
      const approverToken = makeToken('approver-p0', 'APPROVER');
      const auditorToken = makeToken('auditor-p0', 'AUDITOR');

      const uploadRes = await apiRequest('/uploads', {
        method: 'POST',
        token: collectorAToken,
        body: {
          purpose: 'profile-photo',
          fileName: 'avatar.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 12,
          entityId: 'collector-a-p0',
          dataUrl: JPEG_DATA_URL,
        },
      });
      expect(uploadRes.status).toBe(201);
      const profileUploadId = (uploadRes.json?.data as { id: string }).id;

      // Cross-user & cross-role read of private profile photo must be denied
      expect((await apiRequest(`/uploads/${profileUploadId}`, { token: collectorBToken })).status).toBe(403);
      expect((await apiRequest(`/uploads/${profileUploadId}`, { token: approverToken })).status).toBe(403);
      expect((await apiRequest(`/uploads/${profileUploadId}`, { token: auditorToken })).status).toBe(403);

      // Owner can read
      expect((await apiRequest(`/uploads/${profileUploadId}`, { token: collectorAToken })).status).toBe(200);

      // Non-owner cannot delete
      expect(
        (await apiRequest(`/uploads/${profileUploadId}/delete`, { method: 'POST', token: collectorBToken })).status,
      ).toBe(403);
      expect(
        (await apiRequest(`/uploads/${profileUploadId}/delete`, { method: 'POST', token: auditorToken })).status,
      ).toBe(403);

      // Owner can delete
      expect(
        (await apiRequest(`/uploads/${profileUploadId}/delete`, { method: 'POST', token: collectorAToken })).status,
      ).toBe(204);
    });

    it('blocks cross-collector KYC access and non-owner KYC deletion', async () => {
      const officerToken = makeToken('officer-a-p0', 'REGISTRATION_OFFICER');
      const otherCollectorToken = makeToken('collector-c-p0', 'COLLECTOR');
      const approverToken = makeToken('approver-kyc-p0', 'APPROVER');

      const kycUpload = await apiRequest('/uploads', {
        method: 'POST',
        token: officerToken,
        body: {
          purpose: 'borrower-photo',
          fileName: 'kyc.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 12,
          dataUrl: JPEG_DATA_URL,
        },
      });
      expect(kycUpload.status).toBe(201);
      const kycId = (kycUpload.json?.data as { id: string }).id;

      expect((await apiRequest(`/uploads/${kycId}`, { token: otherCollectorToken })).status).toBe(403);
      expect((await apiRequest(`/uploads/${kycId}`, { token: approverToken })).status).toBe(200);
      expect(
        (await apiRequest(`/uploads/${kycId}/delete`, { method: 'POST', token: approverToken })).status,
      ).toBe(403);

      // SUPER_ADMIN can read profile photos; assigned collector & registering officer can read borrower KYC
      const superAdminToken = makeToken('super-admin-upload-p0', 'SUPER_ADMIN');
      const assignedCollectorToken = makeToken('assigned-collector-p0', 'COLLECTOR');
      const otherOfficerToken = makeToken('other-officer-p0', 'REGISTRATION_OFFICER');

      await saveBorrower({
        id: 'borrower-kyc-p0',
        fullName: 'KYC Test Borrower',
        phone: '0247778899',
        idType: 'VOTER_ID',
        idNumber: '0077889900',
        status: BORROWER_STATUS.APPROVED,
        hasActiveLoan: false,
        groupName: 'Test Group',
        community: 'Makola',
        registeredAt: new Date().toISOString(),
        registeredByOfficerId: 'officer-a-p0',
        profile: {
          dateOfBirth: '1990-01-01',
          gender: 'FEMALE',
          nationality: 'Ghanaian',
          houseAddress: 'House 2',
          gpsAddress: 'GA-100-2000',
          city: 'Makola',
          region: 'Greater Accra',
          district: 'Accra Metropolitan',
          businessName: '',
          businessAddress: 'Makola',
          typeOfWork: 'trader_provisions',
          guarantorName: 'G Name',
          guarantorPhone: '0207778899',
          guarantorRelationship: 'Sister',
          photoFileName: 'p.jpg',
          photoMimeType: 'image/jpeg',
        },
      });
      const groupRecord = {
        id: 'group-kyc-p0',
        systemId: 'GRP-KYC-P0',
        name: 'Test Group',
        displayName: 'Test Group',
        community: 'Makola',
        memberIds: ['borrower-kyc-p0'],
        formedAt: new Date().toISOString(),
      };
      await saveGroup(groupRecord);
      const groupSpy = vi
        .spyOn(groupService, 'getGroupsForCollector')
        .mockImplementation(async (collectorId) =>
          collectorId === 'assigned-collector-p0' ? [groupRecord] : [],
        );

      // Legacy upload without ownerUserId linked to borrower-kyc-p0
      const legacyKyc = await saveUpload({
        purpose: 'borrower-photo',
        fileName: 'legacy.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 12,
        entityId: 'borrower-kyc-p0',
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(8)]),
      });

      try {
        expect((await apiRequest(`/uploads/${legacyKyc.id}`, { token: assignedCollectorToken })).status).toBe(200);
        expect((await apiRequest(`/uploads/${legacyKyc.id}`, { token: otherCollectorToken })).status).toBe(403);
        expect((await apiRequest(`/uploads/${legacyKyc.id}`, { token: officerToken })).status).toBe(200);
        expect((await apiRequest(`/uploads/${legacyKyc.id}`, { token: otherOfficerToken })).status).toBe(403);
        expect((await apiRequest(`/uploads/${legacyKyc.id}`, { token: superAdminToken })).status).toBe(200);
        expect(
          (await apiRequest(`/uploads/${legacyKyc.id}/delete`, { method: 'POST', token: assignedCollectorToken })).status,
        ).toBe(403);
      } finally {
        groupSpy.mockRestore();
      }
    });
  });

  describe('BUG-01: server-side borrower registration validation & uniqueness', () => {
    const officerToken = makeToken('officer-reg-p0', 'REGISTRATION_OFFICER');

    it('preserves valid 10-digit Voter ID with leading zero and optional businessName', async () => {
      const res = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0242001001',
          idType: 'VOTER_ID',
          idNumber: '0012345678',
          businessName: '',
        }),
      });
      expect(res.status).toBe(201);
    });

    it('rejects invalid Voter ID and over-length business fields', async () => {
      const badVoter = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0242001002',
          idType: 'VOTER_ID',
          idNumber: '12345',
        }),
      });
      expect(badVoter.status).toBe(422);

      const longBusinessAddress = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0242001003',
          idNumber: '0012345679',
          businessAddress: 'A'.repeat(31),
        }),
      });
      expect(longBusinessAddress.status).toBe(422);

      const longPremises = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0242001004',
          idNumber: '0012345680',
          businessPremisesNumber: 'B'.repeat(31),
        }),
      });
      expect(longPremises.status).toBe(422);
    });

    it('rejects duplicate phone (including +233 normalization), duplicate ID, and blacklisted borrowers', async () => {
      const dupPhone = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '+233242001001',
          idNumber: '0012345681',
          guarantorPhone: '0209998811',
        }),
      });
      expect(dupPhone.status).toBe(409);

      const dupId = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0242001005',
          idType: 'VOTER_ID',
          idNumber: '0012345678',
          guarantorPhone: '0209998812',
        }),
      });
      expect(dupId.status).toBe(409);

      const blacklisted: BorrowerRecord = {
        id: 'blacklisted-p0-1',
        fullName: 'Blocked Person',
        phone: '0249876543',
        idType: 'VOTER_ID',
        idNumber: '9988776655',
        status: BORROWER_STATUS.BLACKLISTED,
        hasActiveLoan: false,
        groupName: '',
        community: 'Makola',
        registeredAt: new Date().toISOString(),
        registeredByOfficerId: 'officer-reg-p0',
        profile: {
          dateOfBirth: '1990-01-01',
          gender: 'FEMALE',
          nationality: 'Ghanaian',
          houseAddress: 'House 1',
          gpsAddress: 'GA-100-1000',
          city: 'Makola',
          region: 'Greater Accra',
          district: 'Accra Metropolitan',
          businessName: '',
          businessAddress: 'Makola',
          typeOfWork: 'trader_provisions',
          guarantorName: 'G Name',
          guarantorPhone: '0201112233',
          guarantorRelationship: 'Sister',
          photoFileName: 'p.jpg',
          photoMimeType: 'image/jpeg',
        },
      };
      await saveBorrower(blacklisted);

      const blRes = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0249876543',
          idNumber: '0012345682',
          guarantorPhone: '0209998813',
        }),
      });
      expect(blRes.status).toBe(422);
    });

    it('rejects concurrent duplicate borrower registrations', async () => {
      const payload = validRegistrationPayload({
        phone: '0243334455',
        idNumber: '0099887766',
        guarantorPhone: '0209998814',
      });
      const [r1, r2] = await Promise.all([
        apiRequest('/borrowers', { method: 'POST', token: officerToken, body: payload }),
        apiRequest('/borrowers', { method: 'POST', token: officerToken, body: payload }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([201, 409]);
    });
  });

  describe('SEC-03: server-side logout revocation', () => {
    it('invalidates the session server-side on POST /auth/logout without affecting other users', async () => {
      const userAToken = makeToken('logout-user-a-p0', 'COLLECTOR', 1);
      const userBToken = makeToken('logout-user-b-p0', 'COLLECTOR', 1);

      expect((await apiRequest('/auth/session', { token: userAToken })).status).toBe(200);
      expect((await apiRequest('/auth/logout', { method: 'POST', token: userAToken })).status).toBe(200);

      // Replaying revoked token fails on protected routes
      expect((await apiRequest('/borrowers/check-phone?phone=0240000000', { token: userAToken })).status).toBe(401);

      // Unrelated user session remains valid
      expect((await apiRequest('/auth/session', { token: userBToken })).status).toBe(200);
    });

    it('rejects revoked token on a second Express app sharing the same process store (in-memory mode; not distributed)', async () => {
      const appB = createApp();
      const serverB = http.createServer(appB);
      await new Promise<void>((resolve) => {
        serverB.listen(0, '127.0.0.1', () => resolve());
      });
      const addressB = serverB.address() as AddressInfo;
      const baseUrlB = `http://127.0.0.1:${addressB.port}`;

      try {
        const token = makeToken('same-process-user-p0', 'COLLECTOR', 1);
        const logoutRes = await apiRequest('/auth/logout', { method: 'POST', token });
        expect(logoutRes.status).toBe(200);

        const instanceBRes = await fetch(`${baseUrlB}/borrowers/check-phone?phone=0240000000`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(instanceBRes.status).toBe(401);
      } finally {
        await new Promise<void>((resolve, reject) => {
          serverB.close((err) => (err ? reject(err) : resolve()));
        });
      }
    });

    it('persists session_version increment to PostgreSQL on logout, rejects stale tokens, and fails closed on DB errors', async () => {
      let persistedRow = {
        sessionVersion: 1,
        status: 'ACTIVE' as const,
        deletedAt: null as Date | null,
        role: 'COLLECTOR' as const,
      };
      let failDbReads = false;

      const dbEnabledSpy = vi.spyOn(dbClient, 'isDatabaseEnabled').mockReturnValue(true);
      const getDbSpy = vi.spyOn(dbClient, 'getDb').mockImplementation(() => {
        const fakeDb = {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => {
                  if (failDbReads) {
                    throw new Error('DB connection lost');
                  }
                  return [{ ...persistedRow }];
                },
              }),
            }),
          }),
          update: () => ({
            set: (patch: { sessionVersion?: number }) => ({
              where: async () => {
                if (typeof patch.sessionVersion === 'number') {
                  persistedRow = { ...persistedRow, sessionVersion: patch.sessionVersion };
                }
              },
            }),
          }),
        };
        return fakeDb as unknown as ReturnType<typeof dbClient.getDb>;
      });

      try {
        const staleSession = {
          userId: 'pg-user-p0',
          role: 'COLLECTOR' as const,
          expiresAt: Date.now() + 60_000,
          sessionVersion: 1,
          status: 'ACTIVE' as const,
        };

        await expect(assertSessionActive(staleSession)).resolves.toBeUndefined();
        await invalidateUserSessions('pg-user-p0');
        expect(persistedRow.sessionVersion).toBe(2);

        await expect(assertSessionActive(staleSession)).rejects.toThrow('Session has been revoked.');

        failDbReads = true;
        await expect(
          assertSessionActive({ ...staleSession, sessionVersion: 2 }),
        ).rejects.toThrow('DB connection lost');
      } finally {
        getDbSpy.mockRestore();
        dbEnabledSpy.mockRestore();
      }
    });
  });

  describe('SEC-04 & SEC-05: audit write restriction & actor spoofing prevention', () => {
    it('blocks AUDITOR from POST /audit while preserving GET /audit-log and SUPER_ADMIN audit', async () => {
      const auditorToken = makeToken('auditor-write-p0', 'AUDITOR');
      const superAdminToken = makeToken('super-admin-audit-p0', 'SUPER_ADMIN');

      const denied = await apiRequest('/audit', {
        method: 'POST',
        token: auditorToken,
        body: { action: 'fake.event', targetEntityId: 'loan-1', targetEntityType: 'loan' },
      });
      expect(denied.status).toBe(403);

      expect((await apiRequest('/audit-log', { token: auditorToken })).status).toBe(200);

      const allowed = await apiRequest('/audit', {
        method: 'POST',
        token: superAdminToken,
        body: { action: 'admin.verified', targetEntityId: 'sys-1', targetEntityType: 'system' },
      });
      expect(allowed.status).toBe(201);
    });

    it('disregards spoofed actorUserId / registeredByOfficerId and records authenticated actor', async () => {
      const officerToken = makeToken('real-officer-p0', 'REGISTRATION_OFFICER');
      const regRes = await apiRequest('/borrowers', {
        method: 'POST',
        token: officerToken,
        body: validRegistrationPayload({
          phone: '0245556677',
          idNumber: '0055667788',
          guarantorPhone: '0209998815',
          registeredByOfficerId: 'spoofed-officer-id',
        }),
      });
      expect(regRes.status).toBe(201);
      const borrowerId = (regRes.json?.data as { id: string }).id;
      const entries = await listAuditEntries();
      const matching = entries.find((e) => e.targetEntityId === borrowerId);
      expect(matching?.actorId).toBe('real-officer-p0');
    });
  });
});
