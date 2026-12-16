import fs from 'fs';
import { syncMongoStore } from '../config/db.js';
import {
  buildSeedDatabase,
  initialAuditLogs,
  initialBanners,
  initialBookings,
  initialCategories,
  initialCoupons,
  initialDamageReports,
  initialPartnerListings,
  initialPermissions,
  initialProducts,
  initialProfiles,
  initialReturns,
  initialSettings,
  initialSettlements,
  initialTickets,
  initialUsers,
  initialVendors,
} from './seedData.js';

export {
  initialProducts,
  initialBookings,
  initialUsers,
  initialReturns,
  initialPartnerListings,
  initialCategories,
  initialVendors,
  initialCoupons,
  initialBanners,
  initialDamageReports,
  initialSettlements,
  initialTickets,
  initialSettings,
  initialPermissions,
  initialProfiles,
  initialAuditLogs,
};

const FILE = new URL('../../data.json', import.meta.url);

export const db = fs.existsSync(FILE)
  ? JSON.parse(fs.readFileSync(FILE, 'utf8'))
  : buildSeedDatabase();

if (!Array.isArray(db.products) || db.products.length === 0) db.products = [...initialProducts];
if (!Array.isArray(db.bookings) || db.bookings.length === 0) db.bookings = [...initialBookings];
if (!Array.isArray(db.users) || db.users.length === 0) db.users = [...initialUsers];
if (!Array.isArray(db.returns)) db.returns = [...initialReturns];
if (!Array.isArray(db.partnerListings)) db.partnerListings = [...initialPartnerListings];
if (!Array.isArray(db.categories)) db.categories = [...initialCategories];
if (!Array.isArray(db.vendors)) db.vendors = [...initialVendors];
if (!Array.isArray(db.coupons)) db.coupons = [...initialCoupons];
if (!Array.isArray(db.banners)) db.banners = [...initialBanners];
if (!Array.isArray(db.damageReports)) db.damageReports = [...initialDamageReports];
if (!Array.isArray(db.settlements)) db.settlements = [...initialSettlements];
if (!Array.isArray(db.paymentOrders)) db.paymentOrders = [];
if (!Array.isArray(db.transactions) || db.transactions.length === 0) {
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  db.transactions = (db.bookings || []).map((b, idx) => {
    const amt = Number(b.total || 0);
    const comm = Math.round(amt * rate);
    return {
      id: 'TXN-' + (9041 + idx),
      bookingId: b.id,
      customer: b.customer?.name || 'Customer',
      customerEmail: b.customer?.email || '',
      method: b.paymentMethod || 'UPI / Google Pay',
      amount: amt,
      commission: comm,
      netPayout: Math.max(0, amt - comm),
      status: b.status === 'cancelled' ? 'Refunded' : String(b.paymentMethod || '').toLowerCase().includes('cash') ? 'COD Pending' : 'Paid',
      createdAt: b.createdAt || new Date().toISOString(),
    };
  });
}
if (!Array.isArray(db.tickets)) db.tickets = [...initialTickets];
if (!db.settings || typeof db.settings !== 'object') db.settings = { ...initialSettings };
if (!db.permissions || typeof db.permissions !== 'object') db.permissions = { ...initialPermissions };
if (!db.profiles || typeof db.profiles !== 'object') db.profiles = { ...initialProfiles };
if (!Array.isArray(db.auditLogs)) db.auditLogs = [...initialAuditLogs];
if (!Array.isArray(db.reviews) || db.reviews.length === 0) {
  db.reviews = [
    {
      id: 'REV-101',
      productId: 1,
      productName: 'Embroidered Red Lehenga',
      customer: 'Meera Kapoor',
      rating: 5,
      comment: 'Looked brand new, fit like a dream, and saved over ₹6,000!',
      reply: '',
      createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
    },
    {
      id: 'REV-102',
      productId: 2,
      productName: 'Classic Ivory Sherwani',
      customer: 'Aarav Sharma',
      rating: 5,
      comment: 'Arrived steam-pressed and on time. Pickup was super smooth.',
      reply: 'Thank you Aarav! Looking forward to styling your next celebration.',
      createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
    },
    {
      id: 'REV-103',
      productId: 3,
      productName: 'Rose Gold Evening Gown',
      customer: 'Ananya Rao',
      rating: 4,
      comment: 'Showstopper gown at our reception. Loved the garment bag packaging!',
      reply: '',
      createdAt: new Date(Date.now() - 86400000).toISOString(),
    },
  ];
}
if (!Array.isArray(db.emails)) db.emails = [];
if (!db.otps || typeof db.otps !== 'object') db.otps = {};
if (!Array.isArray(db.inventoryReservations)) db.inventoryReservations = [];
if (!Array.isArray(db.rentals)) db.rentals = [];
if (!Array.isArray(db.returnInspections)) db.returnInspections = [];
if (!Array.isArray(db.deliveryAssignments)) db.deliveryAssignments = [];
if (!Array.isArray(db.refunds)) db.refunds = [];
if (!Array.isArray(db.notifications)) db.notifications = [];
if (!Array.isArray(db.disputes)) db.disputes = [];
if (!db.rentalPolicy || typeof db.rentalPolicy !== 'object') {
  db.rentalPolicy = {
    gracePeriodHours: 6,
    lateFeePercentPerDay: 25,
    freeCancelHoursBeforeStart: 48,
    lateCancelFeePercent: 20,
    disputeWindowHours: 48,
    deliveryFee: 0,
    taxRatePercent: 0,
    settlementHoldHoursAfterCompletion: 24,
  };
}

export const save = () => {
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
  syncMongoStore(db);
};

export const logAudit = (user, action, target, details = '') => {
  if (!Array.isArray(db.auditLogs)) db.auditLogs = [];
  db.auditLogs.unshift({
    id: 'AUD-' + Date.now().toString(36).toUpperCase(),
    actor: user?.email || 'system',
    role: user?.role || 'system',
    action,
    target: String(target || ''),
    details: String(details || ''),
    createdAt: new Date().toISOString(),
  });
  if (db.auditLogs.length > 250) db.auditLogs.length = 250;
};

save();

export const products = db.products;
