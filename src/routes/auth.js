import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { db, save, logAudit } from '../data/store.js';
import { SECRET } from '../config/secret.js';
import { auth } from '../middleware/auth.js';
import {
  buildEmailHtml,
  buildLoginOtpEmail,
  buildPartnerVerificationEmail,
  buildPasswordResetEmail,
  buildSignupOtpEmail,
  classifySmtpError,
  sendEmail,
  verifySmtpConnection,
} from '../services/email.js';

const r = Router();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_COOLDOWN_MS = 45 * 1000;

const otpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many OTP requests from this IP. Please wait 15 minutes and try again.' },
});

const otpKey = (purpose, email) => `${purpose}:${email}`;

const hashOtp = (email, purpose, code) =>
  crypto
    .createHmac('sha256', SECRET)
    .update(`${email}|${purpose}|${String(code).trim()}`)
    .digest('hex');

function issueOtpRecord(email, purpose, ttlMs = 10 * 60 * 1000) {
  if (!db.otps || typeof db.otps !== 'object') db.otps = {};
  const key = otpKey(purpose, email);
  const existing = db.otps[key];
  if (existing && !existing.used && existing.lastSentAt) {
    const elapsed = Date.now() - existing.lastSentAt;
    if (elapsed < OTP_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_COOLDOWN_MS - elapsed) / 1000);
      const err = new Error(`Please wait ${waitSec}s before requesting another OTP.`);
      err.status = 429;
      err.retryAfterSeconds = waitSec;
      throw err;
    }
  }
  const code = String(crypto.randomInt(100000, 999999));
  const now = Date.now();
  db.otps[key] = {
    codeHash: hashOtp(email, purpose, code),
    purpose,
    expiresAt: now + ttlMs,
    createdAt: now,
    lastSentAt: now,
    used: false,
    attempts: 0,
  };
  save();
  return code;
}

function rollbackOtpRecord(email, purpose) {
  if (db.otps) {
    delete db.otps[otpKey(purpose, email)];
    save();
  }
}

function verifyOtpRecord(email, purpose, code) {
  const key = otpKey(purpose, email);
  const entry = db.otps?.[key] || (db.otps?.[email]?.purpose === purpose ? db.otps[email] : null);
  if (!entry) {
    return { ok: false, status: 400, message: 'No active OTP found. Please request a new OTP.' };
  }
  if (entry.used) {
    return { ok: false, status: 400, message: 'This OTP has already been used. Please request a new OTP.' };
  }
  if (Date.now() > entry.expiresAt) {
    return { ok: false, status: 400, message: 'OTP has expired. Please request a new OTP.' };
  }
  if ((entry.attempts || 0) >= 5) {
    return { ok: false, status: 429, message: 'Too many incorrect OTP attempts. Please request a new OTP.' };
  }

  const cleanCode = String(code || '').trim();
  const valid = entry.codeHash
    ? entry.codeHash === hashOtp(email, purpose, cleanCode)
    : entry.code === cleanCode;

  if (!valid) {
    entry.attempts = (entry.attempts || 0) + 1;
    save();
    return { ok: false, status: 400, message: 'Incorrect OTP code. Please check your email and try again.' };
  }

  entry.used = true;
  entry.usedAt = Date.now();
  save();
  return { ok: true };
}
const demo = ['admin', 'vendor', 'delivery', 'customer'].map((role) => ({
  email: role + '@stylezora.demo',
  password: role[0].toUpperCase() + role.slice(1) + '@123',
  role,
}));

const mergeProfile = (baseUser) => {
  const saved = db.profiles?.[baseUser.email] || {};
  return {
    ...baseUser,
    ...saved,
    email: baseUser.email,
    role: baseUser.role,
  };
};

const signToken = (user) =>
  jwt.sign(
    {
      email: user.email,
      role: user.role,
      name: user.name || '',
      phone: user.phone || '',
    },
    SECRET,
    { expiresIn: '1d' }
  );

r.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    let u =
      process.env.DEMO_MODE !== 'false' &&
      demo.find((x) => x.email === email && x.password === password);
    if (!u) {
      const s = db.users.find((x) => x.email === email);
      if (s && s.hash && (await bcrypt.compare(password, s.hash))) u = s;
    }
    if (!u) return res.status(401).json({ message: 'Wrong email or password' });

    const baseUser = {
      email: u.email,
      role: u.role,
      name: u.name || '',
      phone: u.phone || '',
    };
    const user = mergeProfile(baseUser);
    const loginTime = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

    sendEmail({
      to: user.email,
      subject: 'StyleZora Sign-In Confirmation',
      type: 'LOGIN_ALERT',
      text: `Hello ${user.name || 'Member'}, a new sign-in to your StyleZora account was recorded on ${loginTime}.`,
      html: buildEmailHtml({
        eyebrow: 'SECURITY ALERT',
        title: 'New Sign-In to Your Account',
        subtitle: `Hello ${user.name || user.email},`,
        bodyText: `Your StyleZora account was just signed in on <b>${loginTime} IST</b>. You can now manage your bookings, wishlist, and luxury rentals.`,
      }),
    }).catch(() => {});

    res.json({ user, token: signToken(user) });
  } catch (e) {
    next(e);
  }
});

r.get('/smtp-status', async (req, res) => {
  const status = await verifySmtpConnection();
  res.status(status.ok ? 200 : status.status || 503).json(status);
});

r.post('/send-signup-otp', otpRateLimiter, async (req, res, next) => {
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const email = String(req.body?.email || '').trim().toLowerCase();
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(0, 10);
  try {
    if (!name || !EMAIL_REGEX.test(email) || phone.length !== 10) {
      return res.status(400).json({ message: 'Provide valid name, email, and 10-digit mobile number' });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'Account with this email already exists' });
    }

    const code = issueOtpRecord(email, 'signup', 10 * 60 * 1000);
    const mailRes = await sendEmail({
      to: email,
      subject: `${code} is your StyleZora Account Verification OTP`,
      text: `Hello ${name}, use OTP ${code} to verify your email and create your StyleZora account. Valid for 10 minutes.`,
      html: buildSignupOtpEmail({ name, code, expiresMinutes: 10 }),
    });

    res.json({
      message: `Verification OTP sent to ${email}`,
      mode: mailRes.mode,
      expiresInSeconds: 600,
      cooldownSeconds: 45,
    });
  } catch (e) {
    if (e?.status === 429) {
      return res.status(429).json({ message: e.message, retryAfterSeconds: e.retryAfterSeconds });
    }
    rollbackOtpRecord(email, 'signup');
    const smtpErr = classifySmtpError(e);
    if (smtpErr.status !== 500) {
      return res.status(smtpErr.status).json({ message: smtpErr.message, code: smtpErr.code });
    }
    next(e);
  }
});

r.post('/register', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(0, 10);
    const password = String(req.body?.password || '');
    const code = String(req.body?.code || '').trim();
    if (!name || !EMAIL_REGEX.test(email) || password.length < 6) {
      return res.status(400).json({ message: 'Provide valid name, email, and 6+ char password' });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'Account with this email already exists' });
    }

    const check = verifyOtpRecord(email, 'signup', code);
    if (!check.ok) {
      return res.status(check.status).json({ message: check.message });
    }

    const hash = await bcrypt.hash(password, 10);
    const record = { email, name, phone, role: 'customer', hash, verified: true, createdAt: new Date().toISOString() };
    db.users.push(record);
    save();

    sendEmail({
      to: email,
      subject: 'Welcome to StyleZora Privé — Use STYLE20',
      text: `Welcome ${name}! Your StyleZora account is ready. Enjoy 20% off your first rental with code STYLE20.`,
      html: buildEmailHtml({
        eyebrow: 'WELCOME TO STYLEZORA',
        title: `Welcome, ${name}!`,
        subtitle: 'Your StyleZora Privé account is verified and active.',
        code: 'STYLE20',
        codeLabel: 'WELCOME OFFER CODE',
        bodyText: 'Use the welcome code above for 20% off your first luxury rental with zero security deposit.',
      }),
    }).catch(() => {});

    const user = { email, role: 'customer', name, phone };
    res.status(201).json({ user, token: signToken(user) });
  } catch (e) {
    next(e);
  }
});

// Send verification OTP for Vendor / Delivery Partner registration
r.post('/partner-send-otp', otpRateLimiter, async (req, res, next) => {
  const role = req.body?.role === 'delivery' ? 'delivery' : req.body?.role === 'vendor' ? 'vendor' : '';
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const businessName = String(req.body?.businessName || '').trim().slice(0, 100);
  const email = String(req.body?.email || '').trim().toLowerCase();
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(0, 10);

  try {
    if (!role) {
      return res.status(400).json({ message: 'Partner role must be vendor or delivery' });
    }
    if (!name || !EMAIL_REGEX.test(email) || phone.length !== 10) {
      return res.status(400).json({ message: 'Provide valid name, email, and 10-digit mobile number' });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'An account with this email already exists' });
    }

    const code = issueOtpRecord(email, 'partner', 10 * 60 * 1000);
    const mailRes = await sendEmail({
      to: email,
      subject: `${code} is your StyleZora Partner Verification OTP`,
      text: `Hello ${name}, use OTP ${code} to verify your ${role} partner email. Valid for 10 minutes.`,
      html: buildPartnerVerificationEmail({ name, role, businessName, code, expiresMinutes: 10 }),
    });

    res.json({
      message: `Partner verification OTP sent to ${email}`,
      mode: mailRes.mode,
      expiresInSeconds: 600,
      cooldownSeconds: 45,
    });
  } catch (e) {
    if (e?.status === 429) {
      return res.status(429).json({ message: e.message, retryAfterSeconds: e.retryAfterSeconds });
    }
    rollbackOtpRecord(email, 'partner');
    const smtpErr = classifySmtpError(e);
    if (smtpErr.status !== 500) {
      return res.status(smtpErr.status).json({ message: smtpErr.message, code: smtpErr.code });
    }
    next(e);
  }
});

// Partner Registration (Vendor / Boutique or Delivery Partner)
r.post('/partner-register', async (req, res, next) => {
  try {
    const role = req.body?.role === 'delivery' ? 'delivery' : req.body?.role === 'vendor' ? 'vendor' : '';
    if (!role) {
      return res.status(400).json({ message: 'Partner role must be vendor or delivery' });
    }
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(0, 10);
    const city = String(req.body?.city || 'New Delhi').trim().slice(0, 80);
    const businessName = String(req.body?.businessName || '').trim().slice(0, 100);
    const password = String(req.body?.password || '');
    const code = String(req.body?.code || '').trim();

    if (!name || !EMAIL_REGEX.test(email) || phone.length !== 10 || password.length < 6) {
      return res.status(400).json({
        message: 'Provide valid name, email, 10-digit mobile number, and 6+ char password',
      });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'An account with this email already exists' });
    }
    if (code) {
      const check = verifyOtpRecord(email, 'partner', code);
      if (!check.ok) {
        return res.status(check.status).json({ message: check.message });
      }
    }

    const hash = await bcrypt.hash(password, 10);
    const displayName = role === 'vendor' && businessName ? businessName : name;
    const record = {
      id: Date.now(),
      name: displayName,
      email,
      phone,
      city,
      role,
      hash,
      createdAt: new Date().toISOString(),
    };
    db.users.push(record);

    if (!db.profiles || typeof db.profiles !== 'object') db.profiles = {};
    db.profiles[email] = {
      name: displayName,
      email,
      phone,
      city,
      bio: role === 'vendor' ? `${displayName} · StyleZora Boutique Partner` : 'StyleZora Express Delivery Partner',
      avatar: '',
      avatarTone: role === 'vendor' ? 'gold' : 'emerald',
    };

    if (role === 'vendor') {
      if (!Array.isArray(db.vendors)) db.vendors = [];
      db.vendors.unshift({
        id: 'VND-' + Math.floor(200 + Math.random() * 799),
        name: displayName,
        city,
        outfits: 0,
        rating: 5.0,
        status: 'Approved',
      });
    }

    logAudit({ email, role }, 'PARTNER_REGISTERED', displayName, `${role} in ${city}`);
    save();

    const user = mergeProfile({ email, role, name: displayName, phone });
    res.status(201).json({ user, token: signToken(user) });
  } catch (e) {
    next(e);
  }
});

// Send 6-digit OTP to email for passwordless login
r.post('/send-otp', otpRateLimiter, async (req, res, next) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  try {
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    const code = issueOtpRecord(email, 'login', 10 * 60 * 1000);
    const mailRes = await sendEmail({
      to: email,
      subject: `${code} is your StyleZora Login OTP`,
      text: `Use OTP ${code} to sign in to StyleZora. Valid for 10 minutes.`,
      html: buildLoginOtpEmail({ email, code, expiresMinutes: 10 }),
    });

    res.json({
      message: `6-digit OTP sent to ${email}`,
      mode: mailRes.mode,
      expiresInSeconds: 600,
      cooldownSeconds: 45,
    });
  } catch (e) {
    if (e?.status === 429) {
      return res.status(429).json({ message: e.message, retryAfterSeconds: e.retryAfterSeconds });
    }
    rollbackOtpRecord(email, 'login');
    const smtpErr = classifySmtpError(e);
    if (smtpErr.status !== 500) {
      return res.status(smtpErr.status).json({ message: smtpErr.message, code: smtpErr.code });
    }
    next(e);
  }
});

// Verify OTP and sign in
r.post('/verify-otp', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).json({ message: 'Enter a valid email address' });
  }
  const check = verifyOtpRecord(email, 'login', code);
  if (!check.ok) {
    return res.status(check.status).json({ message: check.message });
  }

  let u = db.users.find((x) => x.email === email);
  if (!u) {
    u = {
      id: Date.now(),
      name: email.split('@')[0],
      email,
      phone: '',
      role: 'customer',
      verified: true,
      createdAt: new Date().toISOString(),
    };
    db.users.push(u);
  } else {
    u.verified = true;
  }
  save();

  const user = mergeProfile({
    email: u.email,
    role: u.role || 'customer',
    name: u.name || '',
    phone: u.phone || '',
  });
  res.json({ user, token: signToken(user) });
});

// Forgot password: send 6-digit reset code to email
r.post('/forgot-password', otpRateLimiter, async (req, res, next) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  try {
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    const code = issueOtpRecord(email, 'reset', 15 * 60 * 1000);
    const mailRes = await sendEmail({
      to: email,
      subject: `${code} — StyleZora Password Reset Code`,
      text: `Use reset code ${code} to set a new password for your StyleZora account. Valid for 15 minutes.`,
      html: buildPasswordResetEmail({ email, code, expiresMinutes: 15 }),
    });

    res.json({
      message: `Password reset code sent to ${email}`,
      mode: mailRes.mode,
      expiresInSeconds: 900,
      cooldownSeconds: 45,
    });
  } catch (e) {
    if (e?.status === 429) {
      return res.status(429).json({ message: e.message, retryAfterSeconds: e.retryAfterSeconds });
    }
    rollbackOtpRecord(email, 'reset');
    const smtpErr = classifySmtpError(e);
    if (smtpErr.status !== 500) {
      return res.status(smtpErr.status).json({ message: smtpErr.message, code: smtpErr.code });
    }
    next(e);
  }
});

// Reset password with 6-digit code
r.post('/reset-password', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters' });
    }
    const check = verifyOtpRecord(email, 'reset', code);
    if (!check.ok) {
      return res.status(check.status).json({ message: check.message });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    let u = db.users.find((x) => x.email === email);
    if (u) {
      u.hash = hash;
    } else {
      u = {
        id: Date.now(),
        name: email.split('@')[0],
        email,
        phone: '',
        role: 'customer',
        hash,
        createdAt: new Date().toISOString(),
      };
      db.users.push(u);
    }
    save();

    sendEmail({
      to: email,
      subject: 'Your StyleZora Password Was Updated',
      type: 'PASSWORD_CHANGED',
      text: `The password for ${email} was successfully updated.`,
      html: buildEmailHtml({
        eyebrow: 'ACCOUNT SECURITY',
        title: 'Password Updated Successfully',
        subtitle: `Hello ${u.name || email},`,
        bodyText: 'Your StyleZora account password has been changed. You can now sign in with your new password.',
      }),
    }).catch(() => {});

    res.json({ message: 'Password updated! You can now sign in.' });
  } catch (e) {
    next(e);
  }
});

r.get('/profile', auth, (req, res) => {
  const user = mergeProfile({
    email: req.user.email,
    role: req.user.role,
    name: req.user.name || '',
    phone: req.user.phone || '',
  });
  res.json({ user });
});

r.put('/profile', auth, (req, res) => {
  const email = req.user.email;
  const { name, phone, city, bio, avatar, avatarTone, bankAccount, ifsc, upiId, gstin, autoConfirm, expressDispatch, boutiqueZeroDeposit, pickupAddress, storeTimings, socialHandle, onDuty, vehicleInfo, deliveryZones } = req.body || {};
  if (!db.profiles || typeof db.profiles !== 'object') db.profiles = {};

  const existing = db.profiles[email] || {};
  const updatedProfile = {
    ...existing,
    email,
    name: name !== undefined ? String(name).trim().slice(0, 100) : existing.name || req.user.name || '',
    phone: phone !== undefined ? String(phone).trim().slice(0, 20) : existing.phone || req.user.phone || '',
    city: city !== undefined ? String(city).trim().slice(0, 80) : existing.city || '',
    bio: bio !== undefined ? String(bio).trim().slice(0, 240) : existing.bio || '',
    avatar: avatar !== undefined ? String(avatar) : existing.avatar || '',
    avatarTone: avatarTone !== undefined ? String(avatarTone) : existing.avatarTone || 'obsidian',
    bankAccount: bankAccount !== undefined ? String(bankAccount).trim().slice(0, 40) : existing.bankAccount || '',
    ifsc: ifsc !== undefined ? String(ifsc).trim().toUpperCase().slice(0, 20) : existing.ifsc || '',
    upiId: upiId !== undefined ? String(upiId).trim().slice(0, 80) : existing.upiId || '',
    gstin: gstin !== undefined ? String(gstin).trim().toUpperCase().slice(0, 20) : existing.gstin || '',
    pickupAddress: pickupAddress !== undefined ? String(pickupAddress).trim().slice(0, 200) : existing.pickupAddress || '',
    storeTimings: storeTimings !== undefined ? String(storeTimings).trim().slice(0, 80) : existing.storeTimings || '',
    socialHandle: socialHandle !== undefined ? String(socialHandle).trim().slice(0, 100) : existing.socialHandle || '',
    onDuty: onDuty !== undefined ? Boolean(onDuty) : existing.onDuty !== undefined ? Boolean(existing.onDuty) : true,
    vehicleInfo: vehicleInfo !== undefined ? String(vehicleInfo).trim().slice(0, 80) : existing.vehicleInfo || '',
    deliveryZones: deliveryZones !== undefined ? String(deliveryZones).trim().slice(0, 140) : existing.deliveryZones || '',
    autoConfirm: autoConfirm !== undefined ? Boolean(autoConfirm) : Boolean(existing.autoConfirm),
    expressDispatch: expressDispatch !== undefined ? Boolean(expressDispatch) : existing.expressDispatch !== undefined ? Boolean(existing.expressDispatch) : true,
    boutiqueZeroDeposit: boutiqueZeroDeposit !== undefined ? Boolean(boutiqueZeroDeposit) : existing.boutiqueZeroDeposit !== undefined ? Boolean(existing.boutiqueZeroDeposit) : true,
    updatedAt: new Date().toISOString(),
  };

  db.profiles[email] = updatedProfile;

  const userRecord = (db.users || []).find((u) => u.email === email);
  if (userRecord) {
    if (updatedProfile.name) userRecord.name = updatedProfile.name;
    if (updatedProfile.phone) userRecord.phone = updatedProfile.phone;
    if (updatedProfile.city) userRecord.city = updatedProfile.city;
  }

  logAudit(req.user, 'PROFILE_UPDATED', email, updatedProfile.name || 'Profile updated');
  save();

  res.json({
    user: {
      ...updatedProfile,
      role: req.user.role,
    },
  });
});

// Change Password (Authenticated Staff / Customer)
r.post('/change-password', auth, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ message: 'Current password and new password (6+ chars) required' });
    }
    const user = (db.users || []).find((u) => u.email === req.user.email);
    if (!user) return res.status(404).json({ message: 'Account not found' });
    const storedHash = user.hash || user.passwordHash;
    const match = storedHash ? await bcrypt.compare(String(currentPassword), storedHash) : false;
    if (!match) return res.status(401).json({ message: 'Current password is incorrect' });

    user.hash = await bcrypt.hash(String(newPassword), 10);
    user.passwordHash = user.hash;
    logAudit(req.user, 'PASSWORD_CHANGED', req.user.email, 'Password updated via portal');
    save();
    res.json({ ok: true, message: 'Password updated securely!' });
  } catch (e) {
    next(e);
  }
});

export default r;
