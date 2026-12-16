import { db, save } from '../data/store.js';
import { computeEndDate, getAvailabilityForRange } from './inventory.js';
import { createNotification } from './notifications.js';

export function evaluateRentalLifecycle() {
  if (!Array.isArray(db.rentals)) return [];
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const policy = db.rentalPolicy || {};
  const graceHours = Number(policy.gracePeriodHours ?? 6);
  let changed = false;

  for (const r of db.rentals) {
    if (!['ACTIVE', 'DUE_TODAY', 'OVERDUE'].includes(r.status)) continue;
    const endIso = String(r.endDate || '').slice(0, 10);
    if (!endIso) continue;
    const endGraceMs = new Date(`${endIso}T23:59:59`).getTime() + graceHours * 3600 * 1000;

    if (now.getTime() > endGraceMs) {
      const overdueDays = Math.max(1, Math.ceil((now.getTime() - endGraceMs) / 86400000));
      const newFee = overdueDays * Math.max(0, Number(r.lateFeePerDay || 0));
      if (r.status !== 'OVERDUE' || r.lateFeeAccrued !== newFee) {
        r.status = 'OVERDUE';
        r.overdueDays = overdueDays;
        r.lateFeeAccrued = newFee;
        changed = true;
        if (r.lastOverdueNotifiedDate !== todayIso) {
          r.lastOverdueNotifiedDate = todayIso;
          createNotification({
            recipientEmail: r.customerEmail,
            recipientRole: 'customer',
            type: 'RENTAL_OVERDUE',
            title: `Overdue Return: ${r.bookingId}`,
            message: `Your rental ${r.bookingId} is ${overdueDays} day(s) overdue. Accrued late fee: ₹${newFee}. Please request return immediately.`,
            bookingId: r.bookingId,
          });
          createNotification({
            recipientEmail: 'admin@stylezora.demo',
            recipientRole: 'admin',
            type: 'RENTAL_OVERDUE',
            title: `Overdue Rental Alert: ${r.bookingId}`,
            message: `Booking ${r.bookingId} is ${overdueDays} day(s) overdue (Late fee: ₹${newFee}).`,
            bookingId: r.bookingId,
          });
        }
      }
    } else if (endIso === todayIso && r.status !== 'DUE_TODAY') {
      r.status = 'DUE_TODAY';
      changed = true;
      if (r.lastDueNotifiedDate !== todayIso) {
        r.lastDueNotifiedDate = todayIso;
        createNotification({
          recipientEmail: r.customerEmail,
          recipientRole: 'customer',
          type: 'RENTAL_DUE_TODAY',
          title: `Return Due Today: ${r.bookingId}`,
          message: `Your rental ${r.bookingId} ends today (${endIso}). Grace period: ${graceHours}h.`,
          bookingId: r.bookingId,
        });
      }
    }
  }

  if (changed) save();
  return db.rentals;
}

export function quoteRentalExtension(booking, newEndDate) {
  const cleanNewEnd = String(newEndDate || '').slice(0, 10);
  const firstItem = booking.items?.[0] || {};
  const currentEnd = String(
    firstItem.endDate || computeEndDate(firstItem.startDate, firstItem.rental)
  ).slice(0, 10);

  if (!cleanNewEnd || cleanNewEnd <= currentEnd) {
    const err = new Error(`New end date must be after current end date (${currentEnd}).`);
    err.status = 400;
    throw err;
  }

  const startMs = new Date(`${currentEnd}T00:00:00`).getTime();
  const endMs = new Date(`${cleanNewEnd}T00:00:00`).getTime();
  const extraDays = Math.max(1, Math.round((endMs - startMs) / 86400000));

  const nextDay = new Date(startMs + 86400000).toISOString().slice(0, 10);
  let extensionAmount = 0;

  for (const item of booking.items || []) {
    const avail = getAvailabilityForRange({
      productId: item.id,
      productName: item.name,
      size: item.size || '',
      startDate: nextDay,
      endDate: cleanNewEnd,
      qty: item.qty || 1,
      excludeBookingId: booking.id,
    });
    if (!avail.available) {
      const err = new Error(
        `${item.name} is not available for extension (${nextDay} – ${cleanNewEnd}) due to another booking or blocked date.`
      );
      err.status = 409;
      throw err;
    }
    const origDays = parseInt(item.rental || '3', 10) || 3;
    const perDay = Number(item.price || 0) / Math.max(1, origDays);
    extensionAmount += Math.round(perDay * extraDays * Math.max(1, Number(item.qty || 1)));
  }

  return {
    available: true,
    currentEndDate: currentEnd,
    newEndDate: cleanNewEnd,
    extraDays,
    extensionAmount: Math.max(1, extensionAmount),
  };
}
