import { Router } from 'express';
import crypto from 'crypto';
import { db, save, products } from '../data/store.js';
import { auth } from '../middleware/auth.js';
import { sendEmail } from '../services/email.js';

const r = Router();

const NEXT = {
  admin: ['confirmed', 'preparing', 'out_for_delivery', 'delivered', 'cancelled'],
  vendor: ['confirmed', 'preparing', 'cancelled'],
  delivery: ['out_for_delivery', 'delivered'],
  customer: [],
};

const visible = (u) =>
  u.role === 'customer'
    ? db.bookings.filter((b) => b.customer.email === u.email)
    : u.role === 'delivery'
    ? db.bookings.filter((b) =>
        ['preparing', 'out_for_delivery', 'delivered'].includes(b.status)
      )
    : db.bookings;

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
  save();

  sendEmail({
    to: customer.email,
    subject: 'STYLEZORA booking ' + b.id,
    text: `We received your booking ${b.id}. Total ₹${b.total}.`,
  }).catch((e) => console.error('Email failed:', e.message));

  res.status(201).json(b);
});

// Order tracking
r.get('/track/:id', (req, res) => {
  const b = db.bookings.find(
    (x) =>
      x.id === req.params.id.toUpperCase() &&
      x.customer.phone === req.query.phone
  );
  b
    ? res.json({
        id: b.id,
        status: b.status,
        total: b.total,
        items: b.items.map((i) => i.name),
        createdAt: b.createdAt,
      })
    : res
        .status(404)
        .json({ message: 'No booking matches this ID and phone number' });
});

// Operations Portal Data
r.get('/portal', auth, (req, res) => {
  const rows = visible(req.user);
  const currentProducts = db.products || products;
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

  res.json({
    bookings: rows,
    products: currentProducts,
    actions: NEXT[req.user.role] || [],
    users: userList,
    returns: req.user.role === 'customer'
      ? (db.returns || []).filter(r => r.customerEmail === req.user.email)
      : (db.returns || []),
    partnerListings: db.partnerListings || [],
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
  b.status = s;
  save();
  res.json(b);
});

// Delete Booking (Admin only)
r.delete('/bookings/:id', auth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Only admin can remove bookings' });
  }
  const idx = db.bookings.findIndex((x) => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: 'Booking not found' });
  const [removed] = db.bookings.splice(idx, 1);
  save();
  res.json({ message: 'Booking deleted', id: removed.id });
});

// Add Product (Admin or Vendor)
r.post('/products', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to add products' });
  }
  const { name, category, price, mrp, sizes, days, image, tag, stock, desc } = req.body || {};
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
    tag: String(tag || 'New Arrival'),
    stock: Number(stock || 5),
    desc: String(desc || 'Designer luxury rental piece for special occasions.'),
    addedBy: req.user.email,
    createdAt: new Date().toISOString(),
  };

  db.products.unshift(newProduct);
  save();
  res.status(201).json(newProduct);
});

// Edit Product
r.put('/products/:id', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to edit products' });
  }
  const id = Number(req.params.id);
  const p = (db.products || products).find((x) => x.id === id);
  if (!p) return res.status(404).json({ message: 'Product not found' });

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

  save();
  res.json(p);
});

// Delete Product
r.delete('/products/:id', auth, (req, res) => {
  if (!['admin', 'vendor'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to delete products' });
  }
  const id = Number(req.params.id);
  const idx = (db.products || products).findIndex((x) => x.id === id);
  if (idx === -1) return res.status(404).json({ message: 'Product not found' });

  const [removed] = db.products.splice(idx, 1);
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
  const conflict = (db.bookings || []).some(b => {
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

  res.json({ available: !conflict, productId: pid, startDate, conflictDates: conflict });
});

export default r;
