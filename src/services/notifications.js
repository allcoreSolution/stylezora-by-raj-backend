import crypto from 'crypto';
import { db, save } from '../data/store.js';

export function createNotification({
  recipientEmail,
  recipientRole = 'customer',
  type = 'INFO',
  title,
  message,
  bookingId = '',
}) {
  if (!recipientEmail || !title || !message) return null;
  if (!Array.isArray(db.notifications)) db.notifications = [];
  const rec = {
    id: 'NTF-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    recipientEmail: String(recipientEmail).trim().toLowerCase(),
    recipientRole,
    type,
    title: String(title).slice(0, 140),
    message: String(message).slice(0, 400),
    bookingId: String(bookingId || ''),
    read: false,
    createdAt: new Date().toISOString(),
  };
  db.notifications.unshift(rec);
  if (db.notifications.length > 500) db.notifications.length = 500;
  save();
  return rec;
}

export function notifyBookingParticipants(booking, { customerMsg, vendorMsg, deliveryMsg, adminMsg, type, title }) {
  if (customerMsg && booking?.customer?.email) {
    createNotification({
      recipientEmail: booking.customer.email,
      recipientRole: 'customer',
      type,
      title,
      message: customerMsg,
      bookingId: booking.id,
    });
  }
  const vendorEmail = booking?.vendorEmail || booking?.items?.[0]?.vendorEmail || booking?.items?.[0]?.addedBy || 'vendor@stylezora.demo';
  if (vendorMsg && vendorEmail) {
    createNotification({
      recipientEmail: vendorEmail,
      recipientRole: 'vendor',
      type,
      title,
      message: vendorMsg,
      bookingId: booking.id,
    });
  }
  if (deliveryMsg) {
    createNotification({
      recipientEmail: booking?.deliveryPartnerEmail || 'delivery@stylezora.demo',
      recipientRole: 'delivery',
      type,
      title,
      message: deliveryMsg,
      bookingId: booking.id,
    });
  }
  if (adminMsg) {
    createNotification({
      recipientEmail: 'admin@stylezora.demo',
      recipientRole: 'admin',
      type,
      title,
      message: adminMsg,
      bookingId: booking.id,
    });
  }
}
