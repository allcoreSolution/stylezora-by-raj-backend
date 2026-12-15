import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db, save, logAudit } from '../data/store.js';
import { SECRET } from '../config/secret.js';
import { auth } from '../middleware/auth.js';
import { buildEmailHtml, sendEmail } from '../services/email.js';

const r = Router();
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

r.post('/send-signup-otp', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(0, 10);
    if (!name || !/^\S+@\S+\.\S+$/.test(email) || phone.length !== 10) {
      return res.status(400).json({ message: 'Provide valid name, email, and 10-digit mobile number' });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'Account with this email already exists' });
    }
    const code = String(crypto.randomInt(100000, 999999));
    if (!db.otps || typeof db.otps !== 'object') db.otps = {};
    db.otps[email] = {
      code,
      purpose: 'signup',
      expiresAt: Date.now() + 10 * 60 * 1000,
    };
    save();

    const mailRes = await sendEmail({
      to: email,
      subject: `${code} is your StyleZora Account Verification OTP`,
      type: 'OTP_SIGNUP',
      code,
      text: `Hello ${name}, use OTP ${code} to verify your email and create your StyleZora account.`,
      html: buildEmailHtml({
        eyebrow: 'EMAIL VERIFICATION',
        title: 'Verify Your Email Address',
        subtitle: `Hello ${name},`,
        code,
        bodyText: 'Enter this 6-digit OTP on the Create Account page to set your password and complete registration. Valid for 10 minutes.',
      }),
    });

    res.json({
      message: `Verification OTP sent to ${email}`,
      mode: mailRes.mode,
    });
  } catch (e) {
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
    if (!name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 6) {
      return res.status(400).json({ message: 'Provide valid name, email, and 6+ char password' });
    }
    const entry = db.otps?.[email];
    if (!entry || entry.purpose !== 'signup' || entry.code !== code || Date.now() > entry.expiresAt) {
      return res.status(400).json({ message: 'Invalid or expired email verification OTP' });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'Account with this email already exists' });
    }
    delete db.otps[email];
    const hash = await bcrypt.hash(password, 10);
    const record = { email, name, phone, role: 'customer', hash, verified: true, createdAt: new Date().toISOString() };
    db.users.push(record);
    save();

    sendEmail({
      to: email,
      subject: 'Welcome to StyleZora Privé — Use STYLE20',
      type: 'WELCOME',
      code: 'STYLE20',
      text: `Welcome ${name}! Your StyleZora account is ready. Enjoy 20% off your first rental with code STYLE20.`,
      html: buildEmailHtml({
        eyebrow: 'WELCOME TO STYLEZORA',
        title: `Welcome, ${name}!`,
        subtitle: 'Your StyleZora Privé account is active.',
        code: 'STYLE20',
        bodyText: 'Use the welcome code above for 20% off your first luxury rental with zero security deposit.',
      }),
    }).catch(() => {});

    const user = { email, role: 'customer', name, phone };
    res.status(201).json({ user, token: signToken(user) });
  } catch (e) {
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

    if (!name || !/^\S+@\S+\.\S+$/.test(email) || phone.length !== 10 || password.length < 6) {
      return res.status(400).json({
        message: 'Provide valid name, email, 10-digit mobile number, and 6+ char password',
      });
    }
    if (db.users.some((x) => x.email === email)) {
      return res.status(409).json({ message: 'An account with this email already exists' });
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
r.post('/send-otp', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    const code = String(crypto.randomInt(100000, 999999));
    if (!db.otps || typeof db.otps !== 'object') db.otps = {};
    db.otps[email] = {
      code,
      purpose: 'login',
      expiresAt: Date.now() + 10 * 60 * 1000,
    };
    save();

    const mailRes = await sendEmail({
      to: email,
      subject: `${code} is your StyleZora Login OTP`,
      type: 'OTP_LOGIN',
      code,
      text: `Use OTP ${code} to sign in to StyleZora. Valid for 10 minutes.`,
      html: buildEmailHtml({
        eyebrow: 'ONE-TIME LOGIN CODE',
        title: 'Your StyleZora Sign-In OTP',
        subtitle: `Login request for ${email}`,
        code,
        bodyText: 'Enter this 6-digit verification code on the login page. It expires in 10 minutes.',
      }),
    });

    res.json({
      message: `6-digit OTP sent to ${email}`,
      mode: mailRes.mode,
    });
  } catch (e) {
    next(e);
  }
});

// Verify OTP and sign in
r.post('/verify-otp', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const entry = db.otps?.[email];
  if (!entry || entry.purpose !== 'login' || entry.code !== code || Date.now() > entry.expiresAt) {
    return res.status(400).json({ message: 'Invalid or expired OTP code' });
  }
  delete db.otps[email];

  let u = db.users.find((x) => x.email === email);
  if (!u) {
    u = {
      id: Date.now(),
      name: email.split('@')[0],
      email,
      phone: '',
      role: 'customer',
      createdAt: new Date().toISOString(),
    };
    db.users.push(u);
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
r.post('/forgot-password', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    const code = String(crypto.randomInt(100000, 999999));
    if (!db.otps || typeof db.otps !== 'object') db.otps = {};
    db.otps[email] = {
      code,
      purpose: 'reset',
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
    save();

    const mailRes = await sendEmail({
      to: email,
      subject: `${code} — StyleZora Password Reset Code`,
      type: 'PASSWORD_RESET',
      code,
      text: `Use reset code ${code} to set a new password for your StyleZora account. Valid for 15 minutes.`,
      html: buildEmailHtml({
        eyebrow: 'PASSWORD RESET',
        title: 'Reset Your Password',
        subtitle: `Password reset requested for ${email}`,
        code,
        bodyText: 'Enter this 6-digit code along with your new password on the StyleZora login page. Valid for 15 minutes.',
      }),
    });

    res.json({
      message: `Password reset code sent to ${email}`,
      mode: mailRes.mode,
    });
  } catch (e) {
    next(e);
  }
});

// Reset password with 6-digit code
r.post('/reset-password', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters' });
    }
    const entry = db.otps?.[email];
    if (!entry || entry.purpose !== 'reset' || entry.code !== code || Date.now() > entry.expiresAt) {
      return res.status(400).json({ message: 'Invalid or expired reset code' });
    }
    delete db.otps[email];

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
  const { name, phone, city, bio, avatar, avatarTone, bankAccount, ifsc, upiId, gstin, autoConfirm, expressDispatch, boutiqueZeroDeposit } = req.body || {};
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
    const match = await bcrypt.compare(String(currentPassword), user.passwordHash);
    if (!match) return res.status(401).json({ message: 'Current password is incorrect' });

    user.passwordHash = await bcrypt.hash(String(newPassword), 10);
    logAudit(req.user, 'PASSWORD_CHANGED', req.user.email, 'Password updated via portal');
    save();
    res.json({ ok: true, message: 'Password updated securely!' });
  } catch (e) {
    next(e);
  }
});

export default r;
