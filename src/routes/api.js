import { Router } from 'express';
import crypto from 'crypto';
import { db, save, logAudit, products } from '../data/store.js';
import { auth } from '../middleware/auth.js';
import { sendEmail } from '../services/email.js';
import { MASTER_CATEGORIES, OCCASION_COLLECTIONS, PRODUCT_FILTERS_META } from '../data/masterCatalogue.js';
import { computeBookingPricing } from './payments.js';
import {
  computeEndDate,
  findCatalogProduct,
  getAvailabilityForRange,
  getAvailabilityCalendar,
  reserveInventoryForBooking,
  confirmInventoryReservation,
  releaseInventoryForBooking,
  adjustProductConditionStock,
} from '../services/inventory.js';
import {
  CANONICAL_STATUSES,
  ROLE_ALLOWED_STATUSES,
  assertTransitionAllowed,
  normalizeStatus,
} from '../services/bookingLifecycle.js';
import { createNotification, notifyBookingParticipants } from '../services/notifications.js';
import { evaluateRentalLifecycle, quoteRentalExtension } from '../services/rentals.js';

const r = Router();

export const BOOKING_STATUSES = [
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
];

const NEXT = ROLE_ALLOWED_STATUSES;

const isVendorProduct = (p, email) =>
  p?.vendorEmail === email || p?.addedBy === email;

const visibleProducts = (u) => {
  const list = db.products || products;
  if (u?.role === 'vendor') {
    return list.filter((p) => isVendorProduct(p, u.email));
  }
  return list;
};

const visible = (u) => {
  if (u.role === 'customer') {
    return db.bookings.filter((b) => b.customer.email === u.email);
  }
  if (u.role === 'delivery') {
    return db.bookings.filter((b) =>
      [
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
        'Ready for Pickup',
        'Assigned for Delivery',
        'Out for Delivery',
        'Delivered',
        'Rental Active',
        'Return Requested',
        'Return Inspection',
        'Completed',
        'preparing',
        'out_for_delivery',
        'delivered',
      ].includes(b.status)
    );
  }
  if (u.role === 'vendor') {
    const ownedIds = new Set(visibleProducts(u).map((p) => String(p.id)));
    return db.bookings.filter(
      (b) =>
        b.vendorEmail === u.email ||
        (b.items || []).some(
          (item) => ownedIds.has(String(item.id)) || isVendorProduct(item, u.email)
        )
    );
  }
  return db.bookings;
};

// Public products list
r.get('/products', (req, res) => {
  const list = (db.products || products).map((p) => {
    const safePrice = Number.isFinite(Number(p.price)) && Number(p.price) > 0 ? Number(p.price) : 999;
    return {
      ...p,
      price: safePrice,
      mrp: Number.isFinite(Number(p.mrp)) && Number(p.mrp) >= safePrice ? Number(p.mrp) : safePrice * 3,
      stock: Number.isFinite(Number(p.stock)) ? Number(p.stock) : 5,
    };
  });
  res.json(list);
});
r.get('/categories', (req, res) =>
  res.json({
    categories: (db.categories || MASTER_CATEGORIES).filter((c) => c.active !== false),
    allCategories: db.categories || MASTER_CATEGORIES,
    occasions: db.occasions || OCCASION_COLLECTIONS,
    filters: PRODUCT_FILTERS_META,
    categoryRequests: db.categoryRequests || [],
  })
);

// Create booking (Self-Service or Partner-Assisted, starts in Pending Payment until 20% Advance is verified)
r.post('/bookings', (req, res) => {
  const {
    items,
    customer: c = {},
    paymentMethod,
    deliverySlot,
    occasionNote,
    promo = '',
    bookingSource = 'self_service',
    assistedBy = '',
  } = req.body || {};
  const f = (k) => String(c[k] || '').trim().slice(0, 200);
  const customer = Object.fromEntries(
    ['name', 'email', 'phone', 'pin', 'address', 'city', 'state'].map((k) => [k, f(k)])
  );
  customer.email = customer.email.toLowerCase();
  customer.phone = customer.phone.replace(/\D/g, '');

  if (
    Object.values(customer).some((v) => !v) ||
    !/^\S+@\S+\.\S+$/.test(customer.email) ||
    !/^\d{10}$/.test(customer.phone)
  ) {
    return res.status(400).json({ message: 'Check your delivery details' });
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const productList = db.products || products;
  const computeEndDate = (start, rentalStr) => {
    const daysMatch = String(rentalStr || '3 days').match(/(\d+)/);
    const days = daysMatch ? Math.max(1, Number(daysMatch[1])) : 3;
    const d = new Date(start);
    if (Number.isNaN(d.getTime())) return start;
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };

  const list = (Array.isArray(items) ? items : []).map((i) => {
    const found =
      productList.find((x) => String(x.id) === String(i.id)) ||
      productList.find(
        (x) => i.name && String(x.name || '').toLowerCase() === String(i.name).trim().toLowerCase()
      );
    const p =
      found ||
      (i.name && Number(i.price) > 0
        ? {
            id: String(i.id || i.name),
            name: String(i.name).trim().slice(0, 140),
            price: Number(i.price),
            deposit: Math.max(0, Number(i.deposit || 0)),
            image: String(i.image || ''),
            vendorEmail: String(i.vendorEmail || ''),
            addedBy: String(i.addedBy || ''),
            stock: 5,
          }
        : null);
    const qty = Number(i.qty || 1);
    const startDate = String(i.startDate || today).slice(0, 10);
    if (!p || !Number.isInteger(qty) || qty <= 0 || qty > 5 || startDate < today) {
      return null;
    }
    const rental = String(i.rental || '3 days');
    const endDate = i.endDate && i.endDate >= startDate ? String(i.endDate) : computeEndDate(startDate, rental);
    return {
      ...p,
      qty,
      size: String(i.size || ''),
      rental,
      startDate,
      endDate,
    };
  });

  if (!list.length || list.includes(null)) {
    return res.status(400).json({ message: 'Please select a valid future delivery date (today or later) and quantity (1–5) for your bag items.' });
  }

  // Group items by vendorEmail for Multi-Vendor Order Splitting
  const vendorGroups = new Map();
  for (const item of list) {
    const vEmail = String(item.vendorEmail || item.addedBy || 'vendor@stylezora.demo').toLowerCase();
    if (!vendorGroups.has(vEmail)) vendorGroups.set(vEmail, []);
    vendorGroups.get(vEmail).push(item);
  }

  const now = new Date().toISOString();
  const source = bookingSource === 'partner_assisted' ? 'partner_assisted' : 'self_service';
  const orderGroupId = vendorGroups.size > 1 ? 'GRP-' + crypto.randomBytes(3).toString('hex').toUpperCase() : '';
  const createdBookings = [];

  try {
    for (const [vEmail, vItems] of vendorGroups.entries()) {
      const bId = 'SZ-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      reserveInventoryForBooking({ id: bId, items: vItems }, 'HELD');
      const pricing = computeBookingPricing(vItems, promo);
      const b = {
        id: bId,
        orderGroupId: orderGroupId || undefined,
        vendorEmail: vEmail,
        items: vItems,
        customer,
        total: pricing.totalPayable,
        pricing,
        paymentSummary: {
          advanceAmount: pricing.advanceAmount,
          advanceStatus: 'Pending',
          remainingAmount: pricing.remainingAmount,
          finalStatus: 'Pending',
          securityDeposit: pricing.securityDeposit,
          depositStatus: pricing.securityDeposit > 0 ? 'Pending' : 'Not Required',
          refundAmount: 0,
          depositRefundAmount: 0,
        },
        inspection: {
          status: 'Not Scheduled',
          scheduledDate: '',
          scheduledTime: '',
          notes: '',
          history: [],
        },
        bookingSource: source,
        assistedBy: source === 'partner_assisted' ? String(assistedBy || 'StyleZora Partner') : '',
        paymentMethod: String(paymentMethod || 'UPI / QR / Card (20% Advance)'),
        deliverySlot: String(deliverySlot || 'Morning (9 AM – 1 PM)'),
        occasionNote: String(occasionNote || ''),
        deliveryOtp: String(Math.floor(1000 + Math.random() * 9000)),
        returnOtp: String(Math.floor(1000 + Math.random() * 9000)),
        deliveryStatus: 'PENDING',
        returnStatus: 'NONE',
        paymentStatus: 'INITIATED',
        status: 'PENDING_PAYMENT',
        timeline: [
          {
            status: 'PENDING_PAYMENT',
            at: now,
            by: source === 'partner_assisted' ? String(assistedBy || 'Partner') : customer.name,
            note: `Booking created (${source === 'partner_assisted' ? 'Partner-Assisted' : 'Self-Service'}). Payment initiated.`,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      createdBookings.push(b);
    }
  } catch (err) {
    createdBookings.forEach((cb) => releaseInventoryForBooking(cb.id, 'Group creation rollback'));
    return res.status(err.status || 409).json({ message: err.message });
  }

  createdBookings.forEach((b) => {
    db.bookings.unshift(b);
    logAudit({ email: customer.email, role: 'customer' }, 'BOOKING_CREATED', b.id, `Total ₹${b.total} (${source})`);
  });
  save();

  const primary = createdBookings[0];
  res.status(201).json(
    createdBookings.length > 1
      ? { ...primary, bookings: createdBookings, orderGroupId }
      : primary
  );
});

// Confirm Cash on Delivery Booking (COD Rules: bookingStatus=CONFIRMED, paymentStatus=PENDING, no QR)
r.post('/bookings/:id/confirm-cod', (req, res) => {
  const b = (db.bookings || []).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const targets = b.orderGroupId
    ? (db.bookings || []).filter((x) => x.orderGroupId === b.orderGroupId)
    : [b];

  const now = new Date().toISOString();
  for (const tb of targets) {
    const pricing = tb.pricing || computeBookingPricing(tb.items);
    tb.pricing = pricing;
    tb.paymentMethod = 'COD';
    tb.paymentStatus = 'PENDING';
    tb.codAmount = pricing.totalPayable + pricing.securityDeposit;
    tb.status = 'CONFIRMED';
    if (!tb.paymentSummary) tb.paymentSummary = {};
    tb.paymentSummary.advanceStatus = 'COD Pending';
    tb.paymentSummary.finalStatus = 'Due at Delivery';
    tb.updatedAt = now;
    if (!Array.isArray(tb.timeline)) tb.timeline = [];
    tb.timeline.push({
      status: 'CONFIRMED',
      at: now,
      by: tb.customer?.name || 'Customer',
      note: `COD booking confirmed. ₹${tb.codAmount} payable at delivery (paymentStatus: PENDING).`,
    });
    confirmInventoryReservation(tb.id);
    notifyBookingParticipants(tb, {
      type: 'COD_CONFIRMED',
      title: `COD Booking Confirmed: ${tb.id}`,
      customerMsg: `Your COD booking ${tb.id} is confirmed! Pay ₹${tb.codAmount} at delivery.`,
      vendorMsg: `New COD booking ${tb.id} confirmed for ₹${tb.codAmount}.`,
    });
    logAudit({ email: tb.customer?.email || 'customer', role: 'customer' }, 'COD_BOOKING_CONFIRMED', tb.id, `COD ₹${tb.codAmount}`);
  }
  save();
  res.json(targets.length > 1 ? { ...targets[0], bookings: targets, orderGroupId: b.orderGroupId } : targets[0]);
});

// Order tracking (Live API)
r.get('/track/:id', (req, res) => {
  const normPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const reqId = String(req.params.id || '').trim().toUpperCase();
  const reqPhone = normPhone(req.query.phone);
  const b = (db.bookings || []).find(
    (x) =>
      (String(x.id || '').toUpperCase() === reqId ||
        (x.orderGroupId && String(x.orderGroupId).toUpperCase() === reqId)) &&
      normPhone(x.customer?.phone) === reqPhone
  );
  if (!b) {
    return res
      .status(404)
      .json({ message: 'No booking matches this ID and phone number' });
  }

  const returnInfo = (db.returns || []).find(
    (ret) => String(ret.bookingId || '').toUpperCase() === reqId
  );

  const groupOrders = b.orderGroupId
    ? (db.bookings || [])
        .filter((x) => x.orderGroupId === b.orderGroupId)
        .map((x) => ({
          id: x.id,
          vendorEmail: x.vendorEmail || x.items?.[0]?.vendorEmail || 'vendor@stylezora.demo',
          status: x.status,
          deliveryStatus: x.deliveryStatus || 'PENDING',
          returnStatus: x.returnStatus || 'NONE',
          deliveryOtp: x.deliveryOtp || null,
          total: x.total,
          items: (x.items || []).map((i) => ({ id: i.id, name: i.name, size: i.size, rental: i.rental, startDate: i.startDate, endDate: i.endDate, price: i.price, qty: i.qty })),
        }))
    : [];

  res.json({
    id: b.id,
    orderGroupId: b.orderGroupId || null,
    groupOrders,
    status: b.status,
    deliveryStatus: b.deliveryStatus || 'PENDING',
    paymentStatus: b.paymentStatus || 'PENDING',
    paymentSummary: b.paymentSummary || null,
    pricing: b.pricing || null,
    utrNumber: b.utrNumber || '',
    total: b.total,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt || b.createdAt,
    deliverySlot: b.deliverySlot || 'Morning (9 AM – 1 PM)',
    paymentMethod: b.paymentMethod || 'UPI / Card',
    occasionNote: b.occasionNote || '',
    customer: {
      name: b.customer?.name || '',
      address: b.customer?.address || '',
      city: b.customer?.city || '',
      state: b.customer?.state || '',
      pin: b.customer?.pin || '',
    },
    items: (b.items || []).map((i) => ({
      id: i.id,
      name: i.name,
      image: i.image,
      size: i.size || 'M',
      rental: i.rental || '3 days',
      startDate: i.startDate || '',
      endDate: i.endDate || '',
      price: i.price || 0,
      qty: i.qty || 1,
    })),
    returnStatus: returnInfo?.status || b.returnStatus || null,
    deliveryOtp: b.deliveryOtp || null,
    returnOtp: b.returnOtp || null,
    deliveryPartner: b.deliveryPartner || null,
    inspection: b.inspection || null,
    timeline: Array.isArray(b.timeline) ? b.timeline : [],
  });
});

// Operations Portal Data
r.get('/portal', auth, (req, res) => {
  const rows = visible(req.user);
  const currentProducts = visibleProducts(req.user);
  const userList =
    req.user.role === 'admin'
      ? (db.users || []).map((u) => ({
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: u.role,
          createdAt: u.createdAt,
        }))
      : [];

  const settlementsList =
    req.user.role === 'vendor'
      ? (db.settlements || []).filter(
          (s) => s.vendorEmail === req.user.email || s.vendor === req.user.name
        )
      : db.settlements || [];

  const enrichedBookings = rows.map((b) => {
    const firstVendorEmail = b.items?.[0]?.vendorEmail || b.items?.[0]?.addedBy || '';
    const vProfile = firstVendorEmail ? db.profiles?.[firstVendorEmail] : null;
    const vRecord = (db.vendors || []).find((v) => v.email === firstVendorEmail);
    const pickupAddress =
      vProfile?.address ||
      vProfile?.city ||
      vRecord?.city ||
      'StyleZora Boutique Hub, Mumbai';
    return { ...b, pickupAddress };
  });

  res.json({
    bookings: enrichedBookings,
    products: currentProducts,
    actions: NEXT[req.user.role] || [],
    bookingStatuses: BOOKING_STATUSES,
    users: userList,
    returns: req.user.role === 'customer'
      ? (db.returns || []).filter(r => r.customerEmail === req.user.email)
      : (db.returns || []),
    partnerListings: db.partnerListings || [],
    categories: db.categories || [],
    vendors: db.vendors || [],
    coupons: db.coupons || [],
    banners: db.banners || [],
    damageReports: db.damageReports || [],
    settlements: settlementsList,
    transactions:
      req.user.role === 'vendor' || req.user.role === 'delivery'
        ? (db.transactions || []).filter((tx) => rows.some((b) => b.id === tx.bookingId))
        : db.transactions || [],
    paymentOrders:
      req.user.role === 'admin'
        ? db.paymentOrders || []
        : (db.paymentOrders || []).filter((po) => rows.some((b) => b.id === po.bookingId)),
    tickets: db.tickets || [],
    reviews:
      req.user.role === 'vendor'
        ? (db.reviews || []).filter((rv) =>
            currentProducts.some((p) => p.id === rv.productId || p.name === rv.productName)
          )
        : db.reviews || [],
    settings: db.settings || {},
    rentalPolicy: db.rentalPolicy || {},
    permissions: db.permissions || {},
    rentals:
      req.user.role === 'admin'
        ? db.rentals || []
        : (db.rentals || []).filter((rn) => rows.some((b) => b.id === rn.bookingId)),
    deliveryAssignments:
      req.user.role === 'admin'
        ? db.deliveryAssignments || []
        : (db.deliveryAssignments || []).filter((da) => rows.some((b) => b.id === da.bookingId)),
    refunds:
      req.user.role === 'admin'
        ? db.refunds || []
        : (db.refunds || []).filter((rf) => rows.some((b) => b.id === rf.bookingId)),
    disputes:
      req.user.role === 'admin'
        ? db.disputes || []
        : (db.disputes || []).filter((dp) => rows.some((b) => b.id === dp.bookingId)),
    notifications: (db.notifications || []).filter(
      (n) => n.recipientEmail === req.user.email || (req.user.role === 'admin' && n.recipientRole === 'admin')
    ),
    profile: db.profiles?.[req.user.email] || null,
    auditLogs: req.user.role === 'admin' ? (db.auditLogs || []) : [],
  });
});

// Update Booking Status
r.patch('/bookings/:id/status', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  const { status: s, deliveryOtp, podNote, podPhoto } = req.body || {};
  if (!b) return res.status(404).json({ message: 'Booking not found' });
  const guard = assertTransitionAllowed(req.user.role, b.status, s);
  if (!guard.ok) {
    return res.status(guard.status).json({ message: guard.message });
  }
  const normNext = normalizeStatus(s);
  const isDeliveredStatus = normNext === 'DELIVERED';
  if (isDeliveredStatus && b.deliveryOtp && String(deliveryOtp || '').trim() !== String(b.deliveryOtp)) {
    return res.status(400).json({ message: 'Delivery OTP required! Ask customer for the 4-digit Delivery OTP.' });
  }
  const prev = b.status;
  b.status = s;
  const now = new Date().toISOString();
  b.updatedAt = now;
  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: s,
    at: now,
    by: req.user.name || req.user.email,
    note: podNote ? String(podNote).trim().slice(0, 200) : `Status updated from ${prev} to ${s}`,
  });

  if (normNext === 'READY_FOR_PICKUP') {
    b.deliveryStatus = 'READY_FOR_PICKUP';
    if (!Array.isArray(db.deliveryAssignments)) db.deliveryAssignments = [];
    if (!db.deliveryAssignments.some((da) => da.bookingId === b.id && da.taskType === 'FORWARD_DELIVERY')) {
      db.deliveryAssignments.unshift({
        id: 'DLV-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        bookingId: b.id,
        taskType: 'FORWARD_DELIVERY',
        deliveryPartnerEmail: 'delivery@stylezora.demo',
        vendorEmail: b.vendorEmail || b.items?.[0]?.vendorEmail || 'vendor@stylezora.demo',
        customerEmail: b.customer?.email || '',
        pickupAddress: b.pickupAddress || 'StyleZora Boutique Hub',
        dropAddress: `${b.customer?.address || ''}, ${b.customer?.city || ''} ${b.customer?.pin || ''}`,
        otpRequired: b.deliveryOtp || '',
        status: 'ASSIGNED',
        createdAt: now,
      });
    }
    notifyBookingParticipants(b, {
      type: 'DELIVERY_ASSIGNED',
      title: `Ready for Pickup: ${b.id}`,
      deliveryMsg: `New forward delivery pickup ready for booking ${b.id}.`,
      customerMsg: `Your outfit for ${b.id} is packed and ready for courier pickup.`,
    });
  }
  if (normNext === 'PICKED_UP') {
    b.deliveryStatus = 'PICKED_UP';
    const da = (db.deliveryAssignments || []).find((x) => x.bookingId === b.id && x.taskType === 'FORWARD_DELIVERY');
    if (da) da.status = 'PICKED_UP';
  }
  if (normNext === 'OUT_FOR_DELIVERY') {
    b.deliveryStatus = 'OUT_FOR_DELIVERY';
    const da = (db.deliveryAssignments || []).find((x) => x.bookingId === b.id && x.taskType === 'FORWARD_DELIVERY');
    if (da) da.status = 'OUT_FOR_DELIVERY';
    notifyBookingParticipants(b, {
      type: 'OUT_FOR_DELIVERY',
      title: `Out for Delivery: ${b.id}`,
      customerMsg: `Your booking ${b.id} is out for delivery! Share OTP ${b.deliveryOtp || ''} with the rider.`,
    });
  }
  if (isDeliveredStatus) {
    b.deliveryStatus = 'DELIVERED';
    b.deliveredAt = now;
    if (podNote) b.podNote = String(podNote).trim().slice(0, 200);
    if (podPhoto) b.podPhoto = String(podPhoto);
    const da = (db.deliveryAssignments || []).find((x) => x.bookingId === b.id && x.taskType === 'FORWARD_DELIVERY');
    if (da) {
      da.status = 'COMPLETED';
      da.otpVerified = true;
      da.podNote = b.podNote || '';
      if (podPhoto) da.podPhotos = [String(podPhoto)];
    }
    if (!Array.isArray(db.rentals)) db.rentals = [];
    if (!db.rentals.some((rn) => rn.bookingId === b.id)) {
      const firstItem = b.items?.[0] || {};
      db.rentals.unshift({
        id: 'RNT-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        bookingId: b.id,
        customerEmail: b.customer?.email || '',
        vendorEmail: b.vendorEmail || firstItem.vendorEmail || 'vendor@stylezora.demo',
        startDate: firstItem.startDate || now.slice(0, 10),
        endDate: firstItem.endDate || computeEndDate(firstItem.startDate || now.slice(0, 10), firstItem.rental),
        originalEndDate: firstItem.endDate || computeEndDate(firstItem.startDate || now.slice(0, 10), firstItem.rental),
        gracePeriodHours: Number(db.rentalPolicy?.gracePeriodHours || 6),
        lateFeePerDay: Math.round(Number(b.total || 0) * (Number(db.rentalPolicy?.lateFeePercentPerDay || 25) / 100)),
        lateFeeAccrued: 0,
        extensionCount: 0,
        status: 'ACTIVE',
        activatedAt: now,
        createdAt: now,
      });
    }
    notifyBookingParticipants(b, {
      type: 'DELIVERED',
      title: `Delivered: ${b.id}`,
      customerMsg: `Order ${b.id} delivered! Your rental period is now active.`,
      vendorMsg: `Order ${b.id} delivered to customer.`,
    });
  }
  if (normNext === 'COMPLETED') {
    b.completedAt = now;
  }
  if (['CANCELLED', 'REJECTED', 'COMPLETED'].includes(normNext) || ['Refunded'].includes(s)) {
    releaseInventoryForBooking(b.id, `Booking moved to ${s}`);
  }
  logAudit(req.user, 'BOOKING_STATUS', b.id, `${prev} -> ${s}`);
  save();

  if (b.customer?.email && ['confirmed', 'Booking Confirmed', 'out_for_delivery', 'Out for Delivery', 'delivered', 'Delivered', 'Ready for Pickup', 'Completed'].includes(s)) {
    sendEmail({
      to: b.customer.email,
      subject: `STYLEZORA Order ${b.id} — ${s.replace(/_/g, ' ').toUpperCase()}`,
      text: `Hi ${b.customer.name || 'Customer'}, your rental order ${b.id} is now ${s}.${['Out for Delivery', 'out_for_delivery'].includes(s) && b.deliveryOtp ? ` Delivery OTP: ${b.deliveryOtp}` : ''}`,
    }).catch(() => {});
  }

  res.json(b);
});

// Product Visit & Inspection (Vendor / Admin)
r.post('/bookings/:id/inspection', auth, (req, res) => {
  if (!['vendor', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Only vendor or admin can manage inspections' });
  }
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const { action = 'schedule', scheduledDate = '', scheduledTime = '', notes = '' } = req.body || {};
  const now = new Date().toISOString();
  if (!b.inspection) b.inspection = { status: 'Not Scheduled', scheduledDate: '', scheduledTime: '', notes: '', history: [] };
  if (!Array.isArray(b.inspection.history)) b.inspection.history = [];
  if (!Array.isArray(b.timeline)) b.timeline = [];

  if (action === 'complete') {
    b.inspection.status = 'Completed';
    if (scheduledDate) b.inspection.scheduledDate = String(scheduledDate);
    if (scheduledTime) b.inspection.scheduledTime = String(scheduledTime);
    b.inspection.notes = String(notes || b.inspection.notes || 'Product inspected and ready for customer confirmation');
    b.inspection.completedAt = now;
    b.inspection.completedBy = req.user.name || req.user.email;
    b.inspection.history.push({
      action: 'Inspection Completed',
      at: now,
      by: req.user.name || req.user.email,
      scheduledDate: b.inspection.scheduledDate,
      scheduledTime: b.inspection.scheduledTime,
      notes: b.inspection.notes,
    });
    b.status = 'Awaiting Customer Confirmation';
    b.timeline.push({ status: 'Inspection Completed', at: now, by: req.user.name || req.user.email, note: b.inspection.notes });
    b.timeline.push({ status: 'Awaiting Customer Confirmation', at: now, by: req.user.name || req.user.email, note: 'Waiting for customer to Accept or Reject after inspection.' });
  } else {
    b.inspection.status = 'Scheduled';
    b.inspection.scheduledDate = String(scheduledDate);
    b.inspection.scheduledTime = String(scheduledTime);
    b.inspection.notes = String(notes || 'Visit / inspection scheduled');
    b.inspection.history.push({
      action: 'Inspection Scheduled',
      at: now,
      by: req.user.name || req.user.email,
      scheduledDate: b.inspection.scheduledDate,
      scheduledTime: b.inspection.scheduledTime,
      notes: b.inspection.notes,
    });
    b.status = 'Inspection Pending';
    b.timeline.push({ status: 'Inspection Pending', at: now, by: req.user.name || req.user.email, note: `Scheduled for ${scheduledDate} ${scheduledTime}` });
  }

  logAudit(req.user, 'BOOKING_INSPECTION', b.id, `${b.inspection.status} — ${b.inspection.notes}`);
  save();
  res.json(b);
});

// Customer Inspection Decision (Accept -> Awaiting Final Payment, Reject -> Refund Pending)
r.post('/bookings/:id/customer-decision', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const { decision, note = '' } = req.body || {};
  if (!['accept', 'reject'].includes(decision)) {
    return res.status(400).json({ message: 'Decision must be accept or reject' });
  }

  const now = new Date().toISOString();
  if (!b.inspection) b.inspection = { history: [] };
  if (!Array.isArray(b.inspection.history)) b.inspection.history = [];
  if (!Array.isArray(b.timeline)) b.timeline = [];
  if (!b.paymentSummary) {
    const pricing = b.pricing || computeBookingPricing(b.items);
    b.paymentSummary = {
      advanceAmount: pricing.advanceAmount,
      advanceStatus: 'Paid',
      remainingAmount: pricing.remainingAmount,
      finalStatus: 'Pending',
      securityDeposit: pricing.securityDeposit,
      depositStatus: pricing.securityDeposit > 0 ? 'Pending' : 'Not Required',
      refundAmount: 0,
      depositRefundAmount: 0,
    };
  }

  if (decision === 'accept') {
    b.inspection.customerDecision = 'Accepted';
    b.inspection.history.push({
      action: 'Customer Accepted',
      at: now,
      by: req.user.name || req.user.email,
      notes: String(note || 'Customer accepted product condition after inspection'),
    });
    const finalDue = Number(b.paymentSummary.remainingAmount || 0) + Number(b.paymentSummary.securityDeposit || 0);
    b.status = finalDue > 0 ? 'Awaiting Final Payment' : 'Ready for Pickup';
    b.timeline.push({
      status: b.status,
      at: now,
      by: req.user.name || req.user.email,
      note: finalDue > 0 ? `Customer accepted. Remaining ₹${b.paymentSummary.remainingAmount} + Deposit ₹${b.paymentSummary.securityDeposit} due.` : 'Customer accepted. Ready for pickup.',
    });
  } else {
    b.inspection.customerDecision = 'Rejected';
    b.inspection.history.push({
      action: 'Customer Rejected',
      at: now,
      by: req.user.name || req.user.email,
      notes: String(note || 'Customer rejected product after inspection'),
    });
    b.status = 'Refund Pending';
    b.paymentSummary.refundStatus = 'Pending';
    b.timeline.push({
      status: 'Refund Pending',
      at: now,
      by: req.user.name || req.user.email,
      note: String(note || 'Inspection rejected by customer. Pending admin refund review.'),
    });
  }

  logAudit(req.user, 'INSPECTION_DECISION', b.id, `${decision.toUpperCase()}: ${note || ''}`);
  save();
  res.json(b);
});

// Choose Cash/UPI at Delivery for Remaining 80% + Security Deposit
r.post('/bookings/:id/cod-final', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });
  const pricing = b.pricing || computeBookingPricing(b.items);
  b.pricing = pricing;
  if (!b.paymentSummary) b.paymentSummary = {};
  b.paymentSummary.finalStatus = 'Due at Delivery';
  b.paymentSummary.depositStatus = pricing.securityDeposit > 0 ? 'Due at Delivery' : 'Not Required';
  b.status = 'Ready for Pickup';
  const now = new Date().toISOString();
  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: 'Ready for Pickup',
    at: now,
    by: req.user.name || req.user.email,
    note: `Customer selected Cash/UPI at Delivery for Remaining ₹${pricing.remainingAmount} + Deposit ₹${pricing.securityDeposit}.`,
  });
  logAudit(req.user, 'COD_FINAL_SELECTED', b.id, `Due at delivery ₹${pricing.remainingAmount + pricing.securityDeposit}`);
  save();
  res.json(b);
});

// Collect Remaining 80% + Security Deposit at Delivery / Visit (Vendor / Delivery / Admin)
r.post('/bookings/:id/collect-final', auth, (req, res) => {
  if (!['admin', 'vendor', 'delivery'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to collect final payment' });
  }
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const pricing = b.pricing || computeBookingPricing(b.items);
  b.pricing = pricing;
  if (!b.paymentSummary) b.paymentSummary = {};
  if (b.paymentSummary.finalStatus === 'Paid') {
    return res.status(409).json({ message: 'Remaining rental payment already recorded as Paid' });
  }

  const { method = 'Cash / UPI at Delivery' } = req.body || {};
  const now = new Date().toISOString();
  const collectedAmount = pricing.remainingAmount + pricing.securityDeposit;
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const comm = Math.round(pricing.remainingAmount * rate);

  b.paymentSummary.finalStatus = 'Paid';
  b.paymentSummary.finalPaidAt = now;
  b.paymentSummary.depositStatus = pricing.securityDeposit > 0 ? 'Held' : 'Not Required';
  if (b.status === 'Awaiting Final Payment') {
    b.status = 'Ready for Pickup';
  }
  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: b.status,
    at: now,
    by: req.user.name || req.user.email,
    note: `Collected ₹${collectedAmount} (${method}) — Remaining ₹${pricing.remainingAmount} + Deposit ₹${pricing.securityDeposit}.`,
  });

  if (!Array.isArray(db.transactions)) db.transactions = [];
  db.transactions.unshift({
    id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
    bookingId: b.id,
    stage: 'final',
    customer: b.customer?.name || 'Customer',
    customerEmail: b.customer?.email || '',
    method: String(method),
    amount: collectedAmount,
    rentalComponent: pricing.remainingAmount,
    depositComponent: pricing.securityDeposit,
    commission: comm,
    netPayout: Math.max(0, pricing.remainingAmount - comm),
    status: 'Paid',
    createdAt: now,
  });

  logAudit(req.user, 'FINAL_PAYMENT_COLLECTED', b.id, `₹${collectedAmount} via ${method}`);
  save();
  res.json(b);
});

// Admin Manual Refund & Security Deposit Refund
r.post('/bookings/:id/refund', auth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can issue refunds' });
  }
  const b = (db.bookings || []).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const { refundAmount = 0, depositRefundAmount = 0, reason = 'Manual refund processed by Admin' } = req.body || {};
  const rAmt = Math.max(0, Number(refundAmount || 0));
  const dAmt = Math.max(0, Number(depositRefundAmount || 0));
  const totalRefund = rAmt + dAmt;
  if (totalRefund <= 0) {
    return res.status(400).json({ message: 'Provide a positive refundAmount or depositRefundAmount' });
  }

  const now = new Date().toISOString();
  if (!b.paymentSummary) b.paymentSummary = {};
  b.paymentSummary.refundAmount = Number(b.paymentSummary.refundAmount || 0) + rAmt;
  b.paymentSummary.depositRefundAmount = Number(b.paymentSummary.depositRefundAmount || 0) + dAmt;
  b.paymentSummary.refundStatus = 'Refunded';
  if (dAmt > 0) b.paymentSummary.depositStatus = 'Refunded';
  b.paymentSummary.refundedAt = now;

  if (['Refund Pending', 'Cancelled', 'cancelled'].includes(b.status)) {
    b.status = 'Refunded';
  } else if (['Return Requested', 'Return Inspection', 'Delivered', 'Rental Active'].includes(b.status)) {
    b.status = 'Completed';
  }

  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: b.status,
    at: now,
    by: req.user.name || req.user.email,
    note: `Refund ₹${totalRefund} (Rental: ₹${rAmt}, Deposit: ₹${dAmt}) — ${reason}`,
  });

  if (!Array.isArray(db.transactions)) db.transactions = [];
  db.transactions.unshift({
    id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
    bookingId: b.id,
    stage: 'refund',
    customer: b.customer?.name || 'Customer',
    customerEmail: b.customer?.email || '',
    method: 'Admin Refund',
    amount: -totalRefund,
    rentalComponent: -rAmt,
    depositComponent: -dAmt,
    commission: 0,
    netPayout: -totalRefund,
    status: 'Refunded',
    reason: String(reason),
    createdAt: now,
  });

  logAudit(req.user, 'BOOKING_REFUND', b.id, `₹${totalRefund} (${reason})`);
  save();

  if (b.customer?.email) {
    sendEmail({
      to: b.customer.email,
      subject: `STYLEZORA Refund Processed — ${b.id}`,
      text: `Hi ${b.customer.name || 'Customer'}, a refund of ₹${totalRefund} (Rental: ₹${rAmt}, Security Deposit: ₹${dAmt}) has been processed for booking ${b.id}.`,
    }).catch(() => {});
  }

  res.json(b);
});

// Policy-Based Booking Cancellation (Customer / Admin)
r.post('/bookings/:id/cancel', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const norm = normalizeStatus(b.status);
  const blockedAfter = new Set(['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RENTAL_ACTIVE', 'COMPLETED', 'CANCELLED', 'REJECTED']);
  if (blockedAfter.has(norm) && req.user.role !== 'admin') {
    return res.status(400).json({ message: `Booking in status "${b.status}" cannot be cancelled. Request a return or contact support.` });
  }

  const reason = String(req.body?.reason || 'Cancelled by customer').trim().slice(0, 200);
  const now = new Date();
  const startStr = b.items?.[0]?.startDate;
  const hoursBeforeStart = startStr ? (new Date(`${startStr}T00:00:00`).getTime() - now.getTime()) / 3600000 : 999;
  const freeHours = Number(db.rentalPolicy?.freeCancelHoursBeforeStart ?? 48);
  const latePct = Number(db.rentalPolicy?.lateCancelFeePercent ?? 20);

  const ps = b.paymentSummary || {};
  const paidRental =
    (ps.advanceStatus === 'Paid' ? Number(ps.advanceAmountPaid ?? ps.advanceAmount ?? 0) : 0) +
    (ps.finalStatus === 'Paid' ? Number(ps.remainingAmount || 0) : 0);
  const paidDeposit = ps.depositStatus === 'Held' ? Number(ps.securityDeposit || 0) : 0;
  const totalPaid = paidRental + paidDeposit;

  const cancellationFee = hoursBeforeStart >= freeHours ? 0 : Math.round(paidRental * (latePct / 100));
  const refundableAmount = Math.max(0, totalPaid - cancellationFee);

  b.status = 'CANCELLED';
  b.cancellation = {
    reason,
    cancelledBy: req.user.email,
    cancelledAt: now.toISOString(),
    cancellationFee,
    refundableAmount,
  };
  b.updatedAt = now.toISOString();
  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: 'CANCELLED',
    at: now.toISOString(),
    by: req.user.name || req.user.email,
    note: `Cancelled (${reason}). Fee: ₹${cancellationFee}, Refundable: ₹${refundableAmount}.`,
  });

  releaseInventoryForBooking(b.id, `Cancelled: ${reason}`);

  if (refundableAmount > 0) {
    if (!Array.isArray(db.refunds)) db.refunds = [];
    db.refunds.unshift({
      id: 'RFD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      bookingId: b.id,
      customerEmail: b.customer?.email || '',
      type: 'CANCELLATION',
      gateway: 'ledger',
      requestedAmount: refundableAmount,
      deductionAmount: cancellationFee,
      refundedAmount: 0,
      reason,
      status: 'PENDING',
      initiatedBy: req.user.email,
      createdAt: now.toISOString(),
    });
    if (b.paymentSummary) b.paymentSummary.refundStatus = 'Pending';
  }

  notifyBookingParticipants(b, {
    type: 'BOOKING_CANCELLED',
    title: `Booking ${b.id} Cancelled`,
    customerMsg: `Your booking ${b.id} has been cancelled.${refundableAmount > 0 ? ` Refund of ₹${refundableAmount} initiated.` : ''}`,
    vendorMsg: `Booking ${b.id} was cancelled (${reason}). Inventory has been released.`,
    adminMsg: refundableAmount > 0 ? `Cancellation refund ₹${refundableAmount} pending for ${b.id}.` : '',
  });
  logAudit(req.user, 'BOOKING_CANCELLED', b.id, `${reason} (Fee ₹${cancellationFee}, Refund ₹${refundableAmount})`);
  save();
  res.json(b);
});

// Vendor Accept / Reject Booking
r.post('/bookings/:id/vendor-decision', auth, (req, res) => {
  if (!['vendor', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Only vendor or admin can accept or reject bookings' });
  }
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const { decision, reason = '' } = req.body || {};
  if (!['accept', 'reject'].includes(decision)) {
    return res.status(400).json({ message: 'Decision must be accept or reject' });
  }
  const now = new Date().toISOString();
  if (!Array.isArray(b.timeline)) b.timeline = [];

  if (decision === 'accept') {
    b.status = 'VENDOR_ACCEPTED';
    b.updatedAt = now;
    b.timeline.push({
      status: 'VENDOR_ACCEPTED',
      at: now,
      by: req.user.name || req.user.email,
      note: 'Vendor confirmed inventory & accepted booking.',
    });
    notifyBookingParticipants(b, {
      type: 'VENDOR_ACCEPTED',
      title: `Vendor Accepted ${b.id}`,
      customerMsg: `Great news! The boutique accepted your booking ${b.id} and is preparing your look.`,
    });
    logAudit(req.user, 'VENDOR_ACCEPTED', b.id, 'Accepted by vendor');
  } else {
    const rejReason = String(reason || 'Inventory unavailable with vendor').trim().slice(0, 200);
    b.status = 'REJECTED';
    b.updatedAt = now;
    b.rejectionReason = rejReason;
    b.timeline.push({
      status: 'REJECTED',
      at: now,
      by: req.user.name || req.user.email,
      note: `Vendor rejected booking: ${rejReason}`,
    });
    releaseInventoryForBooking(b.id, `Vendor rejected: ${rejReason}`);

    const ps = b.paymentSummary || {};
    const paidTotal =
      (ps.advanceStatus === 'Paid' ? Number(ps.advanceAmountPaid ?? ps.advanceAmount ?? 0) : 0) +
      (ps.finalStatus === 'Paid' ? Number(ps.remainingAmount || 0) : 0) +
      (ps.depositStatus === 'Held' ? Number(ps.securityDeposit || 0) : 0);

    if (paidTotal > 0) {
      if (!Array.isArray(db.refunds)) db.refunds = [];
      db.refunds.unshift({
        id: 'RFD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        bookingId: b.id,
        customerEmail: b.customer?.email || '',
        type: 'VENDOR_REJECTION',
        gateway: 'ledger',
        requestedAmount: paidTotal,
        deductionAmount: 0,
        refundedAmount: 0,
        reason: rejReason,
        status: 'PENDING',
        initiatedBy: req.user.email,
        createdAt: now,
      });
      if (b.paymentSummary) b.paymentSummary.refundStatus = 'Pending';
    }

    notifyBookingParticipants(b, {
      type: 'VENDOR_REJECTED',
      title: `Booking ${b.id} Rejected`,
      customerMsg: `Vendor could not fulfill booking ${b.id} (${rejReason}).${paidTotal > 0 ? ` Full refund of ₹${paidTotal} initiated.` : ''}`,
      adminMsg: `Vendor rejected ${b.id} (${rejReason}). Refund ₹${paidTotal} pending.`,
    });
    logAudit(req.user, 'VENDOR_REJECTED', b.id, rejReason);
  }

  save();
  res.json(b);
});

// In-App Notifications Feed
r.get('/notifications', auth, (req, res) => {
  const list = (db.notifications || []).filter(
    (n) => n.recipientEmail === req.user.email || (req.user.role === 'admin' && n.recipientRole === 'admin')
  );
  res.json({
    notifications: list,
    unreadCount: list.filter((n) => !n.read).length,
  });
});

r.patch('/notifications/read', auth, (req, res) => {
  const { id } = req.body || {};
  let updated = 0;
  (db.notifications || []).forEach((n) => {
    const owns = n.recipientEmail === req.user.email || (req.user.role === 'admin' && n.recipientRole === 'admin');
    if (owns && (!id || n.id === id) && !n.read) {
      n.read = true;
      updated += 1;
    }
  });
  if (updated) save();
  res.json({ updated });
});

// Reverse Return Pickup Workflow (Accept -> Return OTP + Checklist Pickup -> Vendor Handover Ack)
r.post('/bookings/:id/return-pickup', auth, (req, res) => {
  if (!['delivery', 'vendor', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized for return pickup operations' });
  }
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const { action = 'accept', returnOtp = '', checklist = {}, pickupNote = '', pickupPhoto = '' } = req.body || {};
  const now = new Date().toISOString();
  if (!Array.isArray(db.deliveryAssignments)) db.deliveryAssignments = [];
  if (!Array.isArray(b.timeline)) b.timeline = [];
  if (!b.returnOtp) b.returnOtp = String(Math.floor(1000 + Math.random() * 9000));

  let da = db.deliveryAssignments.find((x) => x.bookingId === b.id && x.taskType === 'RETURN_PICKUP');
  if (!da) {
    da = {
      id: 'RET-DLV-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      bookingId: b.id,
      taskType: 'RETURN_PICKUP',
      deliveryPartnerEmail: req.user.role === 'delivery' ? req.user.email : 'delivery@stylezora.demo',
      vendorEmail: b.vendorEmail || b.items?.[0]?.vendorEmail || 'vendor@stylezora.demo',
      customerEmail: b.customer?.email || '',
      pickupAddress: `${b.customer?.address || ''}, ${b.customer?.city || ''} ${b.customer?.pin || ''}`,
      dropAddress: b.pickupAddress || 'StyleZora Boutique Hub',
      otpRequired: b.returnOtp,
      status: 'ASSIGNED',
      createdAt: now,
    };
    db.deliveryAssignments.unshift(da);
  }

  if (action === 'accept') {
    da.status = 'ACCEPTED';
    b.status = 'RETURN_PICKUP_SCHEDULED';
    b.returnStatus = 'PICKUP_SCHEDULED';
    b.updatedAt = now;
    b.timeline.push({
      status: 'RETURN_PICKUP_SCHEDULED',
      at: now,
      by: req.user.name || req.user.email,
      note: `Return pickup scheduled. Return OTP: ${b.returnOtp}`,
    });
    notifyBookingParticipants(b, {
      type: 'RETURN_PICKUP_SCHEDULED',
      title: `Return Pickup Scheduled: ${b.id}`,
      customerMsg: `Delivery partner accepted your return pickup for ${b.id}. Share Return OTP ${b.returnOtp} at handover.`,
    });
  } else if (action === 'pickup') {
    if (!['delivery', 'admin'].includes(req.user.role)) {
      return res.status(403).json({ message: 'Only delivery partner or admin can complete return pickup' });
    }
    if (String(returnOtp || '').trim() !== String(b.returnOtp)) {
      return res.status(400).json({ message: 'Invalid Return OTP. Ask customer for the 4-digit Return OTP.' });
    }
    da.status = 'PICKED_UP';
    da.otpVerified = true;
    da.checklist = {
      tagIntact: Boolean(checklist.tagIntact),
      noStains: Boolean(checklist.noStains),
      noTears: Boolean(checklist.noTears),
      accessoriesComplete: Boolean(checklist.accessoriesComplete),
    };
    da.podNote = String(pickupNote || '').trim().slice(0, 200);
    if (pickupPhoto) da.podPhotos = [String(pickupPhoto)];

    b.status = 'RETURN_PICKED_UP';
    b.returnStatus = 'PICKED_UP';
    b.returnPickup = {
      pickedUpAt: now,
      by: req.user.email,
      checklist: da.checklist,
      note: da.podNote,
    };
    b.updatedAt = now;
    b.timeline.push({
      status: 'RETURN_PICKED_UP',
      at: now,
      by: req.user.name || req.user.email,
      note: `Return picked up from customer (OTP verified). ${da.podNote || ''}`.trim(),
    });
    notifyBookingParticipants(b, {
      type: 'RETURN_PICKED_UP',
      title: `Return Picked Up: ${b.id}`,
      customerMsg: `Return parcel for ${b.id} picked up and en route to boutique.`,
      vendorMsg: `Return parcel for ${b.id} picked up by courier; arriving for inspection.`,
    });
  } else if (action === 'vendor_ack') {
    if (!['vendor', 'delivery', 'admin'].includes(req.user.role)) {
      return res.status(403).json({ message: 'Not authorized to acknowledge return handover' });
    }
    da.status = 'COMPLETED';
    da.vendorAcknowledged = true;
    b.status = 'INSPECTION_PENDING';
    b.returnStatus = 'INSPECTION_PENDING';
    b.updatedAt = now;
    b.timeline.push({
      status: 'INSPECTION_PENDING',
      at: now,
      by: req.user.name || req.user.email,
      note: 'Returned product received & acknowledged by vendor. Inspection pending.',
    });
    notifyBookingParticipants(b, {
      type: 'INSPECTION_PENDING',
      title: `Return Received by Boutique: ${b.id}`,
      customerMsg: `Your returned outfit for ${b.id} reached the boutique. Quality inspection is in progress.`,
      vendorMsg: `Return for ${b.id} acknowledged. Please submit the 10-point return inspection.`,
    });
  } else {
    return res.status(400).json({ message: 'Invalid return-pickup action (use accept | pickup | vendor_ack)' });
  }

  logAudit(req.user, 'RETURN_PICKUP_' + action.toUpperCase(), b.id, b.status);
  save();
  res.json(b);
});

// Rental Period Lifecycle & Overdue Check
r.get('/rentals/status', auth, (req, res) => {
  const all = evaluateRentalLifecycle();
  const mine = visible(req.user);
  const mineIds = new Set(mine.map((b) => b.id));
  const list = req.user.role === 'admin' ? all : all.filter((rn) => mineIds.has(rn.bookingId));
  res.json({ rentals: list, policy: db.rentalPolicy || {} });
});

// Rental Extension Availability & Price Quote
r.post('/bookings/:id/extend/quote', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });
  try {
    const quote = quoteRentalExtension(b, req.body?.newEndDate);
    res.json(quote);
  } catch (err) {
    res.status(err.status || 400).json({ message: err.message });
  }
});

// Bulk Update Booking Status
r.post('/bookings/bulk-status', auth, (req, res) => {
  const { ids = [], status } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || !status) {
    return res.status(400).json({ message: 'Provide booking ids and status' });
  }
  if (!NEXT[req.user.role]?.includes(status)) {
    return res.status(403).json({ message: 'Your role cannot set this status' });
  }
  const allowed = visible(req.user);
  let updated = 0;
  ids.forEach((id) => {
    const b = allowed.find((x) => x.id === id);
    if (b) {
      b.status = status;
      updated += 1;
    }
  });
  logAudit(req.user, 'BOOKING_BULK_STATUS', `${updated} orders`, `Set status -> ${status}`);
  save();
  res.json({ updated, status, auditLogs: db.auditLogs || [] });
});

// Delete Booking (Admin only)
r.delete('/bookings/:id', auth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can remove bookings' });
  }
  const idx = db.bookings.findIndex((x) => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Booking not found' });
  const [removed] = db.bookings.splice(idx, 1);
  releaseInventoryForBooking(removed.id, 'Booking deleted by admin');
  logAudit(req.user, 'BOOKING_DELETED', removed.id, removed.customer?.name || '');
  save();
  res.json({ message: 'Booking deleted', id: removed.id });
});

// Add Product (Admin or Vendor)
r.post('/products', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to add products' });
  }
  if (req.user.role === 'vendor' && db.permissions?.vendorManageProducts === false) {
    return res.status(403).json({ message: 'Vendor catalog management is disabled by Admin' });
  }
  const {
    name,
    category,
    mainCategory,
    subcategory,
    productType,
    collection,
    price,
    mrp,
    sizes,
    colors,
    color,
    days,
    image,
    gallery,
    tag,
    stock,
    desc,
    gender,
    ageGroup,
    condition,
    occasion,
    fabric,
    deposit,
    featured,
  } = req.body || {};
  if (!name || !price || !category) {
    return res.status(400).json({ message: 'Provide name, category, and price' });
  }
  // Rental Business Rule: Used consumable makeup/skincare cannot be rented
  const isConsumable = /\b(face makeup|eye makeup|lip makeup|lipstick|mascara|cream|serum|foundation|primer)\b/i.test(
    `${mainCategory || ''} ${subcategory || ''} ${category || ''} ${productType || ''} ${name || ''}`
  );
  const isSealedAddon = Boolean(req.body?.isSealedAddon) || /sealed/i.test(`${name} ${desc || ''}`);
  if (isConsumable && String(condition || 'New') !== 'New' && !isSealedAddon) {
    return res.status(400).json({
      message: 'Used consumable makeup and skincare products cannot be offered for rental. Only sealed, unused add-ons or sanitized reusable tools/equipment are allowed.',
    });
  }
  if (req.user.role === 'vendor') {
    const activeCats = (db.categories || MASTER_CATEGORIES).filter((c) => c.active !== false);
    const catMatch = activeCats.some(
      (c) =>
        c.name.toLowerCase() === String(mainCategory || category).trim().toLowerCase() ||
        (c.subcategories || []).some((s) => s.name.toLowerCase() === String(category).trim().toLowerCase())
    );
    if (activeCats.length > 0 && !catMatch) {
      return res.status(400).json({
        message: `Category "${category}" is not an active Master Category. Request approval from Admin first.`,
      });
    }
  }
  const unitPrice = Number(price);
  const newProduct = {
    id: Date.now(),
    name: String(name).trim(),
    category: String(category).trim(),
    mainCategory: String(mainCategory || category).trim(),
    subcategory: String(subcategory || '').trim(),
    productType: String(productType || '').trim(),
    collection: String(collection || (occasion ? `${occasion} Collection` : 'Curated Collection')).trim(),
    price: unitPrice,
    mrp: Number(mrp || unitPrice * 3),
    days: String(days || '3 days'),
    sizes: Array.isArray(sizes) && sizes.length ? sizes : ['S', 'M', 'L', 'XL'],
    colors: Array.isArray(colors) && colors.length ? colors : [String(color || 'Classic')],
    color: String(color || (Array.isArray(colors) && colors[0]) || 'Classic'),
    image: String(image || 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900'),
    gallery: Array.isArray(gallery) ? gallery.slice(0, 3) : [],
    tag: String(tag || 'New Arrival'),
    stock: Number(stock ?? 5),
    desc: String(desc || 'Designer luxury rental piece for special occasions.'),
    gender: String(gender || 'Women'),
    ageGroup: String(ageGroup || 'Adults'),
    condition: String(condition || 'New'),
    occasion: String(occasion || 'Wedding'),
    fabric: String(fabric || ''),
    deposit: Number(deposit ?? Math.round(unitPrice * 0.2)),
    featured: Boolean(featured),
    vendorEmail: req.user.email,
    addedBy: req.user.email,
    createdAt: new Date().toISOString(),
  };

  db.products.unshift(newProduct);
  logAudit(req.user, 'PRODUCT_CREATED', newProduct.name, `${newProduct.category} · ₹${newProduct.price}`);
  save();
  res.status(201).json(newProduct);
});

// Edit Product
r.put('/products/:id', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to edit products' });
  }
  if (req.user.role === 'vendor' && db.permissions?.vendorManageProducts === false) {
    return res.status(403).json({ message: 'Vendor catalog management is disabled by Admin' });
  }
  const id = Number(req.params.id);
  const p = (db.products || products).find((x) => x.id === id);
  if (!p) return res.status(404).json({ message: 'Product not found' });
  if (req.user.role === 'vendor' && !isVendorProduct(p, req.user.email)) {
    return res.status(403).json({ message: 'You can only edit your own boutique outfits' });
  }

  const {
    name,
    category,
    mainCategory,
    subcategory,
    productType,
    price,
    mrp,
    sizes,
    days,
    image,
    gallery,
    tag,
    stock,
    desc,
    gender,
    ageGroup,
    condition,
    occasion,
    color,
    deposit,
    featured,
    active,
  } = req.body || {};

  if (price !== undefined && price !== '') {
    const parsedPrice = Number(price);
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      return res.status(400).json({ message: 'Valid positive rental price is required' });
    }
    p.price = parsedPrice;
    if (deposit === undefined) p.deposit = Math.round(parsedPrice * 0.2);
    if ((mrp === undefined || mrp === '') && Number(p.mrp || 0) < parsedPrice) {
      p.mrp = parsedPrice * 3;
    }
  }
  if (mrp !== undefined && mrp !== '') {
    const parsedMrp = Number(mrp);
    if (Number.isFinite(parsedMrp) && parsedMrp > 0) p.mrp = parsedMrp;
  }
  if (name !== undefined && String(name).trim()) p.name = String(name).trim();
  if (category !== undefined && String(category).trim()) p.category = String(category).trim();
  if (mainCategory !== undefined && String(mainCategory).trim()) p.mainCategory = String(mainCategory).trim();
  if (subcategory !== undefined) p.subcategory = String(subcategory).trim();
  if (productType !== undefined) p.productType = String(productType).trim();
  if (days !== undefined) p.days = String(days);
  if (sizes !== undefined && Array.isArray(sizes) && sizes.length) p.sizes = sizes;
  if (image !== undefined && String(image).trim()) p.image = String(image).trim();
  if (gallery !== undefined && Array.isArray(gallery)) p.gallery = gallery.slice(0, 3);
  if (tag !== undefined) p.tag = String(tag);
  if (stock !== undefined && stock !== '' && Number.isFinite(Number(stock))) p.stock = Math.max(0, Number(stock));
  if (desc !== undefined) p.desc = String(desc);
  if (gender !== undefined) p.gender = String(gender);
  if (ageGroup !== undefined) p.ageGroup = String(ageGroup);
  if (condition !== undefined) p.condition = String(condition);
  if (occasion !== undefined) p.occasion = String(occasion);
  if (color !== undefined) p.color = String(color);
  if (deposit !== undefined && deposit !== '' && Number.isFinite(Number(deposit))) p.deposit = Math.max(0, Number(deposit));
  if (featured !== undefined) p.featured = Boolean(featured);
  if (active !== undefined) p.active = Boolean(active);
  p.updatedAt = new Date().toISOString();

  logAudit(req.user, 'PRODUCT_UPDATED', p.name, `ID ${p.id}`);
  save();
  res.json(p);
});

// Update Product Inventory (Stock & Condition)
r.patch('/products/:id/inventory', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to update inventory' });
  }
  const id = Number(req.params.id);
  const p = (db.products || products).find((x) => x.id === id);
  if (!p) return res.status(404).json({ message: 'Product not found' });
  if (req.user.role === 'vendor' && !isVendorProduct(p, req.user.email)) {
    return res.status(403).json({ message: 'You can only update your own boutique outfits' });
  }
  const { stock, condition } = req.body || {};
  if (stock !== undefined) p.stock = Math.max(0, Number(stock) || 0);
  if (condition !== undefined) p.condition = String(condition).trim().slice(0, 60);
  logAudit(req.user, 'INVENTORY_UPDATED', p.name, `stock=${p.stock}, condition=${p.condition || 'Steam-sanitised'}`);
  save();
  res.json(p);
});

// Update Product Blocked Dates (Maintenance / Offline Calendar)
r.patch('/products/:id/blocked-dates', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  const id = Number(req.params.id);
  const p = (db.products || products).find((x) => x.id === id);
  if (!p) return res.status(404).json({ message: 'Product not found' });
  if (req.user.role === 'vendor' && !isVendorProduct(p, req.user.email)) {
    return res.status(403).json({ message: 'You can only manage dates for your own outfits' });
  }
  const dates = Array.isArray(req.body?.blockedDates)
    ? Array.from(new Set(req.body.blockedDates.map((d) => String(d).slice(0, 10)).filter(Boolean))).sort()
    : [];
  p.blockedDates = dates;
  logAudit(req.user, 'BLOCKED_DATES_UPDATED', p.name, `${dates.length} blocked dates`);
  save();
  res.json(p);
});

// Delete Product
r.delete('/products/:id', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to delete products' });
  }
  if (req.user.role === 'vendor' && db.permissions?.vendorManageProducts === false) {
    return res.status(403).json({ message: 'Vendor catalog management is disabled by Admin' });
  }
  const id = Number(req.params.id);
  const idx = (db.products || products).findIndex((x) => x.id === id);
  if (idx === -1) return res.status(404).json({ message: 'Product not found' });
  if (req.user.role === 'vendor' && !isVendorProduct(db.products[idx], req.user.email)) {
    return res.status(403).json({ message: 'You can only delete your own boutique outfits' });
  }

  const [removed] = db.products.splice(idx, 1);
  logAudit(req.user, 'PRODUCT_DELETED', removed.name, `ID ${removed.id}`);
  save();
  res.json({ message: 'Product deleted', id: removed.id });
});

// Returns Management
r.get('/returns', auth, (req, res) => {
  const list = req.user.role === 'customer'
    ? (db.returns || []).filter(x => x.customerEmail === req.user.email)
    : (db.returns || []);
  res.json(list);
});

r.post('/returns', (req, res) => {
  const {
    bookingId,
    customerName,
    customerEmail,
    customerPhone,
    reason,
    notes,
    pickupDate = '',
    pickupSlot = 'Morning (9 AM – 1 PM)',
    images = [],
    items,
  } = req.body || {};
  if (!bookingId || !reason) {
    return res.status(400).json({ message: 'Provide booking ID and return reason' });
  }
  const cleanId = String(bookingId).trim().toUpperCase();
  const booking = (db.bookings || []).find((b) => String(b.id).toUpperCase() === cleanId);
  const now = new Date().toISOString();
  const ret = {
    id: 'RET-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    bookingId: cleanId,
    customerName: String(customerName || booking?.customer?.name || ''),
    customerEmail: String(customerEmail || booking?.customer?.email || '').toLowerCase(),
    customerPhone: String(customerPhone || booking?.customer?.phone || ''),
    reason: String(reason),
    notes: String(notes || ''),
    pickupDate: String(pickupDate || now.slice(0, 10)),
    pickupSlot: String(pickupSlot || 'Morning (9 AM – 1 PM)'),
    images: Array.isArray(images) ? images.slice(0, 5) : [],
    items: Array.isArray(items) ? items : booking?.items || [],
    status: 'pending',
    step: 1,
    createdAt: now,
  };
  if (!Array.isArray(db.returns)) db.returns = [];
  db.returns.unshift(ret);

  if (booking) {
    booking.status = 'RETURN_REQUESTED';
    booking.returnStatus = 'REQUESTED';
    booking.updatedAt = now;
    if (!Array.isArray(booking.timeline)) booking.timeline = [];
    booking.timeline.push({
      status: 'RETURN_REQUESTED',
      at: now,
      by: ret.customerName || ret.customerEmail || 'Customer',
      note: `Return requested (${ret.reason}). Pickup: ${ret.pickupDate} ${ret.pickupSlot}`,
    });
    notifyBookingParticipants(booking, {
      type: 'RETURN_REQUESTED',
      title: `Return Requested: ${booking.id}`,
      customerMsg: `Return request ${ret.id} submitted for ${booking.id}.`,
      vendorMsg: `Customer requested return for ${booking.id} (${ret.reason}).`,
      deliveryMsg: `New return pickup request ${ret.id} for booking ${booking.id}.`,
    });
  }

  save();
  res.status(201).json(ret);
});

// 10-Point Vendor Return Inspection
r.post('/bookings/:id/return-inspection', auth, (req, res) => {
  if (!['vendor', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Only vendor or admin can submit return inspection' });
  }
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const {
    checklist = {},
    outcome = 'GOOD',
    beforePhotos = [],
    afterPhotos = [],
    notes = '',
    recommendedDeduction = 0,
  } = req.body || {};

  const now = new Date().toISOString();
  const ded = Math.max(0, Number(recommendedDeduction || 0));
  const dep = Number(b.paymentSummary?.securityDeposit || b.pricing?.securityDeposit || 0);
  const insp = {
    id: 'INSP-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    bookingId: b.id,
    vendorEmail: b.vendorEmail || req.user.email,
    inspectorEmail: req.user.email,
    checklist: {
      productReceived: Boolean(checklist.productReceived),
      correctProductVerified: Boolean(checklist.correctProductVerified),
      sizeVariantVerified: Boolean(checklist.sizeVariantVerified),
      goodCondition: Boolean(checklist.goodCondition),
      fabricIntact: Boolean(checklist.fabricIntact),
      noStains: Boolean(checklist.noStains),
      noTears: Boolean(checklist.noTears),
      accessoriesComplete: Boolean(checklist.accessoriesComplete),
      partsComplete: Boolean(checklist.partsComplete),
      noOtherDamage: Boolean(checklist.noOtherDamage),
    },
    outcome: ['GOOD', 'DAMAGED', 'MISSING_ACCESSORIES'].includes(outcome) ? outcome : 'GOOD',
    beforePhotos: Array.isArray(beforePhotos) ? beforePhotos.slice(0, 4) : [],
    afterPhotos: Array.isArray(afterPhotos) ? afterPhotos.slice(0, 4) : [],
    notes: String(notes || '').trim().slice(0, 400),
    recommendedDeduction: ded,
    status: ded > 0 || outcome !== 'GOOD' ? 'SUBMITTED' : 'APPROVED',
    createdAt: now,
  };

  if (!Array.isArray(db.returnInspections)) db.returnInspections = [];
  db.returnInspections.unshift(insp);
  b.returnInspection = insp;
  b.updatedAt = now;
  if (!Array.isArray(b.timeline)) b.timeline = [];

  if (insp.outcome === 'GOOD' && ded === 0) {
    b.status = 'COMPLETED';
    b.returnStatus = 'INSPECTION_PASSED';
    b.completedAt = now;
    releaseInventoryForBooking(b.id, 'Return inspection passed');
    if (dep > 0 && b.paymentSummary?.depositStatus === 'Held') {
      if (!Array.isArray(db.refunds)) db.refunds = [];
      db.refunds.unshift({
        id: 'RFD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        bookingId: b.id,
        customerEmail: b.customer?.email || '',
        type: 'SECURITY_DEPOSIT',
        gateway: 'ledger',
        requestedAmount: dep,
        deductionAmount: 0,
        refundedAmount: 0,
        reason: 'Return inspection passed — full security deposit refund',
        status: 'PENDING',
        initiatedBy: req.user.email,
        createdAt: now,
      });
    }
    b.timeline.push({
      status: 'COMPLETED',
      at: now,
      by: req.user.name || req.user.email,
      note: `10-point return inspection passed (${insp.notes || 'Good condition'}).`,
    });
    notifyBookingParticipants(b, {
      type: 'INSPECTION_COMPLETED',
      title: `Return Inspection Passed: ${b.id}`,
      customerMsg: `Your returned outfit for ${b.id} passed inspection.${dep > 0 ? ` Security deposit refund of ₹${dep} queued.` : ''}`,
    });
  } else {
    b.status = 'INSPECTION_PENDING';
    b.returnStatus = 'DEDUCTION_PROPOSED';
    b.timeline.push({
      status: 'INSPECTION_PENDING',
      at: now,
      by: req.user.name || req.user.email,
      note: `Return inspection flagged ${insp.outcome}. Recommended deduction: ₹${ded}. ${insp.notes}`,
    });
    if (b.items?.[0]?.id) {
      adjustProductConditionStock(b.items[0].id, {
        damagedDelta: insp.outcome === 'DAMAGED' ? 1 : 0,
        maintenanceDelta: 1,
        user: req.user,
        reason: `Return damage claim on ${b.id}`,
      });
    }
    notifyBookingParticipants(b, {
      type: 'INSPECTION_DEDUCTION',
      title: `Inspection Result for ${b.id}`,
      customerMsg: `Vendor reported ${insp.outcome} with proposed deduction ₹${ded}. You may challenge/dispute within ${db.rentalPolicy?.disputeWindowHours || 48}h.`,
      adminMsg: `Damage/deduction ₹${ded} proposed on ${b.id}.`,
    });
  }

  logAudit(req.user, 'RETURN_INSPECTION', b.id, `${insp.outcome} (deduction ₹${ded})`);
  save();
  res.json(b);
});

// Customer Dispute / Challenge Deduction
r.post('/bookings/:id/dispute', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ message: 'Booking not found' });

  const reason = String(req.body?.reason || '').trim().slice(0, 400);
  if (!reason) return res.status(400).json({ message: 'Provide dispute reason' });
  const now = new Date().toISOString();

  if (!Array.isArray(db.disputes)) db.disputes = [];
  const dispute = {
    id: 'DSP-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    bookingId: b.id,
    inspectionId: b.returnInspection?.id || '',
    raisedByEmail: req.user.email,
    raisedByRole: req.user.role,
    reason,
    evidencePhotos: Array.isArray(req.body?.evidencePhotos) ? req.body.evidencePhotos.slice(0, 4) : [],
    claimedDeduction: Number(b.returnInspection?.recommendedDeduction || 0),
    approvedDeduction: 0,
    status: 'OPEN',
    createdAt: now,
  };
  db.disputes.unshift(dispute);

  b.status = 'DISPUTED';
  b.returnStatus = 'DISPUTED';
  b.disputeId = dispute.id;
  b.updatedAt = now;
  if (!Array.isArray(b.timeline)) b.timeline = [];
  b.timeline.push({
    status: 'DISPUTED',
    at: now,
    by: req.user.name || req.user.email,
    note: `Dispute raised (${dispute.id}): ${reason}`,
  });

  notifyBookingParticipants(b, {
    type: 'DISPUTE_RAISED',
    title: `Dispute Raised: ${b.id}`,
    vendorMsg: `Customer challenged return deduction on ${b.id} (${reason}).`,
    adminMsg: `New dispute ${dispute.id} on booking ${b.id} requires review.`,
  });
  logAudit(req.user, 'DISPUTE_RAISED', b.id, `${dispute.id}: ${reason}`);
  save();
  res.status(201).json({ booking: b, dispute });
});

// Admin Resolve Dispute
r.post('/disputes/:id/resolve', auth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can resolve disputes' });
  }
  const dispute = (db.disputes || []).find((d) => d.id === req.params.id);
  if (!dispute) return res.status(404).json({ message: 'Dispute not found' });

  const approvedDeduction = Math.max(0, Number(req.body?.approvedDeduction ?? 0));
  const resolutionNote = String(req.body?.resolutionNote || 'Resolved by Admin').trim().slice(0, 300);
  const now = new Date().toISOString();

  dispute.approvedDeduction = approvedDeduction;
  dispute.resolutionNote = resolutionNote;
  dispute.resolvedBy = req.user.email;
  dispute.status = 'RESOLVED';
  dispute.updatedAt = now;

  const b = (db.bookings || []).find((x) => x.id === dispute.bookingId);
  if (b) {
    b.status = 'COMPLETED';
    b.returnStatus = 'RESOLVED';
    b.completedAt = now;
    if (b.returnInspection) {
      b.returnInspection.approvedDeduction = approvedDeduction;
      b.returnInspection.status = 'RESOLVED';
    }
    releaseInventoryForBooking(b.id, 'Dispute resolved');
    const dep = Number(b.paymentSummary?.securityDeposit || b.pricing?.securityDeposit || 0);
    const netRefund = Math.max(0, dep - approvedDeduction);
    if (netRefund > 0) {
      if (!Array.isArray(db.refunds)) db.refunds = [];
      db.refunds.unshift({
        id: 'RFD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        bookingId: b.id,
        customerEmail: b.customer?.email || '',
        type: approvedDeduction > 0 ? 'PARTIAL' : 'SECURITY_DEPOSIT',
        gateway: 'ledger',
        requestedAmount: netRefund,
        deductionAmount: approvedDeduction,
        refundedAmount: 0,
        reason: `Dispute ${dispute.id} resolved (${resolutionNote})`,
        status: 'PENDING',
        initiatedBy: req.user.email,
        createdAt: now,
      });
    }
    if (!Array.isArray(b.timeline)) b.timeline = [];
    b.timeline.push({
      status: 'COMPLETED',
      at: now,
      by: req.user.email,
      note: `Dispute ${dispute.id} resolved. Approved deduction: ₹${approvedDeduction}.`,
    });
    notifyBookingParticipants(b, {
      type: 'DISPUTE_RESOLVED',
      title: `Dispute Resolved: ${b.id}`,
      customerMsg: `Dispute ${dispute.id} resolved (${resolutionNote}). Approved deduction: ₹${approvedDeduction}.`,
      vendorMsg: `Dispute ${dispute.id} on ${b.id} resolved by Admin.`,
    });
  }

  logAudit(req.user, 'DISPUTE_RESOLVED', dispute.id, `Approved deduction ₹${approvedDeduction}`);
  save();
  res.json({ dispute, booking: b || null });
});

r.patch('/returns/:id/status', auth, (req, res) => {
  if (!['admin', 'delivery'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  const item = (db.returns || []).find(x => x.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Return request not found' });
  const { status, step, inspection } = req.body || {};
  if (status) item.status = status;
  if (step) item.step = Number(step);
  if (inspection && typeof inspection === 'object') {
    item.inspection = {
      tagIntact: Boolean(inspection.tagIntact),
      noStains: Boolean(inspection.noStains),
      embroideryOk: Boolean(inspection.embroideryOk),
      notes: String(inspection.notes || '').trim().slice(0, 200),
      checkedBy: req.user.email,
      checkedAt: new Date().toISOString(),
    };
  }
  logAudit(req.user, 'RETURN_UPDATED', item.id, `${item.status} (step ${item.step})`);
  save();
  res.json(item);
});

// Partner Listings (List Your Rent)
r.get('/partner-listings', (req, res) => {
  res.json(db.partnerListings || []);
});

r.post('/partner-listings', (req, res) => {
  const { title, category, size, mrp, rentPrice, condition, city, contact, image, notes } = req.body || {};
  if (!title || !rentPrice || !contact) {
    return res.status(400).json({ message: 'Provide outfit title, rent price and contact' });
  }
  const listing = {
    id: 'LST-' + Date.now(),
    title: String(title).trim(),
    category: String(category || 'Lehengas'),
    size: String(size || 'M'),
    mrp: Number(mrp || 0),
    rentPrice: Number(rentPrice),
    condition: String(condition || 'Worn Once'),
    city: String(city || ''),
    contact: String(contact || ''),
    image: String(image || 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900'),
    notes: String(notes || ''),
    status: 'in_review', // in_review, approved, rejected
    createdAt: new Date().toISOString(),
  };
  if (!Array.isArray(db.partnerListings)) db.partnerListings = [];
  db.partnerListings.unshift(listing);
  save();
  res.status(201).json(listing);
});

r.patch('/partner-listings/:id/status', auth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can approve partner listings' });
  }
  const item = (db.partnerListings || []).find(x => x.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Listing not found' });
  const { status, addToCatalog } = req.body || {};
  if (status) item.status = status;

  // If approved and requested, add directly to live products catalog!
  if (status === 'approved' && addToCatalog) {
    const newProd = {
      id: Date.now(),
      name: item.title,
      category: item.category,
      price: item.rentPrice,
      mrp: item.mrp || item.rentPrice * 3,
      days: '3 days',
      sizes: [item.size],
      image: item.image,
      tag: 'Partner Wardrobe',
      stock: 1,
      desc: `${item.condition} designer outfit from partner in ${item.city}.`,
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(db.products)) db.products = [];
    db.products.unshift(newProd);
  }

  save();
  res.json(item);
});

// Date + Size + Quantity Availability Checker
r.get('/check-availability', (req, res) => {
  const { productId, productName = '', size = '', startDate, endDate = '', days = 3, qty = 1 } = req.query;
  if (!productId || !startDate) {
    return res.status(400).json({ message: 'Provide productId and startDate' });
  }
  const sDate = String(startDate).slice(0, 10);
  const eDate = endDate ? String(endDate).slice(0, 10) : computeEndDate(sDate, `${days} days`);
  const result = getAvailabilityForRange({
    productId,
    productName,
    size,
    startDate: sDate,
    endDate: eDate,
    qty: Number(qty || 1),
  });
  res.json({
    ...result,
    productId,
    conflictDates: !result.available,
  });
});

// Multi-day Availability Calendar for Product Detail Page
r.get('/availability-calendar', (req, res) => {
  const { productId, size = '', fromDate = '', days = 30 } = req.query;
  if (!productId) {
    return res.status(400).json({ message: 'Provide productId' });
  }
  const calendar = getAvailabilityCalendar({ productId, size, fromDate, days: Number(days || 30) });
  res.json({ productId, size, calendar });
});

// Adjust damaged / maintenance inventory units (Vendor / Admin)
r.patch('/products/:id/condition', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Only vendor or admin can update inventory condition' });
  }
  const prod = findCatalogProduct(req.params.id);
  if (!prod) return res.status(404).json({ message: 'Product not found' });
  if (req.user.role === 'vendor' && !isVendorProduct(prod, req.user.email)) {
    return res.status(403).json({ message: 'Not authorized for this product' });
  }
  const { damagedDelta = 0, maintenanceDelta = 0, reason = '' } = req.body || {};
  const updated = adjustProductConditionStock(prod.id, {
    damagedDelta,
    maintenanceDelta,
    user: req.user,
    reason,
  });
  res.json(updated);
});

// --- Production Admin Operations Endpoints ---
const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Admin access required' });
  }
  next();
};

// Public storefront config (banners, coupons, settings)
r.get('/storefront-config', (req, res) => {
  res.json({
    banners: (db.banners || []).filter((b) => b.active),
    coupons: (db.coupons || []).filter((c) => c.active),
    categories: (db.categories || []).filter((c) => c.active !== false),
    settings: db.settings || {},
  });
});

// Categories CRUD (Admin & Vendor can create/update; Admin can delete)
const requireAdminOrVendor = (req, res, next) => {
  if (!['admin', 'vendor'].includes(req.user?.role)) {
    return res.status(403).json({ message: 'Admin or Vendor access required' });
  }
  next();
};

r.post('/categories', auth, requireAdmin, (req, res) => {
  const { name, desc = '', image = '', featured = false, badge = '', subcategories = [], gender = 'Unisex', ageGroup = 'All Ages' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ message: 'Category name is required' });
  const item = {
    id: 'c-' + Date.now(),
    name: name.trim(),
    slug: name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    gender: String(gender),
    ageGroup: String(ageGroup),
    count: 0,
    active: true,
    desc: String(desc).trim(),
    image: String(image || '').trim(),
    featured: Boolean(featured),
    badge: String(badge || '').trim(),
    subcategories: Array.isArray(subcategories) ? subcategories : [],
  };
  db.categories.unshift(item);
  logAudit(req.user, 'CATEGORY_CREATED', item.name);
  save();
  res.status(201).json(item);
});

r.patch('/categories/:id', auth, requireAdmin, (req, res) => {
  const item = (db.categories || []).find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Category not found' });
  const { name, desc, active, image, featured, badge, subcategories } = req.body || {};
  if (name !== undefined) item.name = String(name).trim();
  if (desc !== undefined) item.desc = String(desc).trim();
  if (active !== undefined) item.active = Boolean(active);
  if (image !== undefined) item.image = String(image).trim();
  if (featured !== undefined) item.featured = Boolean(featured);
  if (badge !== undefined) item.badge = String(badge).trim();
  if (Array.isArray(subcategories)) item.subcategories = subcategories;
  logAudit(req.user, 'CATEGORY_UPDATED', item.name, `active=${item.active}`);
  save();
  res.json(item);
});

r.delete('/categories/:id', auth, requireAdmin, (req, res) => {
  const idx = (db.categories || []).findIndex((c) => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Category not found' });
  const [removed] = db.categories.splice(idx, 1);
  logAudit(req.user, 'CATEGORY_DELETED', removed.name);
  save();
  res.json({ id: removed.id });
});

// Vendor Category Approval Request (cannot publish directly)
r.post('/categories/request', auth, requireAdminOrVendor, (req, res) => {
  const { name, parentCategory = '', productTypes = [], reason = '' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ message: 'Requested category/subcategory name is required' });
  if (!Array.isArray(db.categoryRequests)) db.categoryRequests = [];
  const reqItem = {
    id: 'CREQ-' + Date.now(),
    name: String(name).trim(),
    parentCategory: String(parentCategory).trim(),
    productTypes: Array.isArray(productTypes) ? productTypes : String(productTypes || '').split(',').map((s) => s.trim()).filter(Boolean),
    reason: String(reason || '').trim(),
    requestedBy: req.user.email,
    status: 'Pending Approval',
    createdAt: new Date().toISOString(),
  };
  db.categoryRequests.unshift(reqItem);
  logAudit(req.user, 'CATEGORY_REQUESTED', reqItem.name, reqItem.parentCategory || 'New Master Category');
  save();
  res.status(201).json(reqItem);
});

r.patch('/categories/request/:id', auth, requireAdmin, (req, res) => {
  const reqItem = (db.categoryRequests || []).find((r) => r.id === req.params.id);
  if (!reqItem) return res.status(404).json({ message: 'Category request not found' });
  const decision = String(req.body?.status || 'Approved');
  reqItem.status = decision;
  reqItem.reviewedBy = req.user.email;
  reqItem.reviewedAt = new Date().toISOString();
  if (decision === 'Approved') {
    if (reqItem.parentCategory) {
      const parent = (db.categories || []).find((c) => c.name.toLowerCase() === reqItem.parentCategory.toLowerCase());
      if (parent) {
        if (!Array.isArray(parent.subcategories)) parent.subcategories = [];
        parent.subcategories.push({ name: reqItem.name, productTypes: reqItem.productTypes || [] });
      }
    } else {
      db.categories.push({
        id: 'c-' + Date.now(),
        name: reqItem.name,
        slug: reqItem.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        active: true,
        subcategories: reqItem.productTypes?.length ? [{ name: 'General', productTypes: reqItem.productTypes }] : [],
      });
    }
  }
  logAudit(req.user, 'CATEGORY_REQUEST_REVIEWED', reqItem.name, decision);
  save();
  res.json(reqItem);
});

// Vendors CRUD
r.post('/vendors', auth, requireAdmin, (req, res) => {
  const { name, city = 'New Delhi' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ message: 'Vendor name is required' });
  const item = {
    id: 'VND-' + Math.floor(100 + Math.random() * 900),
    name: name.trim(),
    city: String(city).trim(),
    outfits: 0,
    rating: 4.8,
    status: 'Approved',
  };
  db.vendors.unshift(item);
  logAudit(req.user, 'VENDOR_ADDED', item.name, item.city);
  save();
  res.status(201).json(item);
});

r.patch('/vendors/:id', auth, requireAdmin, (req, res) => {
  const item = (db.vendors || []).find((v) => v.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Vendor not found' });
  const { name, city, status, rating, outfits } = req.body || {};
  if (name !== undefined && String(name).trim()) item.name = String(name).trim();
  if (city !== undefined && String(city).trim()) item.city = String(city).trim();
  if (status !== undefined) item.status = String(status);
  if (rating !== undefined && Number.isFinite(Number(rating))) item.rating = Number(rating);
  if (outfits !== undefined && Number.isFinite(Number(outfits))) item.outfits = Number(outfits);
  logAudit(req.user, 'VENDOR_UPDATED', item.name, `${item.city} · ${item.status}`);
  save();
  res.json(item);
});

r.delete('/vendors/:id', auth, requireAdmin, (req, res) => {
  const idx = (db.vendors || []).findIndex((v) => v.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Vendor not found' });
  const [removed] = db.vendors.splice(idx, 1);
  logAudit(req.user, 'VENDOR_DELETED', removed.name);
  save();
  res.json({ id: removed.id });
});

// Coupons CRUD (Admin & Vendor)
r.post('/coupons', auth, requireAdminOrVendor, (req, res) => {
  const { code, discount = '15% OFF', minOrder = 1000 } = req.body || {};
  if (!code?.trim()) return res.status(400).json({ message: 'Coupon code is required' });
  const item = {
    id: 'cp-' + Date.now(),
    code: code.trim().toUpperCase(),
    discount: String(discount).trim(),
    minOrder: Number(minOrder) || 0,
    uses: 0,
    active: true,
    vendorEmail: req.user.role === 'vendor' ? req.user.email : '',
  };
  db.coupons.unshift(item);
  logAudit(req.user, 'COUPON_CREATED', item.code, item.discount);
  save();
  res.status(201).json(item);
});

r.patch('/coupons/:id', auth, requireAdminOrVendor, (req, res) => {
  const item = (db.coupons || []).find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Coupon not found' });
  if (req.user.role === 'vendor' && item.vendorEmail && item.vendorEmail !== req.user.email) {
    return res.status(403).json({ message: 'You can only update your own coupons' });
  }
  if (req.body?.active !== undefined) item.active = Boolean(req.body.active);
  logAudit(req.user, 'COUPON_TOGGLED', item.code, item.active ? 'Active' : 'Paused');
  save();
  res.json(item);
});

r.delete('/coupons/:id', auth, requireAdminOrVendor, (req, res) => {
  const idx = (db.coupons || []).findIndex((c) => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Coupon not found' });
  const target = db.coupons[idx];
  if (req.user.role === 'vendor' && target.vendorEmail && target.vendorEmail !== req.user.email) {
    return res.status(403).json({ message: 'You can only delete your own coupons' });
  }
  const [removed] = db.coupons.splice(idx, 1);
  logAudit(req.user, 'COUPON_DELETED', removed.code);
  save();
  res.json({ id: removed.id });
});

// Banners CRUD
r.post('/banners', auth, requireAdmin, (req, res) => {
  const { title, slot = 'Home Hero', cta = 'Explore Looks' } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ message: 'Banner title is required' });
  const item = {
    id: 'bn-' + Date.now(),
    title: title.trim(),
    slot: String(slot).trim(),
    cta: String(cta).trim(),
    active: true,
  };
  db.banners.unshift(item);
  logAudit(req.user, 'BANNER_CREATED', item.title, item.slot);
  save();
  res.status(201).json(item);
});

r.patch('/banners/:id', auth, requireAdmin, (req, res) => {
  const item = (db.banners || []).find((b) => b.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Banner not found' });
  if (req.body?.active !== undefined) item.active = Boolean(req.body.active);
  logAudit(req.user, 'BANNER_TOGGLED', item.title, item.active ? 'Live' : 'Hidden');
  save();
  res.json(item);
});

r.delete('/banners/:id', auth, requireAdmin, (req, res) => {
  const idx = (db.banners || []).findIndex((b) => b.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Banner not found' });
  const [removed] = db.banners.splice(idx, 1);
  logAudit(req.user, 'BANNER_DELETED', removed.title);
  save();
  res.json({ id: removed.id });
});

// Damage Reports
r.post('/damage-reports', auth, (req, res) => {
  if (!['admin', 'vendor', 'delivery'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  const { bookingId = 'SZ-MANUAL', outfit, customer = 'Customer', issue, fee = 0, severity = 'Minor', photo = '' } = req.body || {};
  if (!outfit?.trim() || !issue?.trim()) {
    return res.status(400).json({ message: 'Outfit and issue are required' });
  }
  const item = {
    id: 'DMG-' + Math.floor(200 + Math.random() * 799),
    bookingId: String(bookingId).trim(),
    outfit: outfit.trim(),
    customer: String(customer).trim(),
    issue: issue.trim(),
    fee: Number(fee) || 0,
    severity: ['Minor', 'Moderate', 'Severe'].includes(severity) ? severity : 'Minor',
    photo: String(photo || ''),
    reportedBy: req.user.email,
    status: 'Open',
    createdAt: new Date().toISOString(),
  };
  db.damageReports.unshift(item);
  logAudit(req.user, 'DAMAGE_REPORTED', item.id, `${item.outfit} (${item.severity} · ₹${item.fee})`);
  save();
  res.status(201).json(item);
});

r.patch('/damage-reports/:id', auth, requireAdminOrVendor, (req, res) => {
  const item = (db.damageReports || []).find((d) => d.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Report not found' });
  if (req.body?.status) item.status = String(req.body.status);
  if (req.body?.severity) item.severity = String(req.body.severity);
  logAudit(req.user, 'DAMAGE_STATUS', item.id, item.status);
  save();
  res.json(item);
});

r.delete('/damage-reports/:id', auth, requireAdmin, (req, res) => {
  const idx = (db.damageReports || []).findIndex((d) => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Report not found' });
  const [removed] = db.damageReports.splice(idx, 1);
  logAudit(req.user, 'DAMAGE_DELETED', removed.id);
  save();
  res.json({ id: removed.id });
});

function computeVendorEarnings(bookingsList, vendorEmail = '') {
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const eligibleStatuses = new Set(['COMPLETED', 'Completed', 'DELIVERED', 'delivered']);
  const eligible = bookingsList.filter((b) => eligibleStatuses.has(b.status) && b.returnStatus !== 'DISPUTED');
  const grossRental = eligible.reduce((s, b) => s + Number(b.total || 0), 0);
  const platformCommission = Math.round(grossRental * rate);
  const refundAdjustments = eligible.reduce((s, b) => s + Number(b.paymentSummary?.refundAmount || 0), 0);
  const netEarned = Math.max(0, grossRental - platformCommission - refundAdjustments);
  const alreadyClaimed = (db.settlements || [])
    .filter((st) => (!vendorEmail || st.vendorEmail === vendorEmail) && st.status !== 'Rejected')
    .reduce((s, st) => s + Number(st.net || 0), 0);
  const availablePayout = Math.max(0, netEarned - alreadyClaimed);
  return {
    eligibleCount: eligible.length,
    grossRental,
    platformCommission,
    refundAdjustments,
    netEarned,
    alreadyClaimed,
    availablePayout,
  };
}

// Vendor Earnings Summary
r.get('/vendor/earnings', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Vendor or Admin access required' });
  }
  const rows = req.user.role === 'vendor' ? visible(req.user) : db.bookings || [];
  const summary = computeVendorEarnings(rows, req.user.role === 'vendor' ? req.user.email : '');
  res.json(summary);
});

// Settlements (linked to eligible completed rentals)
r.post('/settlements/request', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Vendor or Admin access required' });
  }
  const rows = req.user.role === 'vendor' ? visible(req.user) : db.bookings || [];
  const summary = computeVendorEarnings(rows, req.user.role === 'vendor' ? req.user.email : '');
  const gross = Number(req.body?.gross || summary.availablePayout || 0);
  if (summary.availablePayout <= 0 || gross <= 0) {
    return res.status(400).json({ message: 'No eligible completed rental balance available for payout' });
  }
  const net = Math.min(summary.availablePayout, Math.max(1, Number(req.body?.net || summary.availablePayout)));
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const commission = Math.round(net * rate);
  const prof = db.profiles?.[req.user.email] || {};
  const item = {
    id: 'STL-' + Math.floor(100 + Math.random() * 899),
    vendor: req.user.name || req.user.email,
    vendorEmail: req.user.email,
    payoutMethod: prof.upiId || prof.bankAccount || 'Default Bank/UPI',
    gross: Math.round(net / Math.max(0.1, 1 - rate)),
    commission,
    net,
    status: 'Pending',
    requestedAt: new Date().toISOString(),
  };
  if (!Array.isArray(db.settlements)) db.settlements = [];
  db.settlements.unshift(item);
  logAudit(req.user, 'PAYOUT_REQUESTED', item.id, `${item.vendor} · ₹${net}`);
  save();
  res.status(201).json(item);
});

r.post('/settlements/settle-all', auth, requireAdmin, (req, res) => {
  let count = 0;
  (db.settlements || []).forEach((s) => {
    if (s.status !== 'Settled') {
      s.status = 'Settled';
      count += 1;
    }
  });
  logAudit(req.user, 'SETTLEMENTS_BULK', `${count} payouts`, 'All pending settled');
  save();
  res.json({ settled: count, settlements: db.settlements || [] });
});

r.patch('/settlements/:id', auth, requireAdmin, (req, res) => {
  const item = (db.settlements || []).find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Settlement not found' });
  item.status = String(req.body?.status || 'Settled');
  logAudit(req.user, 'SETTLEMENT_UPDATED', item.id, `${item.vendor} -> ${item.status}`);
  save();
  res.json(item);
});

// Public Contact Us -> Support Ticket (visible in Admin / Portal Support Tickets)
r.post('/contact', (req, res) => {
  const {
    name = '',
    email = '',
    phone = '',
    topic = 'Booking & Delivery Support',
    bookingId = '',
    message = '',
  } = req.body || {};
  if (!String(name).trim() || !String(email).trim() || !String(message).trim()) {
    return res.status(400).json({ message: 'Name, email, and message are required' });
  }
  const cleanTopic = String(topic || 'Support').trim();
  const refPart = bookingId ? ` [${String(bookingId).trim()}]` : '';
  const item = {
    id: 'SZ-SUP-' + Math.floor(1000 + Math.random() * 9000),
    customer: `${String(name).trim()} (${String(email).trim()})`,
    customerName: String(name).trim(),
    email: String(email).trim(),
    phone: String(phone || '').trim(),
    topic: cleanTopic,
    bookingId: String(bookingId || '').trim(),
    subject: `${cleanTopic}${refPart}: ${String(message).trim().slice(0, 120)}`,
    message: String(message).trim(),
    priority: /damage|refund|urgent|payment/i.test(`${cleanTopic} ${message}`) ? 'High' : 'Medium',
    status: 'Open',
    source: 'Contact Form',
    createdAt: new Date().toISOString(),
  };
  if (!Array.isArray(db.tickets)) db.tickets = [];
  db.tickets.unshift(item);
  logAudit({ email: String(email).trim(), role: 'customer' }, 'CONTACT_SUBMITTED', item.id, item.subject);
  save();
  res.status(201).json(item);
});

// Support Tickets
r.post('/tickets', auth, (req, res) => {
  const { customer = 'Customer', subject, priority = 'Medium' } = req.body || {};
  if (!subject?.trim()) return res.status(400).json({ message: 'Ticket subject is required' });
  const item = {
    id: 'TKT-' + Math.floor(900 + Math.random() * 99),
    customer: String(customer).trim(),
    subject: subject.trim(),
    priority: String(priority),
    status: 'Open',
  };
  db.tickets.unshift(item);
  logAudit(req.user, 'TICKET_CREATED', item.id, item.subject);
  save();
  res.status(201).json(item);
});

r.patch('/tickets/:id', auth, (req, res) => {
  const item = (db.tickets || []).find((t) => t.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Ticket not found' });
  if (req.body?.status) item.status = String(req.body.status);
  if (req.body?.lastReply) item.lastReply = String(req.body.lastReply);
  logAudit(req.user, 'TICKET_UPDATED', item.id, item.status);
  save();
  res.json(item);
});

r.delete('/tickets/:id', auth, requireAdmin, (req, res) => {
  const idx = (db.tickets || []).findIndex((t) => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Ticket not found' });
  const [removed] = db.tickets.splice(idx, 1);
  logAudit(req.user, 'TICKET_DELETED', removed.id);
  save();
  res.json({ id: removed.id });
});

// Unified Bulk Delete across Admin, Vendor & Partner panels
r.post('/bulk-delete', auth, (req, res) => {
  const { resource, ids } = req.body || {};
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!resource || cleanIds.length === 0) {
    return res.status(400).json({ message: 'Resource and at least one ID are required' });
  }
  const role = req.user?.role;
  const userEmail = String(req.user?.email || '').toLowerCase();
  const idSet = new Set(cleanIds);

  const adminOnlyMap = {
    bookings: 'bookings',
    categories: 'categories',
    vendors: 'vendors',
    banners: 'banners',
    damageReports: 'damageReports',
    tickets: 'tickets',
    returns: 'returns',
    reviews: 'reviews',
  };

  if (resource === 'products') {
    if (!['admin', 'vendor'].includes(role)) {
      return res.status(403).json({ message: 'Not authorized to bulk delete products' });
    }
    const list = db.products || [];
    const removedIds = [];
    db.products = list.filter((p) => {
      if (!idSet.has(String(p.id))) return true;
      if (role === 'vendor') {
        const owner = String(p.vendorEmail || '').toLowerCase();
        if (owner && owner !== userEmail) return true;
      }
      removedIds.push(p.id);
      return false;
    });
    if (removedIds.length) {
      logAudit(req.user, 'BULK_DELETE_PRODUCTS', `${removedIds.length} products`, removedIds.join(', '));
      save();
    }
    return res.json({ ok: true, resource, deletedCount: removedIds.length, deletedIds: removedIds });
  }

  if (resource === 'coupons') {
    if (!['admin', 'vendor'].includes(role)) {
      return res.status(403).json({ message: 'Not authorized to bulk delete coupons' });
    }
    const list = db.coupons || [];
    const removedIds = [];
    db.coupons = list.filter((c) => {
      if (!idSet.has(String(c.id))) return true;
      if (role === 'vendor' && String(c.ownerEmail || '').toLowerCase() !== userEmail) return true;
      removedIds.push(c.id);
      return false;
    });
    if (removedIds.length) {
      logAudit(req.user, 'BULK_DELETE_COUPONS', `${removedIds.length} coupons`, removedIds.join(', '));
      save();
    }
    return res.json({ ok: true, resource, deletedCount: removedIds.length, deletedIds: removedIds });
  }

  const key = adminOnlyMap[resource];
  if (!key) {
    return res.status(400).json({ message: `Unsupported bulk-delete resource: ${resource}` });
  }
  if (role !== 'admin') {
    return res.status(403).json({ message: `Only admin can bulk delete ${resource}` });
  }
  const list = db[key] || [];
  const removedIds = [];
  db[key] = list.filter((item) => {
    if (idSet.has(String(item.id))) {
      removedIds.push(item.id);
      return false;
    }
    return true;
  });
  if (removedIds.length) {
    logAudit(req.user, `BULK_DELETE_${resource.toUpperCase()}`, `${removedIds.length} ${resource}`, removedIds.join(', '));
    save();
  }
  return res.json({ ok: true, resource, deletedCount: removedIds.length, deletedIds: removedIds });
});

// Settings & Permissions
r.put('/settings', auth, requireAdmin, (req, res) => {
  db.settings = { ...(db.settings || {}), ...(req.body || {}) };
  logAudit(req.user, 'SETTINGS_SAVED', 'Platform Settings');
  save();
  res.json(db.settings);
});

r.put('/rental-policy', auth, requireAdmin, (req, res) => {
  db.rentalPolicy = { ...(db.rentalPolicy || {}), ...(req.body || {}) };
  logAudit(req.user, 'RENTAL_POLICY_UPDATED', 'Rental Policy', JSON.stringify(req.body || {}));
  save();
  res.json(db.rentalPolicy);
});

// Admin 13-KPI Overview
r.get('/admin/overview', auth, requireAdmin, (req, res) => {
  evaluateRentalLifecycle();
  const all = db.bookings || [];
  const today = new Date().toISOString().slice(0, 10);
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const nonCancelled = all.filter((b) => !['Cancelled', 'cancelled', 'CANCELLED', 'REJECTED', 'Refunded'].includes(b.status));
  const totalRentalRevenue = nonCancelled.reduce((s, b) => s + Number(b.total || 0), 0);
  const platformCommission = Math.round(totalRentalRevenue * rate);
  const vendorEarnings = Math.max(0, totalRentalRevenue - platformCommission);

  res.json({
    totalBookings: all.length,
    todayBookings: all.filter((b) => String(b.createdAt || '').slice(0, 10) === today).length,
    upcomingRentals: all.filter((b) => ['Booking Confirmed', 'CONFIRMED', 'VENDOR_ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'Ready for Pickup'].includes(b.status)).length,
    activeRentals: all.filter((b) => ['Delivered', 'DELIVERED', 'delivered', 'Rental Active', 'RENTAL_ACTIVE'].includes(b.status)).length,
    completedRentals: all.filter((b) => ['Completed', 'COMPLETED'].includes(b.status)).length,
    pendingReturns: all.filter((b) => ['Return Requested', 'RETURN_REQUESTED', 'RETURN_PICKUP_SCHEDULED', 'RETURN_PICKED_UP', 'INSPECTION_PENDING'].includes(b.status)).length,
    overdueReturns: (db.rentals || []).filter((rn) => rn.status === 'OVERDUE').length,
    cancelledBookings: all.filter((b) => ['Cancelled', 'cancelled', 'CANCELLED', 'REJECTED'].includes(b.status)).length,
    refundPending: (db.refunds || []).filter((rf) => rf.status === 'PENDING').length + all.filter((b) => b.status === 'Refund Pending').length,
    disputedReturns: (db.disputes || []).filter((dp) => dp.status === 'OPEN').length,
    totalRentalRevenue,
    vendorEarnings,
    platformCommission,
  });
});

r.put('/permissions', auth, requireAdmin, (req, res) => {
  db.permissions = { ...(db.permissions || {}), ...(req.body || {}) };
  logAudit(req.user, 'PERMISSIONS_SAVED', 'Role Access Matrix');
  save();
  res.json(db.permissions);
});

// Transactions Status Update (Mark Paid / Refund / COD Collected)
r.patch('/transactions/:id/status', auth, (req, res) => {
  if (!['admin', 'vendor', 'delivery'].includes(req.user?.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  const item = (db.transactions || []).find((tx) => tx.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Transaction not found' });
  const nextStatus = String(req.body?.status || '').trim();
  if (!['Paid', 'COD Pending', 'Refunded'].includes(nextStatus)) {
    return res.status(400).json({ message: 'Invalid transaction status' });
  }
  const prev = item.status;
  item.status = nextStatus;
  item.updatedAt = new Date().toISOString();
  logAudit(req.user, 'TXN_STATUS', item.id, `${prev} -> ${nextStatus}`);
  save();
  res.json(item);
});

// Reviews & Ratings
r.get('/reviews', (req, res) => {
  const pid = req.query.productId ? Number(req.query.productId) : null;
  const list = (db.reviews || []).filter((rv) => !pid || Number(rv.productId) === pid);
  res.json(list);
});

r.post('/reviews', (req, res) => {
  const {
    productId,
    productName = 'Designer Look',
    productImage = '',
    customer = 'Customer',
    customerEmail = '',
    city = '',
    occasion = 'Wedding',
    rating = 5,
    comment = '',
  } = req.body || {};
  if (!comment?.trim()) return res.status(400).json({ message: 'Review comment is required' });
  const prod = (db.products || products).find((p) => Number(p.id) === Number(productId));
  const item = {
    id: 'REV-' + Math.floor(100 + Math.random() * 899),
    productId: Number(productId || 0),
    productName: String(productName || prod?.name || 'Designer Look').trim(),
    productImage: String(productImage || prod?.image || ''),
    customer: String(customer).trim(),
    customerEmail: String(customerEmail || '').trim(),
    city: String(city || '').trim(),
    occasion: String(occasion || 'Wedding').trim(),
    rating: Math.min(5, Math.max(1, Number(rating) || 5)),
    comment: String(comment).trim(),
    reply: '',
    createdAt: new Date().toISOString(),
  };
  if (!Array.isArray(db.reviews)) db.reviews = [];
  db.reviews.unshift(item);
  save();
  res.status(201).json(item);
});

r.patch('/reviews/:id/reply', auth, requireAdminOrVendor, (req, res) => {
  const item = (db.reviews || []).find((rv) => rv.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Review not found' });
  item.reply = String(req.body?.reply || '').trim();
  item.repliedBy = req.user.name || req.user.email;
  item.repliedAt = new Date().toISOString();
  logAudit(req.user, 'REVIEW_REPLIED', item.id, item.productName);
  save();
  res.json(item);
});

r.get('/audit-logs', auth, requireAdmin, (req, res) => {
  res.json(db.auditLogs || []);
});

export default r;
