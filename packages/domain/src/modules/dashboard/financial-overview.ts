import { BORROWER_STATUS } from '@wilms/shared-contracts';
import { sql } from 'drizzle-orm';
import { countBorrowers, listPayments } from '../../db/persistence.js';
import { isDatabaseEnabled, getDb } from '../../db/client.js';
import { isUndefinedTableError } from '../../lib/db-errors.js';
import { computeLoanPortfolioTotals } from '../../domain/loan-pool/portfolio-totals.js';
import { listLoanPools } from '../loan-pools/service.js';
import { getExpenseSummary } from '../expenses/service.js';
import { getSettings } from '../settings/service.js';
import * as loanRepo from '../../repositories/loan.repository.js';
import * as paymentRepo from '../../repositories/payment.repository.js';
import * as scheduleRepo from '../../repositories/loan-schedule.repository.js';
import { decimalToPesewas } from '../../domain/money.js';
import { addDaysIso, localIsoDate } from '../../domain/reconciliation/weekday.js';

export interface DashboardFinancialOverview {
  capital: {
    totalCapitalAvailablePesewas: number;
    totalCapitalInjectedPesewas: number;
    currentAvailableBalancePesewas: number;
  };
  lending: {
    totalLoanAmountDisbursedPesewas: number;
    totalActiveLoans: number;
    totalClosedLoans: number;
  };
  collections: {
    totalAmountCollectedPesewas: number;
    collectedThisWeekPesewas: number;
    netCollectionsAfterExpensesPesewas: number;
    outstandingBalancePesewas: number;
    amountDueThisWeekPesewas: number;
    amountDueToDatePesewas?: number;
    overdueAmountPesewas: number;
    collectionRatePercent: number;
  };
  adminFees: {
    totalAdminFeesExpectedPesewas: number;
    totalAdminFeesCollectedPesewas: number;
    outstandingAdminFeesPesewas: number;
  };
  expenses: {
    totalExpensesPesewas: number;
    operationalCostsPesewas: number;
    cashOutflowPesewas: number;
    submittedPesewas: number;
    approvedPesewas: number;
    pendingPesewas: number;
    rejectedPesewas: number;
  };
  cashFlow: {
    moneyIn: {
      loanCollectionsPesewas: number;
      adminFeesPesewas: number;
      capitalDepositsPesewas: number;
      otherIncomePesewas: number;
      totalPesewas: number;
    };
    moneyOut: {
      loanDisbursementsPesewas: number;
      operationalExpensesPesewas: number;
      refundsPesewas: number;
      adjustmentsPesewas: number;
      totalPesewas: number;
    };
    netPositionPesewas: number;
    netOperatingCashPesewas: number;
  };
  ledgerSource: {
    pools: 'loan_pools';
    collections: 'payments_confirmed_excluding_reversed';
    expenses: 'expenses_approved';
    adminFees: 'borrower_admin_fees';
    note: string;
  };
}

async function sumAdminFeesCollected(): Promise<number> {
  if (!isDatabaseEnabled()) {
    return 0;
  }

  try {
    const db = getDb();
    const result = await db.execute(sql`
      SELECT COALESCE(SUM(amount_pesewas), 0)::int AS total
      FROM borrower_admin_fees
    `);
    const row = result.rows[0] as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  } catch (error) {
    if (isUndefinedTableError(error)) {
      return 0;
    }
    throw error;
  }
}

export function calculateLoanOverduePesewas(input: {
  externalStatus: string;
  loanBalancePesewas: number;
  scheduleWeeks: Array<{
    dueDate: string;
    status: string;
    amountPesewas: number;
    paidPesewas?: number;
  }>;
  todayIso: string;
}): number {
  if (input.externalStatus !== 'ACTIVE' && input.externalStatus !== 'DEFAULTED') {
    return 0;
  }
  const balance = Math.max(0, input.loanBalancePesewas);
  if (balance <= 0) {
    return 0;
  }

  if (input.scheduleWeeks.length === 0) {
    return input.externalStatus === 'DEFAULTED' ? balance : 0;
  }

  const pastDuePesewas = input.scheduleWeeks
    .filter(
      (week) =>
        week.status === 'MISSED' ||
        week.status === 'OVERDUE' ||
        (week.status === 'PENDING' && week.dueDate < input.todayIso),
    )
    .reduce(
      (sum, week) => sum + Math.max(0, week.amountPesewas - Math.max(0, week.paidPesewas ?? 0)),
      0,
    );

  return Math.min(balance, pastDuePesewas);
}

export function calculateWeeklyCollectionRatePercent(
  collectedToDatePesewas: number,
  expectedToDatePesewas: number,
): number {
  if (expectedToDatePesewas <= 0) {
    return 0;
  }
  return Math.min(100, Math.round((collectedToDatePesewas / expectedToDatePesewas) * 100));
}

export function computeWeeklyCollectionSummary(input: {
  referenceDateIso: string;
  schedules: Array<{
    dueDate: string;
    status: string;
    installmentPesewas: number;
    loanExternalStatus?: string;
  }>;
  payments: Array<{
    paymentDate: string;
    amountPesewas: number;
    status?: string;
  }>;
}): {
  weekStart: string;
  weekEnd: string;
  amountDueThisWeekPesewas: number;
  amountDueToDatePesewas: number;
  collectedThisWeekPesewas: number;
  collectionRatePercent: number;
} {
  const refDate = new Date(`${input.referenceDateIso}T00:00:00Z`);
  const weekStart = addDaysIso(input.referenceDateIso, -refDate.getUTCDay());
  const weekEnd = addDaysIso(weekStart, 6);

  let amountDueThisWeekPesewas = 0;
  let amountDueToDatePesewas = 0;

  for (const row of input.schedules) {
    if (
      row.loanExternalStatus !== undefined &&
      row.loanExternalStatus !== 'ACTIVE' &&
      row.loanExternalStatus !== 'COMPLETED' &&
      row.loanExternalStatus !== 'DEFAULTED'
    ) {
      continue;
    }
    if (
      row.status !== 'PENDING' &&
      row.status !== 'PAID' &&
      row.status !== 'MISSED' &&
      row.status !== 'OVERDUE'
    ) {
      continue;
    }
    if (row.dueDate >= weekStart && row.dueDate <= weekEnd) {
      amountDueThisWeekPesewas += row.installmentPesewas;
      if (row.dueDate <= input.referenceDateIso) {
        amountDueToDatePesewas += row.installmentPesewas;
      }
    }
  }

  const collectedThisWeekPesewas = input.payments
    .filter(
      (payment) =>
        (payment.status === undefined || payment.status === 'CONFIRMED') &&
        payment.paymentDate >= weekStart &&
        payment.paymentDate <= input.referenceDateIso,
    )
    .reduce((sum, payment) => sum + payment.amountPesewas, 0);

  return {
    weekStart,
    weekEnd,
    amountDueThisWeekPesewas,
    amountDueToDatePesewas,
    collectedThisWeekPesewas,
    collectionRatePercent: calculateWeeklyCollectionRatePercent(
      collectedThisWeekPesewas,
      amountDueToDatePesewas,
    ),
  };
}

/**
 * Single source of truth for executive KPIs:
 * - Pool capital / outstanding / disbursed / collected come from loan_pools aggregates
 * - Collections exclude reversed payments
 * - Expenses reduce operating cash only (never loan principal or pool capital)
 * - Weekly collection rate compares week-to-date scheduled due vs week-to-date confirmed collections
 */
export async function buildDashboardFinancialOverview(): Promise<DashboardFinancialOverview> {
  const todayAccra = localIsoDate();
  const todayDate = new Date(`${todayAccra}T00:00:00Z`);
  const weekStart = addDaysIso(todayAccra, -todayDate.getUTCDay());
  const weekEnd = addDaysIso(weekStart, 6);

  let totalCollectedPesewas = 0;
  let collectedThisWeekPesewas = 0;

  if (isDatabaseEnabled()) {
    // SQL aggregates — never truncate via listPayments 2000-row default.
    [totalCollectedPesewas, collectedThisWeekPesewas] = await Promise.all([
      paymentRepo.sumConfirmedPaymentsPesewas(),
      paymentRepo.sumConfirmedPaymentsInPaymentDateRangePesewas(weekStart, todayAccra),
    ]);
  } else {
    const payments = await listPayments();
    totalCollectedPesewas = payments.reduce((sum, payment) => sum + payment.amountPesewas, 0);
    collectedThisWeekPesewas = payments
      .filter((payment) => payment.paymentDate >= weekStart && payment.paymentDate <= todayAccra)
      .reduce((sum, payment) => sum + payment.amountPesewas, 0);
  }

  let poolSummary = {
    totalPoolFundsPesewas: 0,
    totalDisbursedPesewas: 0,
    totalCollectedPesewas: 0,
    totalOutstandingPesewas: 0,
  };
  let activeLoans = 0;
  let closedLoans = 0;
  let amountDueThisWeekPesewas = 0;
  let amountDueToDatePesewas = 0;
  let overdueAmountPesewas = 0;

  if (isDatabaseEnabled()) {
    try {
      const pools = await listLoanPools();
      poolSummary = pools.summary;
    } catch {
      poolSummary = {
        totalPoolFundsPesewas: 0,
        totalDisbursedPesewas: 0,
        totalCollectedPesewas: 0,
        totalOutstandingPesewas: 0,
      };
    }

    const [loans, scheduledWeekDue, scheduledDueToDate] = await Promise.all([
      loanRepo.listLoans(),
      scheduleRepo.sumScheduledDueInRangePesewas(weekStart, weekEnd),
      todayAccra < weekEnd
        ? scheduleRepo.sumScheduledDueInRangePesewas(weekStart, todayAccra)
        : Promise.resolve(0),
    ]);
    amountDueThisWeekPesewas = scheduledWeekDue;
    amountDueToDatePesewas = todayAccra < weekEnd ? scheduledDueToDate : scheduledWeekDue;

    const openLoans = loans.filter(
      (loan) => loan.externalStatus === 'ACTIVE' || loan.externalStatus === 'DEFAULTED',
    );
    const scheduleWeeks = await scheduleRepo.listScheduleWeeksForLoans(
      openLoans.map((loan) => loan.id),
    );
    const weeksByLoan = new Map<string, Array<{ dueDate: string; status: string; amountPesewas: number }>>();
    for (const week of scheduleWeeks) {
      const entry = {
        dueDate: week.dueDate,
        status: week.status,
        amountPesewas: decimalToPesewas(week.installmentAmount),
      };
      const existing = weeksByLoan.get(week.loanId);
      if (existing) {
        existing.push(entry);
      } else {
        weeksByLoan.set(week.loanId, [entry]);
      }
    }

    for (const loan of loans) {
      if (loan.externalStatus === 'ACTIVE') {
        activeLoans += 1;
      }

      if (
        loan.externalStatus === 'COMPLETED' ||
        loan.externalStatus === 'WRITTEN_OFF'
      ) {
        closedLoans += 1;
      }

      if (loan.externalStatus === 'ACTIVE' || loan.externalStatus === 'DEFAULTED') {
        overdueAmountPesewas += calculateLoanOverduePesewas({
          externalStatus: loan.externalStatus,
          loanBalancePesewas: decimalToPesewas(loan.loanBalance),
          scheduleWeeks: weeksByLoan.get(loan.id) ?? [],
          todayIso: todayAccra,
        });
      }
    }
  }

  // Prefer pool aggregates; fall back to loan portfolio only when pools are empty.
  const loanTotals = isDatabaseEnabled()
    ? await computeLoanPortfolioTotals()
    : { totalDisbursedPesewas: 0, totalCollectedPesewas: 0, totalOutstandingPesewas: 0 };

  const poolsHaveCapital = poolSummary.totalPoolFundsPesewas > 0 || poolSummary.totalDisbursedPesewas > 0;
  if (!poolsHaveCapital) {
    poolSummary = {
      ...poolSummary,
      totalDisbursedPesewas: loanTotals.totalDisbursedPesewas,
      totalCollectedPesewas: loanTotals.totalCollectedPesewas,
      totalOutstandingPesewas: loanTotals.totalOutstandingPesewas,
    };
  }

  // Prefer confirmed payments sum when available; fall back to pool collected.
  const collectionsPesewas =
    totalCollectedPesewas > 0 ? totalCollectedPesewas : poolSummary.totalCollectedPesewas;

  const outstandingBalancePesewas = poolSummary.totalOutstandingPesewas;
  const collectionRatePercent = calculateWeeklyCollectionRatePercent(
    collectedThisWeekPesewas,
    amountDueToDatePesewas,
  );

  const settings = await getSettings();
  const approvedBorrowerCount = await countBorrowers(BORROWER_STATUS.APPROVED);
  const adminFeesCollectedPesewas = await sumAdminFeesCollected();
  const adminFeesExpectedPesewas = approvedBorrowerCount * settings.adminFeePesewas;
  const adminFeesOutstandingPesewas = Math.max(0, adminFeesExpectedPesewas - adminFeesCollectedPesewas);

  const expenseSummary = await getExpenseSummary({ referenceDate: todayAccra });
  const totalExpensesPesewas = expenseSummary.yearPesewas;
  // Operating cash only — expenses never reduce loan principal or pool capital.
  const netOperatingCashPesewas =
    collectionsPesewas + adminFeesCollectedPesewas - totalExpensesPesewas;
  const netCollectionsAfterExpensesPesewas = Math.max(0, collectionsPesewas - totalExpensesPesewas);

  const moneyInCollections = collectionsPesewas;
  const moneyInAdminFees = adminFeesCollectedPesewas;
  const moneyInCapital = poolSummary.totalPoolFundsPesewas;
  const moneyInTotal = moneyInCollections + moneyInAdminFees + moneyInCapital;

  const moneyOutDisbursements = poolSummary.totalDisbursedPesewas;
  const moneyOutExpenses = totalExpensesPesewas;
  const moneyOutTotal = moneyOutDisbursements + moneyOutExpenses;

  return {
    capital: {
      totalCapitalAvailablePesewas: poolSummary.totalPoolFundsPesewas,
      // Capital injected = funded pool capital (not capital + disbursed double-count).
      totalCapitalInjectedPesewas: poolSummary.totalPoolFundsPesewas,
      currentAvailableBalancePesewas: Math.max(
        0,
        poolSummary.totalPoolFundsPesewas - poolSummary.totalOutstandingPesewas,
      ),
    },
    lending: {
      totalLoanAmountDisbursedPesewas: poolSummary.totalDisbursedPesewas,
      totalActiveLoans: activeLoans,
      totalClosedLoans: closedLoans,
    },
    collections: {
      totalAmountCollectedPesewas: collectionsPesewas,
      collectedThisWeekPesewas,
      netCollectionsAfterExpensesPesewas,
      outstandingBalancePesewas,
      amountDueThisWeekPesewas,
      amountDueToDatePesewas,
      overdueAmountPesewas,
      collectionRatePercent,
    },
    adminFees: {
      totalAdminFeesExpectedPesewas: adminFeesExpectedPesewas,
      totalAdminFeesCollectedPesewas: adminFeesCollectedPesewas,
      outstandingAdminFeesPesewas: adminFeesOutstandingPesewas,
    },
    expenses: {
      totalExpensesPesewas: totalExpensesPesewas,
      operationalCostsPesewas: expenseSummary.monthPesewas,
      cashOutflowPesewas: expenseSummary.weekPesewas,
      submittedPesewas: expenseSummary.submittedPesewas,
      approvedPesewas: expenseSummary.approvedPesewas,
      pendingPesewas: expenseSummary.pendingPesewas,
      rejectedPesewas: expenseSummary.rejectedPesewas,
    },
    cashFlow: {
      moneyIn: {
        loanCollectionsPesewas: moneyInCollections,
        adminFeesPesewas: moneyInAdminFees,
        capitalDepositsPesewas: moneyInCapital,
        otherIncomePesewas: 0,
        totalPesewas: moneyInTotal,
      },
      moneyOut: {
        loanDisbursementsPesewas: moneyOutDisbursements,
        operationalExpensesPesewas: moneyOutExpenses,
        refundsPesewas: 0,
        adjustmentsPesewas: 0,
        totalPesewas: moneyOutTotal,
      },
      netPositionPesewas: moneyInTotal - moneyOutTotal,
      netOperatingCashPesewas,
    },
    ledgerSource: {
      pools: 'loan_pools',
      collections: 'payments_confirmed_excluding_reversed',
      expenses: 'expenses_approved',
      adminFees: 'borrower_admin_fees',
      note: 'Expenses reduce netOperatingCash only; pool capital and loan principal are unaffected.',
    },
  };
}
