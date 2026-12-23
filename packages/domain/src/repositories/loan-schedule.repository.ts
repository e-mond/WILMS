import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';
import type { WilmsDb } from '../db/client.js';
import { getDb } from '../db/client.js';
import { loanSchedules } from '../db/schema/loan-schedules.js';
import { pesewasToDecimal } from '../domain/money.js';
import type { ScheduleWeekDraft } from '../domain/loan/schedule.js';
import { buildRolloverWeekDrafts } from '../domain/loan/schedule-rollover.js';
import type { RepaymentCadence } from '../domain/loan/schedule-cadence.js';

export async function insertScheduleWeeks(
  loanId: string,
  weeks: ScheduleWeekDraft[],
  tx: WilmsDb = getDb(),
) {
  if (weeks.length === 0) {
    return;
  }

  await tx.insert(loanSchedules).values(
    weeks.map((week) => ({
      loanId,
      weekNumber: week.weekNumber,
      dueDate: week.dueDate,
      installmentAmount: pesewasToDecimal(week.amountPesewas),
      status: week.status,
    })),
  );
}

export async function listScheduleWeeks(loanId: string, tx: WilmsDb = getDb()) {
  return tx
    .select()
    .from(loanSchedules)
    .where(eq(loanSchedules.loanId, loanId))
    .orderBy(loanSchedules.weekNumber);
}

/** Batch lookup of all payable schedule weeks (MISSED or PENDING due on/before date). */
export async function listPayableScheduleWeeksForLoans(
  loanIds: string[],
  referenceDate: string,
  tx: WilmsDb = getDb(),
) {
  if (loanIds.length === 0) {
    return [];
  }

  return tx
    .select({
      loanId: loanSchedules.loanId,
      weekNumber: loanSchedules.weekNumber,
      dueDate: loanSchedules.dueDate,
      status: loanSchedules.status,
      installmentAmount: loanSchedules.installmentAmount,
    })
    .from(loanSchedules)
    .where(
      and(
        inArray(loanSchedules.loanId, loanIds),
        or(
          eq(loanSchedules.status, 'MISSED'),
          and(eq(loanSchedules.status, 'PENDING'), lte(loanSchedules.dueDate, referenceDate)),
        ),
      ),
    )
    .orderBy(loanSchedules.loanId, loanSchedules.weekNumber);
}

/** Batch lookup of schedule weeks due on a date for many loans (collector dashboard). */
export async function listScheduleWeeksForLoansOnDate(
  loanIds: string[],
  dueDate: string,
  tx: WilmsDb = getDb(),
) {
  if (loanIds.length === 0) {
    return [];
  }

  return tx
    .select({
      loanId: loanSchedules.loanId,
      weekNumber: loanSchedules.weekNumber,
      dueDate: loanSchedules.dueDate,
      status: loanSchedules.status,
      installmentAmount: loanSchedules.installmentAmount,
    })
    .from(loanSchedules)
    .where(and(inArray(loanSchedules.loanId, loanIds), eq(loanSchedules.dueDate, dueDate)));
}

export async function markWeekPaid(
  input: {
    loanId: string;
    weekNumber: number;
    expectedVersion: number;
  },
  tx: WilmsDb = getDb(),
) {
  const result = await tx
    .update(loanSchedules)
    .set({
      status: 'PAID',
      paidAt: new Date(),
      updatedAt: new Date(),
      version: input.expectedVersion + 1,
    })
    .where(
      and(
        eq(loanSchedules.loanId, input.loanId),
        eq(loanSchedules.weekNumber, input.weekNumber),
        eq(loanSchedules.version, input.expectedVersion),
      ),
    )
    .returning();

  if (result.length === 0) {
    throw new Error('CONFLICT:Schedule week was modified by another request.');
  }

  return result[0]!;
}

/** Explicit collector mark of a PENDING week as MISSED (same-day collection sheet). */
export async function markWeekMissed(
  input: {
    loanId: string;
    weekNumber: number;
    expectedVersion: number;
  },
  tx: WilmsDb = getDb(),
) {
  const result = await tx
    .update(loanSchedules)
    .set({
      status: 'MISSED',
      updatedAt: new Date(),
      version: input.expectedVersion + 1,
    })
    .where(
      and(
        eq(loanSchedules.loanId, input.loanId),
        eq(loanSchedules.weekNumber, input.weekNumber),
        eq(loanSchedules.version, input.expectedVersion),
      ),
    )
    .returning();

  if (result.length === 0) {
    throw new Error('CONFLICT:Schedule week was modified by another request.');
  }

  return result[0]!;
}

/**
 * Reverts a PAID schedule week after payment reversal.
 * Status: MISSED if due date is before reference date, otherwise PENDING (per B-ARCH-03).
 */
export async function revertWeekPaid(
  input: {
    loanId: string;
    weekNumber: number;
    expectedVersion: number;
    referenceDate: string;
  },
  tx: WilmsDb = getDb(),
) {
  const [week] = await tx
    .select()
    .from(loanSchedules)
    .where(
      and(eq(loanSchedules.loanId, input.loanId), eq(loanSchedules.weekNumber, input.weekNumber)),
    )
    .limit(1);

  if (!week || week.status !== 'PAID') {
    throw new Error('VALIDATION:Schedule week is not in a reversible PAID state.');
  }

  const restoredStatus = week.dueDate < input.referenceDate ? 'MISSED' : 'PENDING';

  const result = await tx
    .update(loanSchedules)
    .set({
      status: restoredStatus,
      paidAt: null,
      updatedAt: new Date(),
      version: input.expectedVersion + 1,
    })
    .where(
      and(
        eq(loanSchedules.loanId, input.loanId),
        eq(loanSchedules.weekNumber, input.weekNumber),
        eq(loanSchedules.version, input.expectedVersion),
      ),
    )
    .returning();

  if (result.length === 0) {
    throw new Error('CONFLICT:Schedule week was modified by another request.');
  }

  return result[0]!;
}

export async function updateScheduleWeekDueDate(
  input: {
    loanId: string;
    weekNumber: number;
    dueDate: string;
  },
  tx: WilmsDb = getDb(),
) {
  await tx
    .update(loanSchedules)
    .set({
      dueDate: input.dueDate,
      updatedAt: new Date(),
    })
    .where(and(eq(loanSchedules.loanId, input.loanId), eq(loanSchedules.weekNumber, input.weekNumber)));
}

function addGraceDays(isoDate: string, graceDays: number): string {
  if (graceDays <= 0) {
    return isoDate;
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + graceDays);
  return date.toISOString().slice(0, 10);
}

export interface NewlyMissedWeek {
  weekNumber: number;
  dueDate: string;
}

export async function applyMissedWeekMarking(
  loanId: string,
  referenceDate: string,
  graceDays = 0,
  tx: WilmsDb = getDb(),
): Promise<NewlyMissedWeek[]> {
  const weeks = await listScheduleWeeks(loanId, tx);
  const newlyMissed: NewlyMissedWeek[] = [];

  for (const week of weeks) {
    const missedThreshold = addGraceDays(week.dueDate, graceDays);
    if (week.status === 'PENDING' && missedThreshold < referenceDate) {
      await tx
        .update(loanSchedules)
        .set({ status: 'MISSED', updatedAt: new Date(), version: week.version + 1 })
        .where(
          and(
            eq(loanSchedules.loanId, loanId),
            eq(loanSchedules.weekNumber, week.weekNumber),
            eq(loanSchedules.version, week.version),
          ),
        );
      newlyMissed.push({ weekNumber: week.weekNumber, dueDate: week.dueDate });
    }
  }

  return newlyMissed;
}

export async function ensureMissedPaymentRolloverWeeks(
  loanId: string,
  input: {
    durationWeeks: number;
    weeklyPaymentPesewas: number;
    allowRollovers: boolean;
    cadence?: RepaymentCadence;
    holidayDates?: Iterable<string>;
  },
  tx: WilmsDb = getDb(),
): Promise<number> {
  const weeks = await listScheduleWeeks(loanId, tx);
  const drafts = buildRolloverWeekDrafts({
    existingWeeks: weeks,
    durationWeeks: input.durationWeeks,
    weeklyPaymentPesewas: input.weeklyPaymentPesewas,
    allowRollovers: input.allowRollovers,
    cadence: input.cadence,
    holidayDates: input.holidayDates,
  });

  if (drafts.length === 0) {
    return 0;
  }

  await insertScheduleWeeks(loanId, drafts, tx);
  return drafts.length;
}

/** Batch lookup of all schedule weeks for multiple loans (avoids N+1 queries). */
export async function listScheduleWeeksForLoans(
  loanIds: string[],
  tx: WilmsDb = getDb(),
) {
  if (loanIds.length === 0) {
    return [];
  }

  return tx
    .select({
      loanId: loanSchedules.loanId,
      weekNumber: loanSchedules.weekNumber,
      dueDate: loanSchedules.dueDate,
      installmentAmount: loanSchedules.installmentAmount,
      status: loanSchedules.status,
      paidAt: loanSchedules.paidAt,
    })
    .from(loanSchedules)
    .where(inArray(loanSchedules.loanId, loanIds))
    .orderBy(loanSchedules.loanId, loanSchedules.weekNumber);
}

/**
 * Sum expected scheduled instalments (in pesewas) for eligible loans within [startIso, endIso].
 * Excludes deleted, rejected, cancelled, written-off, and undisbursed loans, as well as SKIPPED weeks.
 */
export async function sumScheduledDueInRangePesewas(
  startIso: string,
  endIso: string,
  options: { collectorId?: string } = {},
  tx: WilmsDb = getDb(),
): Promise<number> {
  const collectorFilter = options.collectorId
    ? sql`AND EXISTS (
        SELECT 1
        FROM group_members gm
        INNER JOIN groups g ON g.id = gm.group_id AND g.deleted_at IS NULL
        WHERE gm.borrower_id = l.borrower_id
          AND gm.removed_at IS NULL
          AND g.collector_user_id = ${options.collectorId}
      )`
    : sql``;

  const result = await tx.execute(sql`
    SELECT COALESCE(SUM(ROUND(ls.installment_amount * 100)), 0)::bigint AS total_pesewas
    FROM loan_schedules ls
    INNER JOIN loans l ON l.id = ls.loan_id
    WHERE l.deleted_at IS NULL
      AND l.lifecycle_status IN ('DISBURSED', 'ACTIVE', 'COMPLETED', 'DEFAULTED')
      AND l.external_status IN ('ACTIVE', 'COMPLETED', 'DEFAULTED')
      AND ls.status IN ('PENDING', 'PAID', 'MISSED', 'OVERDUE')
      AND ls.due_date >= ${startIso}
      AND ls.due_date <= ${endIso}
      ${collectorFilter}
  `);

  const row = result.rows[0] as { total_pesewas?: string | number } | undefined;
  return Number(row?.total_pesewas ?? 0);
}
