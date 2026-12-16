import crypto from 'crypto';
import { db, save, products, logAudit } from '../data/store.js';

const INACTIVE_BOOKING_STATUSES = new Set([
  'Cancelled',
  'cancelled',
  'CANCELLED',
  'Rejected',
  'REJECTED',
  'Refunded',
  'Completed',
  'COMPLETED',
]);

export function computeEndDate(startDate, rentalStr = '3 days') {
  const daysMatch = String(rentalStr || '3 days').match(/(\d+)/);
  const days = daysMatch ? Math.max(1, Number(daysMatch[1])) : 3;
  const d = new Date(`${String(startDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(startDate).slice(0, 10);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function findCatalogProduct(idOrName) {
  const catalog = db.products || products;
  return (
    catalog.find((x) => String(x.id) === String(idOrName)) ||
    catalog.find(
      (x) =>
        idOrName &&
        String(x.name || '').toLowerCase() === String(idOrName).trim().toLowerCase()
    ) ||
    null
  );
}

export function getProductTotalStock(prod, size = '') {
  if (!prod) return 5;
  const baseStock =
    size && prod.sizeStock && prod.sizeStock[size] !== undefined
      ? Number(prod.sizeStock[size])
      : Number(prod.stock ?? 5);
  const damaged = Math.max(0, Number(prod.damagedQty || 0));
  const maintenance = Math.max(0, Number(prod.maintenanceQty || 0));
  return Math.max(0, baseStock - damaged - maintenance);
}

function purgeExpiredHolds() {
  if (!Array.isArray(db.inventoryReservations)) return;
  const now = Date.now();
  let changed = false;
  for (const r of db.inventoryReservations) {
    if (r.status === 'HELD' && r.expiresAt && new Date(r.expiresAt).getTime() < now) {
      r.status = 'RELEASED';
      r.releasedReason = 'Hold expired';
      changed = true;
    }
  }
  if (changed) save();
}

export function getAvailabilityForRange({
  productId,
  productName = '',
  size = '',
  startDate,
  endDate,
  qty = 1,
  excludeBookingId = '',
}) {
  purgeExpiredHolds();

  const prod = findCatalogProduct(productId) || (productName ? findCatalogProduct(productName) : null);
  const totalStock = getProductTotalStock(prod, size);
  const sDate = String(startDate || '').slice(0, 10);
  const eDate = String(endDate || sDate).slice(0, 10);
  const normSize = String(size || '').trim();

  const blockedDates = Array.isArray(prod?.blockedDates) ? prod.blockedDates : [];
  const blocked = blockedDates.some((dStr) => {
    const bd = String(dStr).slice(0, 10);
    return bd >= sDate && bd <= eDate;
  });

  // Count active reservations in inventoryReservations
  const reservations = (db.inventoryReservations || []).filter((r) => {
    if (excludeBookingId && r.bookingId === excludeBookingId) return false;
    if (!['HELD', 'RESERVED', 'CONSUMED', 'MAINTENANCE'].includes(r.status)) return false;
    if (String(r.productId) !== String(prod?.id ?? productId)) return false;
    if (normSize && r.size && String(r.size).trim() !== normSize) return false;
    return r.startDate <= eDate && r.endDate >= sDate;
  });

  const reservedBookingIds = new Set(reservations.map((r) => r.bookingId));
  let reservedQty = reservations.reduce((s, r) => s + Number(r.qty || 1), 0);

  // Also include legacy bookings that don't yet have inventoryReservations entries
  const legacyQty = (db.bookings || [])
    .filter((b) => {
      if (excludeBookingId && b.id === excludeBookingId) return false;
      if (INACTIVE_BOOKING_STATUSES.has(b.status)) return false;
      if (reservedBookingIds.has(b.id)) return false;
      return true;
    })
    .flatMap((b) => b.items || [])
    .filter((bi) => {
      if (String(bi.id) !== String(prod?.id ?? productId)) return false;
      if (normSize && bi.size && String(bi.size).trim() !== normSize) return false;
      const biStart = String(bi.startDate || '').slice(0, 10);
      const biEnd = String(bi.endDate || computeEndDate(biStart, bi.rental)).slice(0, 10);
      return biStart <= eDate && biEnd >= sDate;
    })
    .reduce((s, bi) => s + Number(bi.qty || 1), 0);

  reservedQty += legacyQty;
  const remainingQty = Math.max(0, totalStock - reservedQty);
  const needed = Math.max(1, Number(qty || 1));

  return {
    available: !blocked && remainingQty >= needed,
    totalStock,
    reservedQty,
    remainingQty,
    blocked,
    blockedReason: blocked ? 'Dates blocked by vendor / maintenance' : '',
    startDate: sDate,
    endDate: eDate,
  };
}

export function getAvailabilityCalendar({ productId, size = '', fromDate, days = 30 }) {
  const start = fromDate ? new Date(`${String(fromDate).slice(0, 10)}T00:00:00`) : new Date();
  const count = Math.min(60, Math.max(1, Number(days || 30)));
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const iso = d.toISOString().slice(0, 10);
    const info = getAvailabilityForRange({
      productId,
      size,
      startDate: iso,
      endDate: iso,
      qty: 1,
    });
    out.push({
      date: iso,
      available: info.available,
      remainingQty: info.remainingQty,
      totalStock: info.totalStock,
      blocked: info.blocked,
    });
  }
  return out;
}

export function reserveInventoryForBooking(booking, status = 'RESERVED') {
  if (!Array.isArray(db.inventoryReservations)) db.inventoryReservations = [];

  // Validate availability for all items before inserting any reservation (atomic all-or-nothing)
  const checks = (booking.items || []).map((item) => {
    const check = getAvailabilityForRange({
      productId: item.id,
      productName: item.name,
      size: item.size || '',
      startDate: item.startDate,
      endDate: item.endDate || computeEndDate(item.startDate, item.rental),
      qty: item.qty || 1,
      excludeBookingId: booking.id,
    });
    return { item, check };
  });

  const failed = checks.find((c) => !c.check.available);
  if (failed) {
    const err = new Error(
      failed.check.blocked
        ? `${failed.item.name} is blocked by vendor for ${failed.item.startDate} – ${failed.item.endDate}.`
        : `${failed.item.name} (${failed.item.size || 'Free Size'}) only has ${failed.check.remainingQty} unit(s) left for ${failed.item.startDate} – ${failed.item.endDate}.`
    );
    err.status = 409;
    throw err;
  }

  const now = new Date();
  const expiresAt = status === 'HELD' ? new Date(now.getTime() + 15 * 60 * 1000).toISOString() : null;

  const created = checks.map(({ item }) => {
    const rec = {
      id: 'RES-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
      bookingId: booking.id,
      productId: String(item.id),
      productName: item.name || '',
      vendorEmail: item.vendorEmail || item.addedBy || '',
      size: String(item.size || 'Free Size'),
      qty: Math.max(1, Number(item.qty || 1)),
      startDate: String(item.startDate).slice(0, 10),
      endDate: String(item.endDate || computeEndDate(item.startDate, item.rental)).slice(0, 10),
      status,
      expiresAt,
      createdAt: now.toISOString(),
    };
    db.inventoryReservations.unshift(rec);
    return rec;
  });

  save();
  return created;
}

export function confirmInventoryReservation(bookingId) {
  if (!Array.isArray(db.inventoryReservations)) return;
  let updated = false;
  for (const r of db.inventoryReservations) {
    if (r.bookingId === bookingId && r.status === 'HELD') {
      r.status = 'RESERVED';
      r.expiresAt = null;
      updated = true;
    }
  }
  if (updated) save();
}

export function releaseInventoryForBooking(bookingId, reason = 'Booking released') {
  if (!Array.isArray(db.inventoryReservations)) return;
  let updated = false;
  for (const r of db.inventoryReservations) {
    if (r.bookingId === bookingId && ['HELD', 'RESERVED'].includes(r.status)) {
      r.status = 'RELEASED';
      r.releasedReason = reason;
      r.releasedAt = new Date().toISOString();
      updated = true;
    }
  }
  if (updated) save();
}

export function adjustProductConditionStock(productId, { damagedDelta = 0, maintenanceDelta = 0, user, reason = '' }) {
  const prod = findCatalogProduct(productId);
  if (!prod) return null;
  prod.damagedQty = Math.max(0, Number(prod.damagedQty || 0) + Number(damagedDelta || 0));
  prod.maintenanceQty = Math.max(0, Number(prod.maintenanceQty || 0) + Number(maintenanceDelta || 0));
  if (user) {
    logAudit(user, 'INVENTORY_CONDITION', prod.id, reason || `damaged:${prod.damagedQty}, maint:${prod.maintenanceQty}`);
  }
  save();
  return prod;
}
