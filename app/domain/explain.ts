import type { Reason } from './types.js';

function usesLabel(uses: number): string {
  return `${uses} use${uses === 1 ? '' : 's'}`;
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
    case 'fixed_bill':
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
