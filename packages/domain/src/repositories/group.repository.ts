import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { BORROWER_STATUS } from '@wilms/shared-contracts';
import { getDb } from '../db/client.js';
import {
  groupFormationQueue,
  groupSequenceCounters,
  groups,
} from '../db/schema/groups.js';
import type { GroupRecord } from '../db/store.js';

import { localIsoDate } from '../domain/reconciliation/weekday.js';

export interface GroupListStats {
  collectedPesewas: number;
  disbursedPesewas: number;
  expectedPesewas: number;
  outstandingPesewas: number;
  activeMembers: number;
}

function rowToRecord(row: typeof groups.$inferSelect, memberIds: string[]): GroupRecord {
  return {
    id: row.id,
    systemId: row.systemId,
    name: row.name,
    displayName: row.displayName,
    community: row.community,
    communityId: row.communityId ?? undefined,
    memberIds,
    formedAt: row.formedAt.toISOString(),
  };
}

export async function saveGroup(record: GroupRecord): Promise<GroupRecord> {
  const db = getDb();
  await db.insert(groups).values({
    id: record.id,
    systemId: record.systemId,
    name: record.name,
    displayName: record.displayName,
    community: record.community,
    communityId: record.communityId ?? null,
    formedAt: new Date(record.formedAt),
    status: 'ACTIVE',
  });

  return record;
}

export async function listGroups(): Promise<GroupRecord[]> {
  const db = getDb();
  const rows = await db.select().from(groups);
  return rows.map((row) => rowToRecord(row, []));
}

export async function getApprovedQueue(community: string) {
  const db = getDb();
  const key = community.trim().toLowerCase();
  const rows = await db
    .select()
    .from(groupFormationQueue)
    .where(eq(sql`lower(${groupFormationQueue.community})`, key));

  return rows.map((row) => ({
    borrowerId: row.borrowerId,
    fullName: row.fullName,
    community: row.community,
    approvedAt: row.approvedAt.toISOString(),
  }));
}

export async function setApprovedQueue(
  community: string,
  queue: { borrowerId: string; fullName: string; community: string; approvedAt: string }[],
): Promise<void> {
  const db = getDb();
  const key = community.trim().toLowerCase();

  await db.delete(groupFormationQueue).where(eq(sql`lower(${groupFormationQueue.community})`, key));

  if (queue.length === 0) {
    return;
  }

  await db.insert(groupFormationQueue).values(
    queue.map((entry) => ({
      community: entry.community,
      borrowerId: entry.borrowerId,
      fullName: entry.fullName,
      approvedAt: new Date(entry.approvedAt),
    })),
  );
}

export async function nextGroupSequence(monthKey: string): Promise<number> {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(groupSequenceCounters)
    .where(eq(groupSequenceCounters.monthKey, monthKey))
    .limit(1);

  const next = (existing?.lastSequence ?? 0) + 1;

  if (existing) {
    await db
      .update(groupSequenceCounters)
      .set({ lastSequence: next })
      .where(eq(groupSequenceCounters.monthKey, monthKey));
  } else {
    await db.insert(groupSequenceCounters).values({ monthKey, lastSequence: next });
  }

  return next;
}

export function nextGroupId(): string {
  return uuidv7();
}

export async function getGroupListStats(): Promise<Map<string, GroupListStats>> {
  const db = getDb();
  const todayAccra = localIsoDate();

  const [memberRows, paymentRows, loanRows, scheduleRows] = await Promise.all([
    db.execute(sql`
      SELECT
        gm.group_id AS group_id,
        COUNT(DISTINCT CASE WHEN b.status = ${BORROWER_STATUS.APPROVED} THEN b.id END)::int AS active_members
      FROM group_members gm
      LEFT JOIN borrowers b ON b.id = gm.borrower_id AND b.deleted_at IS NULL
      WHERE gm.removed_at IS NULL
      GROUP BY gm.group_id
    `),
    db.execute(sql`
      SELECT
        gm.group_id AS group_id,
        COALESCE(SUM(p.amount_pesewas), 0)::bigint AS collected_pesewas
      FROM group_members gm
      INNER JOIN payments p ON p.borrower_id = gm.borrower_id
      WHERE gm.removed_at IS NULL
        AND p.status = 'CONFIRMED'
      GROUP BY gm.group_id
    `),
    db.execute(sql`
      SELECT
        gm.group_id AS group_id,
        COALESCE(SUM(ROUND(
          CASE
            WHEN l.disbursed_amount > 0 THEN l.disbursed_amount * 100
            ELSE l.principal_amount * 100
          END
        )), 0)::bigint AS disbursed_pesewas,
        COALESCE(SUM(ROUND(
          CASE
            WHEN l.external_status IN ('ACTIVE', 'DEFAULTED') THEN l.loan_balance * 100
            ELSE 0
          END
        )), 0)::bigint AS outstanding_pesewas
      FROM group_members gm
      INNER JOIN loans l ON l.borrower_id = gm.borrower_id
      WHERE gm.removed_at IS NULL
        AND l.deleted_at IS NULL
        AND l.lifecycle_status IN ('DISBURSED', 'ACTIVE', 'COMPLETED', 'DEFAULTED', 'WRITTEN_OFF')
      GROUP BY gm.group_id
    `),
    db.execute(sql`
      SELECT
        gm.group_id AS group_id,
        COALESCE(SUM(ROUND(ls.installment_amount * 100)), 0)::bigint AS expected_pesewas
      FROM group_members gm
      INNER JOIN loans l ON l.borrower_id = gm.borrower_id
      INNER JOIN loan_schedules ls ON ls.loan_id = l.id
      WHERE gm.removed_at IS NULL
        AND l.deleted_at IS NULL
        AND l.lifecycle_status IN ('DISBURSED', 'ACTIVE', 'COMPLETED', 'DEFAULTED')
        AND l.external_status IN ('ACTIVE', 'COMPLETED', 'DEFAULTED')
        AND ls.status IN ('PENDING', 'PAID', 'MISSED', 'OVERDUE')
        AND ls.due_date <= ${todayAccra}
      GROUP BY gm.group_id
    `),
  ]);

  const stats = new Map<string, GroupListStats>();
  const ensure = (groupId: string): GroupListStats => {
    let entry = stats.get(groupId);
    if (!entry) {
      entry = {
        collectedPesewas: 0,
        disbursedPesewas: 0,
        expectedPesewas: 0,
        outstandingPesewas: 0,
        activeMembers: 0,
      };
      stats.set(groupId, entry);
    }
    return entry;
  };

  for (const row of memberRows.rows as Array<{ group_id: string; active_members: number }>) {
    ensure(row.group_id).activeMembers = Number(row.active_members ?? 0);
  }
  for (const row of paymentRows.rows as Array<{ group_id: string; collected_pesewas: string | number }>) {
    ensure(row.group_id).collectedPesewas = Number(row.collected_pesewas ?? 0);
  }
  for (const row of loanRows.rows as Array<{
    group_id: string;
    disbursed_pesewas: string | number;
    outstanding_pesewas: string | number;
  }>) {
    const entry = ensure(row.group_id);
    entry.disbursedPesewas = Number(row.disbursed_pesewas ?? 0);
    entry.outstandingPesewas = Number(row.outstanding_pesewas ?? 0);
  }
  for (const row of scheduleRows.rows as Array<{ group_id: string; expected_pesewas: string | number }>) {
    ensure(row.group_id).expectedPesewas = Number(row.expected_pesewas ?? 0);
  }

  return stats;
}
