import type { BillGroup, BillJson, BillShareJson } from './api.js';

export const BILL_GROUP_ORDER: readonly BillGroup[] = ['bills', 'apps', 'commitments'];

export const BILL_GROUP_LABEL: Record<BillGroup, string> = {
  bills: 'Bills',
  apps: 'Apps',
  commitments: 'Commitments'
};

export function frequencyLabel(period: number): string {
  if (period === 1) return 'Monthly';
  if (period === 12) return 'Yearly';
  return `Every ${period} months`;
}

export function monthlyFromCharge(chargeCents: number, period: number, share: BillShareJson | null): number {
  const num = share?.numerator ?? 1;
  const den = share?.denominator ?? 1;
  const months = period > 0 ? period : 1;
  return Math.round((chargeCents * num) / den / months);
}

export function shareCaption(bill: Pick<BillJson, 'shared' | 'share_of' | 'charge_cents' | 'amount_cents'>): string | null {
  if (!bill.shared && !bill.share_of) return null;
  const share = bill.share_of;
  if (share && (share.numerator !== 1 || share.denominator !== 1)) {
    return `Shared — your share ${share.numerator}/${share.denominator}`;
  }
  return 'Shared';
}

export function shareRowHint(bill: Pick<BillJson, 'shared' | 'share_of' | 'charge_cents' | 'amount_cents' | 'period_months'>): string | null {
  if (!bill.shared && !bill.share_of) return null;
  const period = bill.period_months || 1;
  const chargeMonthly = Math.round(bill.charge_cents / period);
  return `Charge ${(chargeMonthly / 100).toFixed(2)}/mo · your share ${(bill.amount_cents / 100).toFixed(2)}`;
}

export function partitionBills(bills: readonly BillJson[]): {
  live: Record<BillGroup, BillJson[]>;
  ended: BillJson[];
} {
  const live: Record<BillGroup, BillJson[]> = { bills: [], apps: [], commitments: [] };
  const ended: BillJson[] = [];
  for (const bill of bills) {
    if (bill.status?.kind === 'ended' || bill.ended) {
      ended.push(bill);
      continue;
    }
    live[bill.group ?? 'bills'].push(bill);
  }
  for (const group of BILL_GROUP_ORDER) {
    live[group].sort((a, b) => a.label.localeCompare(b.label));
  }
  ended.sort((a, b) => a.label.localeCompare(b.label));
  return { live, ended };
}

export function groupMonthlyTotal(rows: readonly BillJson[]): number {
  return rows.reduce((sum, row) => sum + row.amount_cents, 0);
}
