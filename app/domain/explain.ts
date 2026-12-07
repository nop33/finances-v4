import type { Reason } from './types.js';

function usesLabel(uses: number): string {
  return `${uses} use${uses === 1 ? '' : 's'}`;
}

function formatPairAmount(cents: number): string {
  const sign = cents < 0 ? '+' : cents > 0 ? '\u2212' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function explainReason(reason: Reason): string {
  switch (reason.t) {
    case 'memory':
      if ('exclude' in reason) {
        return `merchant memory: ${reason.merchantKey} excluded as ${reason.exclude} (${usesLabel(reason.uses)})`;
      }
      return `merchant memory: ${reason.merchantKey} filed as ${reason.category} (${usesLabel(reason.uses)})`;
    case 'rule':
      return `rule: contains "${reason.pattern}"`;
    case 'exclude_rule':
      return `exclude rule: ${reason.label}`;
    case 'own_account':
      return `you marked ${reason.payee} as your own account`;
    case 'self_transfer_pair':
      return `matches ${formatPairAmount(reason.amount)} on ${reason.source} on ${reason.date}`;
    case 'fixed_bill':
      if (reason.paidLate && reason.coversMonth) {
        return `covers ${reason.billId} for ${reason.coversMonth} (paid late)`;
      }
      return `fixed bill: ${reason.billId}`;
    case 'splitwise_link':
      return `splitwise: ${reason.txId}`;
    case 'none':
      return 'no matching memory or rule';
  }
}

export function explain(reasons: readonly Reason[]): string {
  if (reasons.length === 0) return explainReason({ t: 'none' });
  return reasons.map(explainReason).join('; ');
}
