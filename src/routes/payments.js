import { Router } from 'express';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { db, save, logAudit, products } from '../data/store.js';
import { auth } from '../middleware/auth.js';
import { sendEmail } from '../services/email.js';
import { SECRET } from '../config/secret.js';
import { confirmInventoryReservation } from '../services/inventory.js';
import { notifyBookingParticipants } from '../services/notifications.js';
import { quoteRentalExtension } from '../services/rentals.js';

const r = Router();

const hasRazorpay = () =>
  Boolean((process.env.RAZORPAY_KEY_ID || '').trim() && (process.env.RAZORPAY_KEY_SECRET || '').trim());

const signOrderIntent = (orderId, bookingId, stage, amount) =>
  crypto
    .createHmac('sha256', SECRET)
    .update(`${orderId}|${bookingId}|${stage}|${amount}`)
    .digest('hex');

export const computeBookingPricing = (items = [], promoCode = '') => {
  const catalog = db.products || products;
  let rentalSubtotal = 0;
  let securityDeposit = 0;

  for (const item of items) {
    const prod =
      catalog.find((p) => String(p.id) === String(item.id)) ||
      catalog.find((p) => item.name && String(p.name || '').toLowerCase() === String(item.name).trim().toLowerCase()) ||
      item;
    const price = Number(prod.price || item.price || 0);
    const qty = Math.max(1, Number(item.qty || 1));
    const dep = Math.round(price * 0.2);
    rentalSubtotal += price * qty;
    securityDeposit += dep * qty;
  }

  let discountAmount = 0;
  const code = String(promoCode || '').trim().toUpperCase();
  if (code) {
    const coupon = (db.coupons || []).find((c) => String(c.code || '').toUpperCase() === code && c.active !== false);
    if (coupon && (!coupon.minOrder || rentalSubtotal >= Number(coupon.minOrder))) {
      const discStr = String(coupon.discount || '20% OFF');
      const pctMatch = discStr.match(/(\d+)\s*%/);
      if (pctMatch) {
        discountAmount = Math.round(rentalSubtotal * (Number(pctMatch[1]) / 100));
      } else if (stage === 'extension') {
    const newEnd = orderRec.newEndDate;
    (booking.items || []).forEach((it) => {
      if (newEnd) it.endDate = newEnd;
    });
    booking.total = Number(booking.total || 0) + Number(orderRec.amount || 0);
    booking.updatedAt = new Date().toISOString();
    if (!Array.isArray(booking.timeline)) booking.timeline = [];
    booking.timeline.push({
      status: booking.status,
      at: new Date().toISOString(),
      by: booking.customer?.name || 'Customer',
      note: `Rental extended to ${newEnd} (+${orderRec.extraDays || 1} day(s), paid ₹${orderRec.amount}).`,
    });
    (db.inventoryReservations || []).forEach((r) => {
      if (r.bookingId === booking.id && r.status === 'RESERVED' && newEnd) r.endDate = newEnd;
    });
    const rentalRec = (db.rentals || []).find((rn) => rn.bookingId === booking.id);
    if (rentalRec && newEnd) {
      rentalRec.endDate = newEnd;
      rentalRec.extensionCount = Number(rentalRec.extensionCount || 0) + 1;
      if (rentalRec.status === 'OVERDUE' || rentalRec.status === 'DUE_TODAY') rentalRec.status = 'ACTIVE';
    }
    notifyBookingParticipants(booking, {
      type: 'RENTAL_EXTENDED',
      title: `Rental Extended: ${booking.id}`,
      customerMsg: `Your rental ${booking.id} is extended until ${newEnd}.`,
      vendorMsg: `Customer extended rental ${booking.id} until ${newEnd} (₹${orderRec.amount} paid).`,
    });
    logAudit({ email: booking.customer?.email || 'customer', role: 'customer' }, 'RENTAL_EXTENDED', booking.id, `-> ${newEnd} (₹${orderRec.amount})`);
  } else {
        const flatMatch = discStr.match(/(\d+)/);
        discountAmount = flatMatch ? Math.min(rentalSubtotal, Number(flatMatch[1])) : 0;
      }
    }
  }

  const discountedRental = Math.max(0, rentalSubtotal - discountAmount);
  const deliveryFee = Math.max(0, Number(db.settings?.expressFee ?? db.rentalPolicy?.deliveryFee ?? 0));
  const taxRate = Math.max(0, Number(db.rentalPolicy?.taxRatePercent || 0));
  const taxAmount = Math.round(discountedRental * (taxRate / 100));
  const totalPayable = discountedRental + deliveryFee + taxAmount;

  const advanceAmount = Math.round(totalPayable * 0.2);
  const remainingAmount = Math.max(0, totalPayable - advanceAmount);
  return {
    rentalSubtotal,
    discountAmount,
    promoCode: discountAmount > 0 ? code : '',
    deliveryFee,
    taxAmount,
    totalPayable,
    advanceAmount,
    remainingAmount,
    securityDeposit,
    grandTotal: totalPayable + securityDeposit,
  };
};

// Create Payment Order (20% Advance OR Remaining 80% + Security Deposit)
r.post('/create-order', async (req, res) => {
  try {
    const { bookingId, stage = 'advance', newEndDate = '' } = req.body || {};
    if (!bookingId || !['advance', 'full', 'final', 'extension'].includes(stage)) {
      return res.status(400).json({ message: 'Provide valid bookingId and stage (advance | full | final | extension)' });
    }

    const booking = (db.bookings || []).find((b) => b.id === bookingId);
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }

    const pricing = booking.pricing || computeBookingPricing(booking.items);
    booking.pricing = pricing;
    if (!booking.paymentSummary) {
      booking.paymentSummary = {
        advanceStatus: 'Pending',
        finalStatus: 'Pending',
        depositStatus: pricing.securityDeposit > 0 ? 'Pending' : 'Not Required',
        refundStatus: 'None',
      };
    }

    if (stage === 'advance' && booking.paymentSummary.advanceStatus === 'Paid') {
      return res.status(409).json({ message: '20% advance payment is already completed for this booking' });
    }
    if (stage === 'full' && booking.paymentSummary.advanceStatus === 'Paid' && booking.paymentSummary.remainingStatus === 'Paid') {
      return res.status(409).json({ message: 'Full payment is already completed for this booking' });
    }
    if (stage === 'final' && booking.paymentSummary.finalStatus === 'Paid') {
      return res.status(409).json({ message: 'Remaining rental and security deposit are already paid' });
    }

    let extQuote = null;
    if (stage === 'extension') {
      try {
        extQuote = quoteRentalExtension(booking, newEndDate);
      } catch (qErr) {
        return res.status(qErr.status || 400).json({ message: qErr.message });
      }
    }

    const siblings =
      stage === 'advance' && booking.orderGroupId
        ? (db.bookings || []).filter((x) => x.orderGroupId === booking.orderGroupId)
        : [booking];

    const groupPricing = siblings.reduce(
      (acc, sib) => {
        const sp = sib.pricing || computeBookingPricing(sib.items);
        sib.pricing = sp;
        return {
          rentalSubtotal: acc.rentalSubtotal + Number(sp.rentalSubtotal || 0),
          advanceAmount: acc.advanceAmount + Number(sp.advanceAmount || 0),
          remainingAmount: acc.remainingAmount + Number(sp.remainingAmount || 0),
          securityDeposit: acc.securityDeposit + Number(sp.securityDeposit || 0),
          grandTotal: acc.grandTotal + Number(sp.grandTotal || 0),
        };
      },
      { rentalSubtotal: 0, advanceAmount: 0, remainingAmount: 0, securityDeposit: 0, grandTotal: 0 }
    );

    const rawMethod = String(req.body?.paymentMethod || 'upi_qr').toLowerCase();
    const isCodAdvance = rawMethod === 'cod' || rawMethod.includes('cash');
    const effectiveStage = isCodAdvance ? 'advance' : stage;

    const amountInRupees =
      effectiveStage === 'advance'
        ? groupPricing.advanceAmount
        : effectiveStage === 'full'
        ? groupPricing.grandTotal
        : effectiveStage === 'extension'
        ? extQuote.extensionAmount
        : pricing.remainingAmount + pricing.securityDeposit;

    if (amountInRupees <= 0) {
      return res.status(400).json({ message: 'Payable amount must be greater than ₹0' });
    }

    let orderId = 'ORD-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    let gateway = 'upi_qr_intent';
    let razorpayKeyId = null;
    let qrId = '';
    let qrImageUrl = '';
    let qrLimitation = '';
    const merchantUpi = String(process.env.STYLEZORA_UPI_ID || 'rajyadav3669@nyes').trim();

    const expectedPaise = Math.round(amountInRupees * 100);
    const expiresAtIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const closeByUnix = Math.floor(Date.now() / 1000) + 15 * 60;

    if (rawMethod === 'upi_qr' || isCodAdvance) {
      if (hasRazorpay()) {
        try {
          const keyId = process.env.RAZORPAY_KEY_ID.trim();
          const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
          const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
          const qrRes = await fetch('https://api.razorpay.com/v1/payments/qr_codes', {
            method: 'POST',
            headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'upi_qr',
              name: `STYLEZORA ${booking.id}`,
              usage: 'single_use',
              fixed_amount: true,
              payment_amount: expectedPaise,
              description: `STYLEZORA ${booking.id} (${stage})`,
              close_by: closeByUnix,
              notes: { bookingId: booking.id, stage },
            }),
          });
          const qrData = await qrRes.json();
          if (qrRes.ok && qrData?.id && qrData?.image_url) {
            qrId = qrData.id;
            orderId = qrData.id;
            qrImageUrl = qrData.image_url;
            gateway = 'razorpay_qr';
            razorpayKeyId = keyId;
          } else {
            qrLimitation = qrData?.error?.description || 'Razorpay QR Codes API is not enabled on this merchant account; generated fixed-amount UPI QR.';
          }
        } catch (qErr) {
          qrLimitation = qErr?.message || 'Razorpay QR API unavailable; generated fixed-amount UPI QR.';
        }
      } else {
        qrLimitation = 'Razorpay API keys not configured in backend/.env; generated fixed-amount UPI QR (requires verified confirmation before booking confirms).';
      }

      if (!qrImageUrl) {
        const upiUri = `upi://pay?pa=${encodeURIComponent(merchantUpi)}&pn=${encodeURIComponent('STYLEZORA')}&am=${amountInRupees.toFixed(2)}&cu=INR&tr=${encodeURIComponent(orderId)}&tn=${encodeURIComponent(`STYLEZORA ${booking.id}`)}`;
        qrImageUrl = await QRCode.toDataURL(upiUri, { width: 280, margin: 2 });
        gateway = 'upi_qr_intent';
      }
    } else {
      if (!hasRazorpay()) {
        return res.status(503).json({
          message: 'Razorpay API keys (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) must be configured in backend/.env for Card, Net Banking, or UPI App checkout.',
        });
      }
      const keyId = process.env.RAZORPAY_KEY_ID.trim();
      const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
      const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const rpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: expectedPaise,
          currency: 'INR',
          receipt: `${booking.id}-${stage}`,
          notes: { bookingId: booking.id, stage, paymentMethod: rawMethod },
        }),
      });
      const rpData = await rpRes.json();
      if (!rpRes.ok || !rpData?.id) {
        return res.status(502).json({ message: rpData?.error?.description || 'Razorpay order creation failed' });
      }
      orderId = rpData.id;
      gateway = 'razorpay';
      razorpayKeyId = keyId;
    }

    if (!Array.isArray(db.paymentOrders)) db.paymentOrders = [];
    db.paymentOrders.unshift({
      orderId,
      qrId,
      qrImageUrl,
      upiId: merchantUpi,
      bookingId: booking.id,
      orderGroupId: booking.orderGroupId || '',
      groupBookingIds: siblings.map((s) => s.id),
      stage,
      preferredMethod: rawMethod,
      amount: amountInRupees,
      expectedPaise,
      currency: 'INR',
      fixedAmount: rawMethod === 'upi_qr',
      singleUse: rawMethod === 'upi_qr',
      expiresAt: expiresAtIso,
      newEndDate: extQuote?.newEndDate || '',
      extraDays: extQuote?.extraDays || 0,
      gateway,
      status: 'INITIATED',
      createdAt: new Date().toISOString(),
    });
    booking.paymentStatus = 'INITIATED';
    save();

    res.json({
      orderId,
      qrId,
      qrImageUrl,
      upiId: merchantUpi,
      qrLimitation,
      bookingId: booking.id,
      orderGroupId: booking.orderGroupId || '',
      groupBookingIds: siblings.map((s) => s.id),
      stage,
      preferredMethod: rawMethod,
      amount: amountInRupees,
      expectedPaise,
      currency: 'INR',
      fixedAmount: rawMethod === 'upi_qr',
      singleUse: rawMethod === 'upi_qr',
      expiresAt: expiresAtIso,
      gateway,
      razorpayKeyId,
      pricing: (stage === 'advance' || stage === 'full') ? groupPricing : pricing,
    });
  } catch (err) {
    res.status(500).json({ message: err.message || 'Could not initiate payment order' });
  }
});

// Helper: Fetch & verify Razorpay payment from official Payments API
async function fetchAndVerifyRazorpayPayment(paymentId, expectedOrderId, expectedPaise) {
  const keyId = process.env.RAZORPAY_KEY_ID.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
  const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const rpRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: authHeader },
  });
  const rp = await rpRes.json();
  if (!rpRes.ok || !rp?.id) {
    return { ok: false, status: 400, message: rp?.error?.description || 'Unable to verify payment with Razorpay' };
  }
  if (rp.status !== 'captured') {
    return { ok: false, status: 400, message: `Payment status is "${rp.status}" (not captured). Booking remains PENDING_PAYMENT.` };
  }
  if (Number(rp.amount) !== Number(expectedPaise)) {
    return { ok: false, status: 400, message: `Amount mismatch: expected ${expectedPaise} paise, received ${rp.amount} paise.` };
  }
  if (String(rp.currency || '').toUpperCase() !== 'INR') {
    return { ok: false, status: 400, message: `Invalid currency: ${rp.currency}. Expected INR.` };
  }
  if (expectedOrderId && rp.order_id && rp.order_id !== expectedOrderId) {
    return { ok: false, status: 400, message: 'Razorpay order_id mismatch.' };
  }
  return { ok: true, payment: rp };
}

// Verify Payment (Strictly requires verified Razorpay Signature + Captured Status + Exact Amount/Currency)
r.post('/verify', async (req, res) => {
  const {
    bookingId,
    stage = 'advance',
    orderId,
    paymentId,
    signature,
    method = 'UPI / Online',
  } = req.body || {};

  if (!bookingId || !orderId || !['advance', 'final', 'extension'].includes(stage)) {
    return res.status(400).json({ message: 'Invalid payment verification payload' });
  }

  const booking = (db.bookings || []).find((b) => b.id === bookingId);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });

  const orderRec = (db.paymentOrders || []).find(
    (o) => o.orderId === orderId && o.bookingId === bookingId && o.stage === stage
  );
  if (!orderRec) {
    return res.status(404).json({ message: 'Payment order not found' });
  }
  if (orderRec.status === 'Paid') {
    return res.status(409).json({ message: 'Payment already verified for this order' });
  }
  if (orderRec.expiresAt && Date.now() > new Date(orderRec.expiresAt).getTime()) {
    orderRec.status = 'Expired';
    save();
    return res.status(400).json({ message: 'Payment / QR order has expired. Please generate a new payment request.' });
  }

  const expectedPaise = Number(orderRec.expectedPaise || Math.round(Number(orderRec.amount || 0) * 100));

  if (orderRec.gateway === 'razorpay') {
    if (!hasRazorpay()) {
      return res.status(503).json({ message: 'Razorpay keys not configured' });
    }
    const expectedSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET.trim())
      .update(`${orderId}|${paymentId || ''}`)
      .digest('hex');
    if (!paymentId || !signature || expectedSig !== signature) {
      return res.status(400).json({ message: 'Invalid Razorpay payment signature' });
    }
    const check = await fetchAndVerifyRazorpayPayment(paymentId, orderId, expectedPaise);
    if (!check.ok) {
      return res.status(check.status).json({ message: check.message });
    }
  } else if (orderRec.gateway === 'razorpay_qr') {
    if (!hasRazorpay()) {
      return res.status(503).json({ message: 'Razorpay keys not configured' });
    }
    const keyId = process.env.RAZORPAY_KEY_ID.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const qrPayRes = await fetch(`https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(orderRec.qrId)}/payments`, {
      headers: { Authorization: authHeader },
    });
    const qrPayData = await qrPayRes.json();
    const captured = (qrPayData?.items || []).find(
      (p) => p.status === 'captured' && Number(p.amount) === expectedPaise && String(p.currency || '').toUpperCase() === 'INR'
    );
    if (!captured) {
      return res.status(402).json({
        ok: false,
        pending: true,
        paymentStatus: 'INITIATED',
        bookingStatus: booking.status,
        message: 'QR payment not yet captured by Razorpay. Complete payment on your UPI app and try again.',
      });
    }
  } else {
    // Dynamic UPI QR without live Razorpay QR API: NEVER allow frontend self-confirmation
    return res.status(402).json({
      ok: false,
      pending: true,
      paymentStatus: 'INITIATED',
      bookingStatus: booking.status,
      message: 'Payment verification pending. Prepaid bookings cannot be confirmed without verified Razorpay webhook or Admin UTR verification.',
    });
  }

  const pricing = booking.pricing || computeBookingPricing(booking.items);
  booking.pricing = pricing;
  if (!booking.paymentSummary) booking.paymentSummary = {};

  const txnRef = paymentId || 'PAY-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  orderRec.status = 'Paid';
  orderRec.gatewayVerificationStatus = 'VERIFIED';
  orderRec.actualPaidAmount = orderRec.amount;
  orderRec.paymentId = txnRef;
  orderRec.paidAt = new Date().toISOString();

  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const rentalPart =
    stage === 'advance'
      ? pricing.advanceAmount
      : stage === 'extension'
      ? orderRec.amount
      : pricing.remainingAmount;
  const comm = Math.round(rentalPart * rate);

  if (!Array.isArray(db.transactions)) db.transactions = [];

  if (stage === 'advance' || stage === 'full') {
    const targetIds =
      Array.isArray(orderRec.groupBookingIds) && orderRec.groupBookingIds.length > 0
        ? orderRec.groupBookingIds
        : [booking.id];
    const targetBookings = targetIds
      .map((id) => (db.bookings || []).find((x) => x.id === id))
      .filter(Boolean);

    for (const tb of targetBookings) {
      const tp = tb.pricing || computeBookingPricing(tb.items);
      tb.pricing = tp;
      if (!tb.paymentSummary) tb.paymentSummary = {};
      const rentalPaid = stage === 'full' ? tp.totalPayable : tp.advanceAmount;
      const depositPaid = stage === 'full' ? tp.securityDeposit : 0;
      const totalTxnAmt = stage === 'full' ? tp.grandTotal : tp.advanceAmount;
      const tbComm = Math.round(rentalPaid * rate);
      db.transactions.unshift({
        id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
        bookingId: tb.id,
        orderGroupId: tb.orderGroupId || '',
        orderId,
        gatewayRef: txnRef,
        stage,
        customer: tb.customer?.name || 'Customer',
        customerEmail: tb.customer?.email || '',
        vendorEmail: tb.vendorEmail || '',
        method: String(method || 'UPI / Online'),
        amount: totalTxnAmt,
        rentalComponent: rentalPaid,
        depositComponent: depositPaid,
        commission: tbComm,
        netPayout: Math.max(0, rentalPaid - tbComm),
        status: 'Paid',
        createdAt: new Date().toISOString(),
      });
      tb.paymentSummary.advanceStatus = 'Paid';
      tb.paymentSummary.advanceAmountPaid = tp.advanceAmount;
      tb.paymentSummary.advancePaidAt = new Date().toISOString();
      tb.paymentSummary.advanceMethod = method;
      if (stage === 'full') {
        tb.paymentSummary.remainingStatus = 'Paid';
        tb.paymentSummary.remainingAmountPaid = tp.remainingAmount;
        tb.paymentSummary.depositStatus = 'Paid';
        tb.paymentSummary.depositAmountPaid = tp.securityDeposit;
        tb.paymentSummary.fullPaidAt = new Date().toISOString();
      }
      tb.paymentStatus = 'PAID';
      tb.status = 'CONFIRMED';
      tb.deliveryStatus = tb.deliveryStatus || 'PENDING';
      tb.returnStatus = tb.returnStatus || 'NONE';
      confirmInventoryReservation(tb.id);
      notifyBookingParticipants(tb, {
        type: 'BOOKING_CONFIRMED',
        title: `Booking ${tb.id} Confirmed`,
        customerMsg:
          stage === 'full'
            ? `Full payment (₹${tp.grandTotal}) verified. Your booking ${tb.id} is confirmed.`
            : `20% advance (₹${tp.advanceAmount}) verified. Your booking ${tb.id} is confirmed.`,
        vendorMsg: `New confirmed booking ${tb.id} from ${tb.customer?.name || 'Customer'}. Please review & accept.`,
      });
      logAudit(
        { email: tb.customer?.email || 'customer', role: 'customer' },
        stage === 'full' ? 'FULL_PAYMENT_PAID' : 'ADVANCE_PAID',
        tb.id,
        stage === 'full' ? `₹${tp.grandTotal} (Full Pay + Deposit)` : `₹${tp.advanceAmount} (20%)`
      );
    }
    save();
    return res.json({
      ok: true,
      booking: targetBookings[0] || booking,
      bookings: targetBookings,
      orderGroupId: booking.orderGroupId || '',
      paymentId: txnRef,
    });
  }

  db.transactions.unshift({
    id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
    bookingId: booking.id,
    orderId,
    gatewayRef: txnRef,
    stage,
    customer: booking.customer?.name || 'Customer',
    customerEmail: booking.customer?.email || '',
    method: String(method || 'UPI / Online'),
    amount: orderRec.amount,
    rentalComponent: rentalPart,
    depositComponent: stage === 'final' ? pricing.securityDeposit : 0,
    commission: comm,
    netPayout: Math.max(0, rentalPart - comm),
    status: 'Paid',
    createdAt: new Date().toISOString(),
  });

  if (stage === 'extension') {
    const newEnd = orderRec.newEndDate;
    (booking.items || []).forEach((it) => {
      if (newEnd) it.endDate = newEnd;
    });
    booking.total = Number(booking.total || 0) + Number(orderRec.amount || 0);
    booking.updatedAt = new Date().toISOString();
    if (!Array.isArray(booking.timeline)) booking.timeline = [];
    booking.timeline.push({
      status: booking.status,
      at: new Date().toISOString(),
      by: booking.customer?.name || 'Customer',
      note: `Rental extended to ${newEnd} (+${orderRec.extraDays || 1} day(s), paid ₹${orderRec.amount}).`,
    });
    (db.inventoryReservations || []).forEach((r) => {
      if (r.bookingId === booking.id && r.status === 'RESERVED' && newEnd) r.endDate = newEnd;
    });
    const rentalRec = (db.rentals || []).find((rn) => rn.bookingId === booking.id);
    if (rentalRec && newEnd) {
      rentalRec.endDate = newEnd;
      rentalRec.extensionCount = Number(rentalRec.extensionCount || 0) + 1;
      if (rentalRec.status === 'OVERDUE' || rentalRec.status === 'DUE_TODAY') rentalRec.status = 'ACTIVE';
    }
    notifyBookingParticipants(booking, {
      type: 'RENTAL_EXTENDED',
      title: `Rental Extended: ${booking.id}`,
      customerMsg: `Your rental ${booking.id} is extended until ${newEnd}.`,
      vendorMsg: `Customer extended rental ${booking.id} until ${newEnd} (₹${orderRec.amount} paid).`,
    });
    logAudit({ email: booking.customer?.email || 'customer', role: 'customer' }, 'RENTAL_EXTENDED', booking.id, `-> ${newEnd} (₹${orderRec.amount})`);
  } else {
    booking.paymentSummary.finalStatus = 'Paid';
    booking.paymentSummary.finalAmountPaid = orderRec.amount;
    booking.paymentSummary.finalPaidAt = new Date().toISOString();
    booking.paymentSummary.finalMethod = method;
    booking.paymentSummary.depositStatus = pricing.securityDeposit > 0 ? 'Held' : 'Not Required';
    booking.status = 'Ready for Pickup';
    logAudit({ email: booking.customer?.email || 'customer', role: 'customer' }, 'FINAL_PAYMENT_PAID', booking.id, `₹${orderRec.amount} (80% + Deposit)`);
  }

  save();

  if (booking.customer?.email) {
    sendEmail({
      to: booking.customer.email,
      subject:
        stage === 'advance'
          ? `STYLEZORA Booking Confirmed — ${booking.id}`
          : `STYLEZORA Final Payment Received — ${booking.id}`,
      text:
        stage === 'advance'
          ? `Your 20% advance payment of ₹${orderRec.amount} is confirmed for booking ${booking.id}. Remaining ₹${pricing.remainingAmount} + deposit ₹${pricing.securityDeposit} is payable after inspection.`
          : `Your final payment of ₹${orderRec.amount} is confirmed for ${booking.id}. Your outfit is now Ready for Pickup / Dispatch.`,
    }).catch(() => {});
  }

  res.json({ ok: true, booking, paymentId: txnRef });
});

// Mark Failed / Cancelled Payment Attempt
r.post('/mark-failed', (req, res) => {
  const { bookingId, orderId, stage = 'advance', reason = 'Cancelled by user' } = req.body || {};
  const booking = (db.bookings || []).find((b) => b.id === bookingId);
  const orderRec = (db.paymentOrders || []).find((o) => o.orderId === orderId);
  if (orderRec && orderRec.status === 'Created') {
    orderRec.status = 'Failed';
    orderRec.reason = String(reason).slice(0, 120);
  }
  if (booking && !booking.paymentSummary?.advanceStatus && stage === 'advance') {
    booking.status = 'Pending Payment';
  }
  if (booking) {
    logAudit({ email: booking.customer?.email || 'customer', role: 'customer' }, 'PAYMENT_FAILED', booking.id, `${stage}: ${reason}`);
  }
  save();
  res.json({ ok: true, status: 'Failed' });
});

// Check QR / Payment Order Status (Rejects expired QR, polls Razorpay QR API if live)
r.get('/qr-status/:orderId', async (req, res) => {
  const orderRec = (db.paymentOrders || []).find((o) => o.orderId === req.params.orderId);
  if (!orderRec) return res.status(404).json({ message: 'Payment order not found' });
  const booking = (db.bookings || []).find((b) => b.id === orderRec.bookingId);

  if (orderRec.status !== 'Paid' && orderRec.expiresAt && Date.now() > new Date(orderRec.expiresAt).getTime()) {
    orderRec.status = 'Expired';
    save();
  }

  if (orderRec.status === 'INITIATED' && orderRec.gateway === 'razorpay_qr' && hasRazorpay()) {
    try {
      const keyId = process.env.RAZORPAY_KEY_ID.trim();
      const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
      const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const qrPayRes = await fetch(`https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(orderRec.qrId)}/payments`, {
        headers: { Authorization: authHeader },
      });
      const qrPayData = await qrPayRes.json();
      const expectedPaise = Number(orderRec.expectedPaise || Math.round(orderRec.amount * 100));
      const captured = (qrPayData?.items || []).find(
        (p) => p.status === 'captured' && Number(p.amount) === expectedPaise && String(p.currency || '').toUpperCase() === 'INR'
      );
      if (captured && booking) {
        orderRec.status = 'Paid';
        orderRec.gatewayVerificationStatus = 'VERIFIED';
        orderRec.actualPaidAmount = orderRec.amount;
        orderRec.paymentId = captured.id;
        orderRec.paidAt = new Date().toISOString();
        booking.paymentStatus = 'PAID';
        booking.status = 'CONFIRMED';
        if (!booking.paymentSummary) booking.paymentSummary = {};
        booking.paymentSummary.advanceStatus = 'Paid';
        booking.paymentSummary.advanceAmountPaid = orderRec.amount;
        confirmInventoryReservation(booking.id);
        save();
      }
    } catch {
      // keep INITIATED
    }
  }

  res.json({
    orderId: orderRec.orderId,
    status: orderRec.status,
    paymentStatus: booking?.paymentStatus || orderRec.status,
    bookingStatus: booking?.status || 'PENDING_PAYMENT',
    expiresAt: orderRec.expiresAt || null,
    booking: orderRec.status === 'Paid' ? booking : null,
  });
});

// Customer Submits 12-Digit UPI UTR Reference (Marks PENDING_VERIFICATION, never auto-confirms)
r.post('/submit-utr', (req, res) => {
  const { orderId, utrRef } = req.body || {};
  const cleanUtr = String(utrRef || '').replace(/[^a-zA-Z0-9]/g, '').trim();
  if (!orderId || cleanUtr.length < 6) {
    return res.status(400).json({ message: 'Enter a valid UPI UTR / Transaction Reference (min 6 characters)' });
  }
  const orderRec = (db.paymentOrders || []).find((o) => o.orderId === orderId);
  if (!orderRec) return res.status(404).json({ message: 'Payment order not found' });
  if (orderRec.status === 'Paid') return res.status(409).json({ message: 'Order is already paid' });
  if (orderRec.expiresAt && Date.now() > new Date(orderRec.expiresAt).getTime()) {
    return res.status(400).json({ message: 'QR expired. Please regenerate a new QR.' });
  }
  const duplicate = (db.paymentOrders || []).find(
    (o) => o.orderId !== orderId && o.status === 'Paid' && String(o.paymentId || '').toLowerCase() === cleanUtr.toLowerCase()
  );
  if (duplicate) {
    return res.status(409).json({ message: 'This UPI UTR reference has already been used for another order.' });
  }

  orderRec.utrNumber = cleanUtr;
  orderRec.utrSubmittedAt = new Date().toISOString();
  orderRec.status = 'UTR_SUBMITTED';

  const booking = (db.bookings || []).find((b) => b.id === orderRec.bookingId);
  if (booking) {
    booking.utrNumber = cleanUtr;
    booking.latestOrderId = orderRec.orderId;
    booking.paymentStatus = 'PENDING_VERIFICATION';
    logAudit({ email: booking.customer?.email || 'customer', role: 'customer' }, 'UPI_UTR_SUBMITTED', booking.id, `Order ${orderId} UTR ${cleanUtr}`);
  }
  save();
  res.json({
    ok: true,
    status: 'UTR_SUBMITTED',
    utrNumber: cleanUtr,
    message: `UTR ${cleanUtr} submitted! Waiting for Admin verification.`,
  });
});

function markOrderVerifiedAndConfirmBooking({ orderRec, booking, txnRef, method }) {
  const stage = orderRec.stage || 'full';
  const rate = Number(db.settings?.commissionRate ?? 10) / 100;
  orderRec.status = 'Paid';
  orderRec.utrNumber = txnRef;
  orderRec.paymentId = txnRef;
  orderRec.actualPaidAmount = Number(orderRec.amount || 0);
  orderRec.paidAt = new Date().toISOString();

  const ids =
    Array.isArray(orderRec.groupBookingIds) && orderRec.groupBookingIds.length
      ? orderRec.groupBookingIds
      : [booking.id];
  const targetBookings = ids
    .map((id) => (db.bookings || []).find((b) => b.id === id))
    .filter(Boolean);
  if (!targetBookings.length) targetBookings.push(booking);

  if (!Array.isArray(db.transactions)) db.transactions = [];

  for (const tb of targetBookings) {
    const tp = tb.pricing || computeBookingPricing(tb.items);
    tb.pricing = tp;
    if (!tb.paymentSummary) tb.paymentSummary = {};
    const rentalPaid = stage === 'full' ? tp.totalPayable : tp.advanceAmount;
    const depositPaid = stage === 'full' ? tp.securityDeposit : 0;
    const totalTxnAmt = stage === 'full' ? tp.grandTotal : tp.advanceAmount;
    const tbComm = Math.round(rentalPaid * rate);

    const alreadyHasTxn = db.transactions.some(
      (t) => t.bookingId === tb.id && t.orderId === orderRec.orderId && t.status === 'Paid'
    );
    if (!alreadyHasTxn) {
      db.transactions.unshift({
        id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
        bookingId: tb.id,
        orderGroupId: tb.orderGroupId || '',
        orderId: orderRec.orderId,
        gatewayRef: txnRef,
        stage,
        customer: tb.customer?.name || 'Customer',
        customerEmail: tb.customer?.email || '',
        vendorEmail: tb.vendorEmail || '',
        method: String(method || 'UPI QR (UTR Verified)'),
        amount: totalTxnAmt,
        rentalComponent: rentalPaid,
        depositComponent: depositPaid,
        commission: tbComm,
        netPayout: Math.max(0, rentalPaid - tbComm),
        status: 'Paid',
        createdAt: new Date().toISOString(),
      });
    }

    tb.paymentSummary.advanceStatus = 'Paid';
    tb.paymentSummary.advanceAmountPaid = tp.advanceAmount;
    tb.paymentSummary.advancePaidAt = new Date().toISOString();
    tb.paymentSummary.advanceMethod = method;
    if (stage === 'full') {
      tb.paymentSummary.remainingStatus = 'Paid';
      tb.paymentSummary.remainingAmountPaid = tp.remainingAmount;
      tb.paymentSummary.depositStatus = 'Paid';
      tb.paymentSummary.depositAmountPaid = tp.securityDeposit;
      tb.paymentSummary.fullPaidAt = new Date().toISOString();
    }
    tb.utrNumber = txnRef;
    tb.paymentMethod = String(method || tb.paymentMethod || 'UPI QR (UTR Verified)');
    tb.paymentStatus = 'PAID';
    tb.status = 'CONFIRMED';
    tb.deliveryStatus = tb.deliveryStatus || 'PENDING';
    tb.returnStatus = tb.returnStatus || 'NONE';
    confirmInventoryReservation(tb.id);
    notifyBookingParticipants(tb, {
      type: 'BOOKING_CONFIRMED',
      title: `Booking ${tb.id} Confirmed`,
      customerMsg:
        stage === 'full'
          ? `Full payment (₹${tp.grandTotal}) verified via UTR ${txnRef}. Your booking ${tb.id} is confirmed.`
          : `20% advance (₹${tp.advanceAmount}) verified via UTR ${txnRef}. Your booking ${tb.id} is confirmed.`,
      vendorMsg: `New confirmed booking ${tb.id} from ${tb.customer?.name || 'Customer'}. Please review & accept.`,
    });
  }

  return { booking: targetBookings[0] || booking, bookings: targetBookings };
}

// Admin-Only UTR Verification for Offline UPI QR
r.post('/admin-verify-utr', auth, (req, res) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can manually verify UPI UTRs' });
  }
  const { orderId, bookingId, utrRef } = req.body || {};
  let orderRec =
    (orderId && (db.paymentOrders || []).find((o) => o.orderId === orderId)) ||
    (bookingId && (db.paymentOrders || []).find((o) => o.bookingId === bookingId && o.status !== 'Paid'));
  const booking =
    (orderRec && (db.bookings || []).find((b) => b.id === orderRec.bookingId)) ||
    (bookingId && (db.bookings || []).find((b) => b.id === bookingId));
  if (!booking) return res.status(404).json({ message: 'Booking not found' });

  const cleanUtr = String(utrRef || orderRec?.utrNumber || booking.utrNumber || '').trim();
  if (cleanUtr.length < 6) {
    return res.status(400).json({ message: 'Valid UTR reference (min 6 chars) required' });
  }

  if (!orderRec) {
    const pricing = booking.pricing || computeBookingPricing(booking.items);
    const isCod = String(booking.paymentMethod || '').toLowerCase().includes('cod');
    const stage = isCod ? 'advance' : 'full';
    const amt = isCod ? pricing.advanceAmount : pricing.grandTotal;
    orderRec = {
      orderId: 'ORD-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
      bookingId: booking.id,
      orderGroupId: booking.orderGroupId || '',
      groupBookingIds: [booking.id],
      stage,
      preferredMethod: isCod ? 'cod' : 'upi_qr',
      amount: amt,
      expectedPaise: Math.round(amt * 100),
      currency: 'INR',
      gateway: 'upi_qr_intent',
      status: 'UTR_SUBMITTED',
      utrNumber: cleanUtr,
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(db.paymentOrders)) db.paymentOrders = [];
    db.paymentOrders.unshift(orderRec);
  }

  if (orderRec.status === 'Paid') return res.status(409).json({ message: 'Order already paid' });

  const result = markOrderVerifiedAndConfirmBooking({
    orderRec,
    booking,
    txnRef: cleanUtr,
    method: 'UPI QR (UTR Verified)',
  });
  orderRec.gatewayVerificationStatus = 'ADMIN_UTR_VERIFIED';
  logAudit(req.user, 'ADMIN_UTR_VERIFIED', booking.id, `Order ${orderRec.orderId} UTR ${cleanUtr}`);
  save();
  res.json({ ok: true, booking: result.booking, bookings: result.bookings, order: orderRec });
});

// Razorpay Webhook Verification (Idempotent, Signature + Amount + Currency Checked)
r.post('/webhook', (req, res) => {
  const secret = (process.env.RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET || '').trim();
  const sig = req.headers['x-razorpay-signature'];
  if (secret) {
    if (!sig) return res.status(400).json({ message: 'Missing webhook signature' });
    const expected = crypto
      .createHmac('sha256', secret)
      .update(JSON.stringify(req.body || {}))
      .digest('hex');
    if (expected !== sig) {
      return res.status(400).json({ message: 'Invalid webhook signature' });
    }
  }

  const eventId = String(req.headers['x-razorpay-event-id'] || '');
  if (!Array.isArray(db.processedWebhooks)) db.processedWebhooks = [];
  if (eventId && db.processedWebhooks.includes(eventId)) {
    return res.json({ received: true, duplicate: true });
  }

  const event = req.body?.event;
  const entity = req.body?.payload?.payment?.entity;
  const orderId = entity?.order_id || req.body?.payload?.qr_code?.entity?.id;
  if (orderId) {
    const orderRec = (db.paymentOrders || []).find((o) => o.orderId === orderId || o.qrId === orderId);
    if (orderRec && event === 'payment.failed') {
      orderRec.status = 'Failed';
      const b = (db.bookings || []).find((x) => x.id === orderRec.bookingId);
      if (b && b.paymentStatus !== 'PAID') b.paymentStatus = 'FAILED';
      save();
    } else if (orderRec && ['payment.captured', 'qr_code.credited'].includes(event)) {
      const expectedPaise = Number(orderRec.expectedPaise || Math.round(orderRec.amount * 100));
      if (
        orderRec.status !== 'Paid' &&
        entity?.status === 'captured' &&
        Number(entity?.amount) === expectedPaise &&
        String(entity?.currency || '').toUpperCase() === 'INR'
      ) {
        orderRec.status = 'Paid';
        orderRec.gatewayVerificationStatus = 'WEBHOOK_VERIFIED';
        orderRec.webhookEventId = eventId;
        orderRec.actualPaidAmount = Number(entity.amount) / 100;
        orderRec.paymentId = entity.id;
        orderRec.paidAt = new Date().toISOString();
        const targetIds = Array.isArray(orderRec.groupBookingIds) && orderRec.groupBookingIds.length ? orderRec.groupBookingIds : [orderRec.bookingId];
        targetIds.forEach((bid) => {
          const b = (db.bookings || []).find((x) => x.id === bid);
          if (b) {
            b.paymentStatus = 'PAID';
            b.status = 'CONFIRMED';
            if (!b.paymentSummary) b.paymentSummary = {};
            b.paymentSummary.advanceStatus = 'Paid';
            confirmInventoryReservation(b.id);
          }
        });
        save();
      }
    }
  }
  if (eventId) {
    db.processedWebhooks.unshift(eventId);
    if (db.processedWebhooks.length > 500) db.processedWebhooks.length = 500;
    save();
  }

  const refundEntity = req.body?.payload?.refund?.entity;
  if (refundEntity?.id && ['refund.processed', 'refund.failed'].includes(event)) {
    const refRec = (db.refunds || []).find((rf) => rf.razorpayRefundId === refundEntity.id);
    if (refRec && refRec.status !== 'PROCESSED') {
      refRec.status = event === 'refund.processed' ? 'PROCESSED' : 'FAILED';
      refRec.processedAt = new Date().toISOString();
      const b = (db.bookings || []).find((x) => x.id === refRec.bookingId);
      if (b && event === 'refund.processed') {
        if (!b.paymentSummary) b.paymentSummary = {};
        b.paymentSummary.refundStatus = 'Refunded';
        if (refRec.type === 'SECURITY_DEPOSIT' || refRec.type === 'PARTIAL') {
          b.paymentSummary.depositStatus = 'Refunded';
          b.paymentSummary.depositRefundAmount = Number(b.paymentSummary.depositRefundAmount || 0) + Number(refRec.refundedAmount || 0);
        } else {
          b.paymentSummary.refundAmount = Number(b.paymentSummary.refundAmount || 0) + Number(refRec.refundedAmount || 0);
        }
        notifyBookingParticipants(b, {
          type: 'REFUND_COMPLETED',
          title: `Refund Completed: ${b.id}`,
          customerMsg: `Your refund of ₹${refRec.refundedAmount} (${refRec.razorpayRefundId}) is processed.`,
        });
      }
      save();
    }
  }

  res.json({ received: true });
});

// Execute Real Razorpay Refund OR Verified Manual UPI Refund (Admin Only, Idempotent)
r.post('/refund', auth, async (req, res) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can execute refunds' });
  }

  const {
    refundId = '',
    bookingId = '',
    amount,
    deductionAmount = 0,
    type = 'PARTIAL',
    reason = 'Refund approved by Admin',
    utrRef = '',
  } = req.body || {};

  if (!bookingId) {
    return res.status(400).json({ message: 'Provide bookingId' });
  }
  const booking = (db.bookings || []).find((b) => b.id === bookingId);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });

  if (!Array.isArray(db.refunds)) db.refunds = [];
  let refRec = refundId ? db.refunds.find((rf) => rf.id === refundId) : null;
  if (refRec && refRec.status === 'PROCESSED') {
    return res.status(409).json({ message: 'This refund has already been processed' });
  }

  const reqAmt = Math.max(0, Number(amount ?? refRec?.requestedAmount ?? 0));
  if (reqAmt <= 0) {
    return res.status(400).json({ message: 'Refund amount must be greater than ₹0' });
  }
  if (
    type === 'SECURITY_DEPOSIT' &&
    !booking.returnInspection &&
    !['CANCELLED', 'REJECTED', 'Cancelled'].includes(booking.status) &&
    !req.body?.adminOverride
  ) {
    return res.status(400).json({
      message: 'Security deposit refund requires completed return inspection first.',
    });
  }

  const rpOrder = (db.paymentOrders || []).find(
    (o) => o.bookingId === booking.id && o.status === 'Paid' && o.gateway === 'razorpay' && String(o.paymentId || '').startsWith('pay_')
  );

  const now = new Date().toISOString();
  let gateway = rpOrder && hasRazorpay() ? 'razorpay' : 'manual_upi';
  let razorpayRefundId = '';
  let refundStatus = 'PROCESSED';

  if (gateway === 'razorpay') {
    try {
      const keyId = process.env.RAZORPAY_KEY_ID.trim();
      const keySecret = process.env.RAZORPAY_KEY_SECRET.trim();
      const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const rpRes = await fetch(`https://api.razorpay.com/v1/payments/${rpOrder.paymentId}/refund`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: Math.round(reqAmt * 100),
          notes: { bookingId: booking.id, reason: String(reason).slice(0, 100) },
        }),
      });
      const rpData = await rpRes.json();
      if (!rpRes.ok || !rpData?.id) {
        if (refRec) {
          refRec.status = 'FAILED';
          save();
        }
        logAudit(req.user, 'RAZORPAY_REFUND_FAILED', booking.id, rpData?.error?.description || 'Gateway error');
        return res.status(502).json({ message: rpData?.error?.description || 'Razorpay refund failed' });
      }
      razorpayRefundId = rpData.id;
      refundStatus = rpData.status === 'processed' ? 'PROCESSED' : 'INITIATED';
    } catch (err) {
      return res.status(502).json({ message: err.message || 'Razorpay refund request failed' });
    }
  }

  if (!refRec) {
    refRec = {
      id: 'RFD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      bookingId: booking.id,
      customerEmail: booking.customer?.email || '',
      type,
      gateway,
      razorpayPaymentId: rpOrder?.paymentId || '',
      razorpayRefundId,
      requestedAmount: reqAmt,
      deductionAmount: Math.max(0, Number(deductionAmount || 0)),
      refundedAmount: reqAmt,
      reason: String(reason),
      utrRef: String(utrRef || ''),
      status: refundStatus,
      initiatedBy: req.user.email,
      processedAt: refundStatus === 'PROCESSED' ? now : null,
      createdAt: now,
    };
    db.refunds.unshift(refRec);
  } else {
    refRec.gateway = gateway;
    refRec.razorpayRefundId = razorpayRefundId;
    refRec.refundedAmount = reqAmt;
    refRec.deductionAmount = Math.max(0, Number(deductionAmount || refRec.deductionAmount || 0));
    refRec.utrRef = String(utrRef || '');
    refRec.status = refundStatus;
    refRec.processedAt = refundStatus === 'PROCESSED' ? now : null;
  }

  if (!booking.paymentSummary) booking.paymentSummary = {};
  if (type === 'SECURITY_DEPOSIT') {
    booking.paymentSummary.depositStatus = 'Refunded';
    booking.paymentSummary.depositRefundAmount = Number(booking.paymentSummary.depositRefundAmount || 0) + reqAmt;
  } else {
    booking.paymentSummary.refundAmount = Number(booking.paymentSummary.refundAmount || 0) + reqAmt;
  }
  booking.paymentSummary.refundStatus = refundStatus === 'PROCESSED' ? 'Refunded' : 'Initiated';
  if (['Refund Pending', 'CANCELLED', 'REJECTED'].includes(booking.status)) {
    booking.status = 'Refunded';
  }

  if (!Array.isArray(db.transactions)) db.transactions = [];
  db.transactions.unshift({
    id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
    bookingId: booking.id,
    refundId: refRec.id,
    gatewayRef: razorpayRefundId || utrRef || refRec.id,
    stage: 'refund',
    customer: booking.customer?.name || 'Customer',
    customerEmail: booking.customer?.email || '',
    method: gateway === 'razorpay' ? 'Razorpay Refund' : 'Manual UPI / Bank Refund',
    amount: -reqAmt,
    rentalComponent: type === 'SECURITY_DEPOSIT' ? 0 : -reqAmt,
    depositComponent: type === 'SECURITY_DEPOSIT' ? -reqAmt : 0,
    commission: 0,
    netPayout: -reqAmt,
    status: refundStatus === 'PROCESSED' ? 'Refunded' : 'Initiated',
    reason: String(reason),
    createdAt: now,
  });

  notifyBookingParticipants(booking, {
    type: 'REFUND_PROCESSED',
    title: `Refund ${refundStatus}: ${booking.id}`,
    customerMsg: `Refund of ₹${reqAmt} (${razorpayRefundId || refRec.id}) ${refundStatus.toLowerCase()} for ${booking.id}.`,
  });
  logAudit(req.user, 'PAYMENT_REFUND', booking.id, `${gateway} ₹${reqAmt} (${refundStatus})`);
  save();
  res.json({ ok: true, refund: refRec, booking });
});

// List Payment Orders (Admin / Vendor)
r.get('/orders', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user?.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  res.json(db.paymentOrders || []);
});

export default r;
