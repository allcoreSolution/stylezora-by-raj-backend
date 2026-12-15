import { Router } from 'express';
import crypto from 'crypto';
import { db, save, logAudit, products } from '../data/store.js';
import { auth } from '../middleware/auth.js';
import { sendEmail } from '../services/email.js';

const r = Router();

const NEXT = {
  admin: ['confirmed', 'preparing', 'out_for_delivery', 'delivered', 'cancelled'],
  vendor: ['confirmed', 'preparing', 'cancelled'],
  delivery: ['out_for_delivery', 'delivered'],
  customer: [],
};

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
      ['preparing', 'out_for_delivery', 'delivered'].includes(b.status)
    );
  }
  if (u.role === 'vendor') {
    const ownedIds = new Set(visibleProducts(u).map((p) => p.id));
    return db.bookings.filter((b) =>
      (b.items || []).some(
        (item) => ownedIds.has(item.id) || isVendorProduct(item, u.email)
      )
    );
  }
  return db.bookings;
};

// Public products list
r.get('/products', (req, res) => res.json(db.products || products));

// Create booking
r.post('/bookings', (req, res) => {
  const { items, customer: c = {}, paymentMethod, deliverySlot, occasionNote } = req.body || {};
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
  const list = (Array.isArray(items) ? items : []).map((i) => {
    const p = productList.find((x) => x.id === i.id);
    const qty = Number(i.qty || 1);
    return p && Number.isInteger(qty) && qty > 0 && qty <= 5 && i.startDate >= today
      ? {
          ...p,
          qty,
          size: String(i.size || ''),
          rental: String(i.rental || '3 days'),
          startDate: i.startDate,
        }
      : null;
  });

  if (!list.length || list.includes(null)) {
    return res.status(400).json({ message: 'Check bag items and delivery dates' });
  }

  const b = {
    id: 'SZ-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    items: list,
    customer,
    total: list.reduce((s, i) => s + i.price * i.qty, 0),
    paymentMethod: String(paymentMethod || 'UPI / QR / Net Banking'),
    deliverySlot: String(deliverySlot || 'Morning (9 AM – 1 PM)'),
    occasionNote: String(occasionNote || ''),
    status: 'pending',
    createdAt: new Date().toISOString(),
  };

  db.bookings.unshift(b);
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const comm = Math.round(b.total * rate);
  const isCod = String(b.paymentMethod || '').toLowerCase().includes('cash') || String(b.paymentMethod || '').toLowerCase().includes('cod');
  if (!Array.isArray(db.transactions)) db.transactions = [];
  db.transactions.unshift({
    id: 'TXN-' + Math.floor(1000 + Math.random() * 9000),
    bookingId: b.id,
    customer: customer.name,
    customerEmail: customer.email,
    method: b.paymentMethod,
    amount: b.total,
    commission: comm,
    netPayout: Math.max(0, b.total - comm),
    status: isCod ? 'COD Pending' : 'Paid',
    createdAt: b.createdAt,
  });
  save();

  sendEmail({
    to: customer.email,
    subject: 'STYLEZORA booking ' + b.id,
    text: `We received your booking ${b.id}. Total ₹${b.total}.`,
  }).catch((e) => console.error('Email failed:', e.message));

  res.status(201).json(b);
});

// Order tracking (Live API)
r.get('/track/:id', (req, res) => {
  const normPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const reqId = String(req.params.id || '').trim().toUpperCase();
  const reqPhone = normPhone(req.query.phone);
  const b = (db.bookings || []).find(
    (x) =>
      String(x.id || '').toUpperCase() === reqId &&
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

  res.json({
    id: b.id,
    status: b.status,
    total: b.total,
    createdAt: b.createdAt,
    deliverySlot: b.deliverySlot || 'Morning (9 AM – 1 PM)',
    paymentMethod: b.paymentMethod || 'UPI / Card',
    occasionNote: b.occasionNote || '',
    customer: {
      name: b.customer?.name || '',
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
      price: i.price || 0,
      qty: i.qty || 1,
    })),
    returnStatus: returnInfo?.status || null,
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

  res.json({
    bookings: rows,
    products: currentProducts,
    actions: NEXT[req.user.role] || [],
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
    tickets: db.tickets || [],
    reviews:
      req.user.role === 'vendor'
        ? (db.reviews || []).filter((rv) =>
            currentProducts.some((p) => p.id === rv.productId || p.name === rv.productName)
          )
        : db.reviews || [],
    settings: db.settings || {},
    permissions: db.permissions || {},
    profile: db.profiles?.[req.user.email] || null,
    auditLogs: req.user.role === 'admin' ? (db.auditLogs || []) : [],
  });
});

// Update Booking Status
r.patch('/bookings/:id/status', auth, (req, res) => {
  const b = visible(req.user).find((x) => x.id === req.params.id);
  const s = req.body?.status;
  if (!b) return res.status(404).json({ message: 'Booking not found' });
  if (!NEXT[req.user.role]?.includes(s)) {
    return res.status(403).json({ message: 'Your role cannot set this status' });
  }
  const prev = b.status;
  b.status = s;
  logAudit(req.user, 'BOOKING_STATUS', b.id, `${prev} -> ${s}`);
  save();
  res.json(b);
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
    occasion,
    fabric,
    deposit,
    featured,
  } = req.body || {};
  if (!name || !price || !category) {
    return res.status(400).json({ message: 'Provide name, category, and price' });
  }
  const currentProducts = db.products || products;
  const newProduct = {
    id: Date.now(),
    name: String(name).trim(),
    category: String(category).trim(),
    price: Number(price),
    mrp: Number(mrp || Number(price) * 3),
    days: String(days || '3 days'),
    sizes: Array.isArray(sizes) && sizes.length ? sizes : ['S', 'M', 'L', 'XL'],
    image: String(image || 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900'),
    gallery: Array.isArray(gallery) ? gallery.slice(0, 3) : [],
    tag: String(tag || 'New Arrival'),
    stock: Number(stock ?? 5),
    desc: String(desc || 'Designer luxury rental piece for special occasions.'),
    gender: String(gender || 'Women'),
    occasion: String(occasion || 'Wedding'),
    fabric: String(fabric || ''),
    deposit: Number(deposit ?? 0),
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

  const { name, category, price, mrp, sizes, days, image, tag, stock, desc } = req.body || {};
  if (name !== undefined) p.name = String(name).trim();
  if (category !== undefined) p.category = String(category).trim();
  if (price !== undefined) p.price = Number(price);
  if (mrp !== undefined) p.mrp = Number(mrp);
  if (days !== undefined) p.days = String(days);
  if (sizes !== undefined && Array.isArray(sizes)) p.sizes = sizes;
  if (image !== undefined) p.image = String(image);
  if (tag !== undefined) p.tag = String(tag);
  if (stock !== undefined) p.stock = Number(stock);
  if (desc !== undefined) p.desc = String(desc);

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
  const { bookingId, customerName, customerEmail, customerPhone, reason, notes, items } = req.body || {};
  if (!bookingId || !reason) {
    return res.status(400).json({ message: 'Provide booking ID and return reason' });
  }
  const ret = {
    id: 'RET-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    bookingId: String(bookingId).toUpperCase(),
    customerName: String(customerName || ''),
    customerEmail: String(customerEmail || '').toLowerCase(),
    customerPhone: String(customerPhone || ''),
    reason: String(reason),
    notes: String(notes || ''),
    items: Array.isArray(items) ? items : [],
    status: 'pending',
    step: 1, // 1: Requested, 2: Pickup Scheduled, 3: Quality Check, 4: Refund Initiated
    createdAt: new Date().toISOString(),
  };
  if (!Array.isArray(db.returns)) db.returns = [];
  db.returns.unshift(ret);
  save();
  res.status(201).json(ret);
});

r.patch('/returns/:id/status', auth, (req, res) => {
  if (!['admin', 'delivery'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized' });
  }
  const item = (db.returns || []).find(x => x.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Return request not found' });
  const { status, step } = req.body || {};
  if (status) item.status = status;
  if (step) item.step = Number(step);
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

// Date Availability Checker
r.get('/check-availability', (req, res) => {
  const { productId, startDate, days = 3 } = req.query;
  if (!productId || !startDate) {
    return res.status(400).json({ message: 'Provide productId and startDate' });
  }
  const reqStart = new Date(startDate);
  const duration = parseInt(days, 10) || 3;
  const reqEnd = new Date(reqStart);
  reqEnd.setDate(reqEnd.getDate() + duration);

  const pid = Number(productId);
  const prod = (db.products || products).find((x) => x.id === pid);
  const blockedConflict = (prod?.blockedDates || []).some((dStr) => {
    const bd = new Date(dStr);
    return bd >= reqStart && bd < reqEnd;
  });

  const bookingConflict = (db.bookings || []).some(b => {
    if (b.status === 'cancelled') return false;
    return (b.items || []).some(item => {
      if (item.id !== pid) return false;
      const bStart = new Date(item.startDate);
      const bDuration = parseInt(item.rental || '3', 10) || 3;
      const bEnd = new Date(bStart);
      bEnd.setDate(bEnd.getDate() + bDuration);
      // Overlap formula: startA < endB && endA > startB
      return reqStart < bEnd && reqEnd > bStart;
    });
  });

  const conflict = blockedConflict || bookingConflict;
  res.json({ available: !conflict, productId: pid, startDate, conflictDates: conflict, blocked: blockedConflict });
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

r.post('/categories', auth, requireAdminOrVendor, (req, res) => {
  const { name, desc = '', image = '', featured = false, badge = '' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ message: 'Category name is required' });
  const item = {
    id: 'c-' + Date.now(),
    name: name.trim(),
    count: 0,
    active: true,
    desc: String(desc).trim(),
    image: String(image || '').trim(),
    featured: Boolean(featured),
    badge: String(badge || '').trim(),
  };
  db.categories.unshift(item);
  logAudit(req.user, 'CATEGORY_CREATED', item.name);
  save();
  res.status(201).json(item);
});

r.patch('/categories/:id', auth, requireAdminOrVendor, (req, res) => {
  const item = (db.categories || []).find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ message: 'Category not found' });
  const { name, desc, active, image, featured, badge } = req.body || {};
  if (name !== undefined) item.name = String(name).trim();
  if (desc !== undefined) item.desc = String(desc).trim();
  if (active !== undefined) item.active = Boolean(active);
  if (image !== undefined) item.image = String(image).trim();
  if (featured !== undefined) item.featured = Boolean(featured);
  if (badge !== undefined) item.badge = String(badge).trim();
  logAudit(req.user, 'CATEGORY_UPDATED', item.name);
  save();
  res.json(item);
});

r.delete('/categories/:id', auth, requireAdminOrVendor, (req, res) => {
  const idx = (db.categories || []).findIndex((c) => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Category not found' });
  const [removed] = db.categories.splice(idx, 1);
  logAudit(req.user, 'CATEGORY_DELETED', removed.name);
  save();
  res.json({ id: removed.id });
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
  if (req.body?.status) item.status = String(req.body.status);
  logAudit(req.user, 'VENDOR_STATUS', item.name, item.status);
  save();
  res.json(item);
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

// Settlements
r.post('/settlements/request', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Vendor or Admin access required' });
  }
  const rate = Number(db.settings?.commissionRate || 30) / 100;
  const vendorBookings = (req.user.role === 'vendor' ? visible(req.user) : db.bookings || []).filter(
    (b) => b.status !== 'cancelled'
  );
  const gross = Math.max(
    Number(req.body?.gross || 0),
    vendorBookings.reduce((s, b) => s + Number(b.total || 0), 0)
  );
  if (gross <= 0) {
    return res.status(400).json({ message: 'No eligible sales balance for payout request' });
  }
  const commission = Math.round(gross * rate);
  const net = Math.max(0, gross - commission);
  const prof = db.profiles?.[req.user.email] || {};
  const item = {
    id: 'STL-' + Math.floor(100 + Math.random() * 899),
    vendor: req.user.name || req.user.email,
    vendorEmail: req.user.email,
    payoutMethod: prof.upiId || prof.bankAccount || 'Default Bank/UPI',
    gross,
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

// Settings & Permissions
r.put('/settings', auth, requireAdmin, (req, res) => {
  db.settings = { ...(db.settings || {}), ...(req.body || {}) };
  logAudit(req.user, 'SETTINGS_SAVED', 'Platform Settings');
  save();
  res.json(db.settings);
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
r.post('/reviews', (req, res) => {
  const { productId, productName = 'Designer Look', customer = 'Customer', rating = 5, comment = '' } = req.body || {};
  if (!comment?.trim()) return res.status(400).json({ message: 'Review comment is required' });
  const item = {
    id: 'REV-' + Math.floor(100 + Math.random() * 899),
    productId: Number(productId || 0),
    productName: String(productName).trim(),
    customer: String(customer).trim(),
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
