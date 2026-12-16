export const CANONICAL_STATUSES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'VENDOR_ACCEPTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'PICKED_UP',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RENTAL_ACTIVE',
  'RETURN_REQUESTED',
  'RETURN_PICKUP_SCHEDULED',
  'RETURN_PICKED_UP',
  'INSPECTION_PENDING',
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'DISPUTED',
];

const ALIAS_TO_CANONICAL = {
  'Pending Payment': 'PENDING_PAYMENT',
  pending: 'PENDING_PAYMENT',
  'Advance Paid': 'CONFIRMED',
  'Booking Confirmed': 'CONFIRMED',
  confirmed: 'CONFIRMED',
  preparing: 'PREPARING',
  'Ready for Pickup': 'READY_FOR_PICKUP',
  'Assigned for Delivery': 'READY_FOR_PICKUP',
  'Out for Delivery': 'OUT_FOR_DELIVERY',
  out_for_delivery: 'OUT_FOR_DELIVERY',
  Delivered: 'DELIVERED',
  delivered: 'DELIVERED',
  'Rental Active': 'RENTAL_ACTIVE',
  'Return Requested': 'RETURN_REQUESTED',
  'Return Inspection': 'INSPECTION_PENDING',
  'Inspection Pending': 'INSPECTION_PENDING',
  Completed: 'COMPLETED',
  Cancelled: 'CANCELLED',
  cancelled: 'CANCELLED',
};

export function normalizeStatus(s) {
  return ALIAS_TO_CANONICAL[s] || s;
}

export const ROLE_ALLOWED_STATUSES = {
  admin: [
    ...CANONICAL_STATUSES,
    'Pending Payment',
    'Advance Paid',
    'Booking Confirmed',
    'Inspection Pending',
    'Inspection Completed',
    'Awaiting Customer Confirmation',
    'Awaiting Final Payment',
    'Ready for Pickup',
    'Assigned for Delivery',
    'Out for Delivery',
    'Delivered',
    'Rental Active',
    'Return Requested',
    'Return Inspection',
    'Completed',
    'Cancelled',
    'Refund Pending',
    'Refunded',
    'confirmed',
    'preparing',
    'out_for_delivery',
    'delivered',
    'cancelled',
  ],
  vendor: [
    'VENDOR_ACCEPTED',
    'PREPARING',
    'READY_FOR_PICKUP',
    'INSPECTION_PENDING',
    'COMPLETED',
    'REJECTED',
    'DISPUTED',
    'Booking Confirmed',
    'Inspection Pending',
    'Inspection Completed',
    'Awaiting Customer Confirmation',
    'Awaiting Final Payment',
    'Ready for Pickup',
    'Assigned for Delivery',
    'Return Inspection',
    'Completed',
    'Cancelled',
    'Refund Pending',
    'confirmed',
    'preparing',
    'cancelled',
  ],
  delivery: [
    'PICKED_UP',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'RETURN_PICKED_UP',
    'Assigned for Delivery',
    'Out for Delivery',
    'Delivered',
    'Rental Active',
    'Return Requested',
    'Return Inspection',
    'out_for_delivery',
    'delivered',
  ],
  customer: ['RETURN_REQUESTED', 'CANCELLED', 'DISPUTED', 'Return Requested', 'Cancelled'],
};

const VALID_TRANSITIONS = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['VENDOR_ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'INSPECTION_PENDING', 'CANCELLED', 'REJECTED'],
  VENDOR_ACCEPTED: ['PREPARING', 'READY_FOR_PICKUP', 'CANCELLED', 'REJECTED'],
  PREPARING: ['READY_FOR_PICKUP', 'CANCELLED'],
  READY_FOR_PICKUP: ['PICKED_UP', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  PICKED_UP: ['OUT_FOR_DELIVERY', 'DELIVERED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: ['RENTAL_ACTIVE', 'RETURN_REQUESTED', 'COMPLETED'],
  RENTAL_ACTIVE: ['RETURN_REQUESTED', 'COMPLETED'],
  RETURN_REQUESTED: ['RETURN_PICKUP_SCHEDULED', 'RETURN_PICKED_UP', 'INSPECTION_PENDING'],
  RETURN_PICKUP_SCHEDULED: ['RETURN_PICKED_UP', 'INSPECTION_PENDING'],
  RETURN_PICKED_UP: ['INSPECTION_PENDING', 'COMPLETED'],
  INSPECTION_PENDING: ['COMPLETED', 'DISPUTED'],
  DISPUTED: ['COMPLETED', 'CANCELLED'],
};

export function assertTransitionAllowed(role, currentStatus, nextStatus) {
  if (!ROLE_ALLOWED_STATUSES[role]?.includes(nextStatus)) {
    return { ok: false, status: 403, message: `Role "${role}" cannot set status "${nextStatus}"` };
  }
  if (role === 'admin') return { ok: true };
  const fromNorm = normalizeStatus(currentStatus);
  const toNorm = normalizeStatus(nextStatus);
  if (fromNorm === toNorm) return { ok: true };
  const allowedNext = VALID_TRANSITIONS[fromNorm];
  if (allowedNext && !allowedNext.includes(toNorm)) {
    return {
      ok: false,
      status: 400,
      message: `Invalid status transition from ${currentStatus} to ${nextStatus}`,
    };
  }
  return { ok: true };
}
