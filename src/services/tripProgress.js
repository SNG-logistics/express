import {canTransitionOrder, resolveStatus} from '../constants/transitions.js';

// A linked order can already be ahead of its trip after a scan or a retroactive edit.
const finished = new Set(['RETURN_TO_SENDER','CANCELLED','CLOSED','CUSTOMS_REJECTED',
  'DELIVERED','COD_COLLECTED','COD_REMITTED']);
const beyondBorder = new Set(['ARRIVED_BORDER_WH','AT_DEST_WH','BRANCH_TRANSFER',
  'BRANCH_RECEIVED','RIDER_ASSIGNED','RIDER_ACCEPTED','OUT_FOR_DELIVERY','DELIVERY_FAILED']);

export function tripAction(raw, target) {
  const current = resolveStatus(raw);
  if (finished.has(current)) return 'keep';
  if (target === 'ON_TRUCK') return 'check-load';
  if (!['CROSSING_BORDER','ARRIVED_BORDER_WH'].includes(target)) return 'block';
  if (current === target || beyondBorder.has(current)) return 'keep';
  if (target === 'CROSSING_BORDER' && ['CUSTOMS_HOLD','CUSTOMS_CLEARED'].includes(current)) return 'keep';
  return canTransitionOrder(raw,target) ? 'advance' : 'block';
}
