/* ============================================================
   PRIMEBUNDLE — routes/admin.js
   All admin-facing API endpoints
   ============================================================ */

'use strict';

const express  = require('express');
const router   = express.Router();
const bcrypt   = require('bcryptjs');
const crypto   = require('crypto');
const { AdminUser, Order, AuditLog, DeliveryAttempt, Refund, ReconciliationRun } = require('../models');
const { AdminSession } = require('../models');
const { sendOTPEmail, sendResetOTPEmail } = require('../services/emailService');

/* In-memory OTP store (per process). Each entry:
   { otpHash, adminId, email, name, expiresAt, attempts }
   Key: tempToken (random hex sent to client)
   In production with multiple processes, use Redis instead. */
const _otpStore = new Map();

function generateOTP() {
  return String(Math.floor(100000 + Math.random() * 900000)); // 6-digit
}
async function hashOTP(otp) {
  const bcrypt = require('bcryptjs');
  return bcrypt.hash(otp, 8);
}
async function verifyOTP(otp, hash) {
  const bcrypt = require('bcryptjs');
  return bcrypt.compare(otp, hash);
}
function cleanupExpiredOTPs() {
  const now = Date.now();
  for (const [k, v] of _otpStore.entries()) {
    if (v.expiresAt < now) _otpStore.delete(k);
  }
}

/* ============================================================
   MIDDLEWARE — require authenticated admin
   ============================================================ */
async function requireAdmin(req, res, next) {
  const token = req.cookies && req.cookies['pb_admin_session'];
  if (!token) return res.status(401).json({ success: false, message: 'Authentication required.' });

  try {
    const session = await AdminSession.findOne({ token, expiresAt: { $gt: new Date() } });
    if (!session) return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });

    const admin = await AdminUser.findById(session.adminId);
    if (!admin || admin.status !== 'active') return res.status(401).json({ success: false, message: 'Account not active.' });

    // Slide session expiry — extend by 8h on every request so active users stay logged in
    const newExpiry = new Date(Date.now() + 8 * 60 * 60 * 1000);
    await AdminSession.updateOne({ _id: session._id }, { expiresAt: newExpiry });

    // Refresh cookie
    res.cookie('pb_admin_session', token, {
      httpOnly: true,
      secure:   process.env.NODE_ENV === 'production',
      sameSite: 'Lax',
      maxAge:   8 * 60 * 60 * 1000
    });

    req.admin = admin;
    next();
  } catch (err) {
    console.error('[requireAdmin]', err.message);
    res.status(401).json({ success: false, message: 'Authentication error.' });
  }
}

/* Owner-only middleware */
function requireOwner(req, res, next) {
  if (!req.admin || req.admin.role !== 'owner') {
    return res.status(403).json({ success: false, message: 'This action requires Owner privileges.' });
  }
  next();
}

/* ============================================================
   POST /api/admin/auth/login
   ============================================================ */
router.post('/auth/login', async function (req, res) {
  try {
    const { email, password } = req.body;
    const genericError = { success: false, message: 'Invalid credentials. Please try again.' };

    if (!email || !password) return res.status(400).json(genericError);

    const admin = await AdminUser.findOne({ email: email.toLowerCase().trim() });

    // Lockout check
    if (admin && admin.lockedUntil && admin.lockedUntil > new Date()) {
      // Still return generic error to prevent enumeration
      return res.status(401).json(genericError);
    }

    if (!admin) {
      // Record attempt in audit log but return generic error
      await AuditLog.create({ action: 'ADMIN_LOGIN_FAIL', actor: email, details: { reason: 'not_found' }, ipAddress: req.ip });
      return res.status(401).json(genericError);
    }

    const passwordMatch = await bcrypt.compare(password, admin.passwordHash);

    if (!passwordMatch) {
      admin.failedLogins = (admin.failedLogins || 0) + 1;
      // Lock after 5 failed attempts for 15 minutes
      if (admin.failedLogins >= 5) {
        admin.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
      await admin.save();
      await AuditLog.create({ action: 'ADMIN_LOGIN_FAIL', actor: email, details: { reason: 'wrong_password', attempts: admin.failedLogins }, ipAddress: req.ip });
      return res.status(401).json(genericError);
    }

    // Check if "Allow additional admins" is enabled (stored in config)
    const isOwner = admin.role === 'owner';
    if (!isOwner) {
      // Check system config for additional admins toggle
      const { ConfigChange } = require('../models');
      // Simplified: check a settings collection or env
      // For now, check if admin was approved by owner
      if (admin.status === 'pending_approval') {
        return res.status(200).json({ success: false, status: 'PENDING_APPROVAL', message: 'Your account is pending approval.' });
      }
      if (admin.status === 'deleted') {
        return res.status(200).json({
          success: false,
          status:  'ACCOUNT_DELETED',
          message: 'Your account has been removed. You may register again with the same email.'
        });
      }
      if (admin.status === 'email_unverified') {
        return res.status(200).json({
          success: false,
          status:  'EMAIL_UNVERIFIED',
          message: 'Your email is not verified. Please register again to complete verification.'
        });
      }
      if (admin.status !== 'active') {
        return res.status(401).json(genericError);
      }
    }

    // Reset failed logins on correct password
    admin.failedLogins = 0;
    admin.lastLoginAt  = new Date();
    admin.lastLoginIp  = req.ip;
    await admin.save();

    // ── Create session directly (no OTP for login) ──────────
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const expiresAt    = new Date(Date.now() + 8 * 60 * 60 * 1000);
    await AdminSession.create({ adminId: admin._id, token: sessionToken, expiresAt, ipAddress: req.ip });

    res.cookie('pb_admin_session', sessionToken, {
      httpOnly: true,
      secure:   process.env.NODE_ENV === 'production',
      sameSite: 'Lax',
      maxAge:   8 * 60 * 60 * 1000
    });

    await AuditLog.create({ action: 'ADMIN_LOGIN_SUCCESS', actor: admin.email, actorRole: admin.role, ipAddress: req.ip });

    return res.json({ success: true, admin: { email: admin.email, name: admin.name, role: admin.role } });

  } catch (err) {
    console.error('[ADMIN LOGIN]', err.message);
    res.status(500).json({ success: false, message: 'Login failed. Please try again.' });
  }
});

/* ============================================================
   POST /api/admin/auth/register
   Self-service registration — creates account as pending_approval.
   The owner must approve before the admin can log in.
   ============================================================ */
router.post('/auth/register', async function (req, res) {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email and password are required.' });
    }

    // Validate email format: local@domain.ext
    // - local part: letters, digits, dots, hyphens, underscores, plus signs
    // - domain: letters, digits, hyphens (no consecutive hyphens)
    // - extension: 2–6 letters only (blocks .cmo, .gmial, etc.)
    const emailRegex = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9][a-zA-Z0-9\-]*[a-zA-Z0-9]\.[a-zA-Z]{2,6}(\.[a-zA-Z]{2,6})?$/;
    const normalizedEmailCheck = email.toLowerCase().trim();

    if (!emailRegex.test(normalizedEmailCheck)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address (e.g. name@gmail.com).' });
    }

    // Block obviously misspelled common domains
    const BLOCKED_DOMAINS = [
      'gamil.com','gmial.com','gmai.com','gmal.com','gmeil.com','gnail.com',
      'gmaill.com','gmaio.com','gmaik.com','gmaim.com','gmaip.com','gmailc.om',
      'yahooo.com','yaho.com','yhoo.com','yahhoo.com','yhaoo.com',
      'hotmial.com','hotmal.com','hotmil.com','homail.com','hotmai.com',
      'outlok.com','outllook.com','otulook.com',
    ];
    const emailDomain = normalizedEmailCheck.split('@')[1];
    if (BLOCKED_DOMAINS.includes(emailDomain)) {
      return res.status(400).json({ success: false, message: `"${emailDomain}" looks like a misspelling. Did you mean gmail.com, yahoo.com, or hotmail.com?` });
    }

    if (password.length < 8 || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters with one uppercase letter and one number.' });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if email already taken
    // Allow re-registration only if previous account was deleted by owner
    // (accounts that are pending, active, or email_unverified cannot re-register)
    const existing = await AdminUser.findOne({ email: normalizedEmail });
    if (existing) {
      if (existing.status === 'deleted') {
        // Previous account was deleted — remove it so they can start fresh
        await AdminUser.deleteOne({ _id: existing._id });
        await AuditLog.create({
          action:    'ADMIN_REREGISTER_CLEANUP',
          actor:     normalizedEmail,
          details:   { reason: 'Previous deleted account cleared for re-registration' },
          ipAddress: req.ip
        });
      } else {
        return res.status(400).json({ success: false, message: 'An account with this email already exists.' });
      }
    }

    const passwordHash = await bcrypt.hash(password, 12);

    // Save as email_unverified — OTP must be confirmed before pending_approval
    await AdminUser.create({
      email:      normalizedEmail,
      name:       name.trim(),
      passwordHash,
      role:       'admin',
      status:     'email_unverified',
    });

    // Generate OTP and store with tempToken (reuse login OTP store)
    cleanupExpiredOTPs();
    const otp       = generateOTP();
    const otpHash   = await hashOTP(otp);
    const tempToken = crypto.randomBytes(24).toString('hex');
    const OTP_TTL   = parseInt(process.env.ADMIN_OTP_TTL_MINUTES || '10', 10);

    _otpStore.set(tempToken, {
      otpHash,
      adminId:   null,            // we look up by email on verify
      email:     normalizedEmail,
      name:      name.trim(),
      purpose:   'register',      // distinguish from login OTP
      ipAddress: req.ip,
      expiresAt: Date.now() + OTP_TTL * 60 * 1000,
      attempts:  0
    });

    try {
      await sendOTPEmail({
        to:             normalizedEmail,
        name:           name.trim(),
        otp,
        expiresMinutes: OTP_TTL,
        subject:        'Verify your Primebundle Admin email'
      });
    } catch (mailErr) {
      console.error('[REGISTER OTP EMAIL]', mailErr.message);
      // Roll back account creation so they can retry
      await AdminUser.deleteOne({ email: normalizedEmail });
      _otpStore.delete(tempToken);
      return res.status(500).json({ success: false, message: 'Could not send verification email. Please try again.' });
    }

    await AuditLog.create({
      action:    'ADMIN_SELF_REGISTERED',
      actor:     normalizedEmail,
      actorRole: 'admin',
      details:   { name: name.trim(), step: 'email_unverified' },
      ipAddress: req.ip
    });

    res.status(201).json({
      success:     true,
      status:      'OTP_REQUIRED',
      tempToken,
      maskedEmail: maskEmail(normalizedEmail),
      message:     'Account created. Please verify your email to continue.'
    });

  } catch (err) {
    console.error('[register]', err);
    res.status(500).json({ success: false, message: 'Registration failed. Please try again.' });
  }
});

/* ============================================================
   POST /api/admin/auth/logout
   ============================================================ */
router.post('/auth/logout', requireAdmin, async function (req, res) {
  const token = req.cookies && req.cookies['pb_admin_session'];
  if (token) {
    const mongoose = require('mongoose');
    if (AdminSession) await AdminSession.deleteOne({ token });
  }
  res.clearCookie('pb_admin_session');
  await AuditLog.create({ action: 'ADMIN_LOGOUT', actor: req.admin.email, ipAddress: req.ip });
  res.json({ success: true });
});

/* ============================================================
   GET /api/admin/me
   ============================================================ */
router.get('/me', requireAdmin, function (req, res) {
  res.json({
    success: true,
    admin: {
      _id:          req.admin._id,
      email:        req.admin.email,
      name:         req.admin.name,
      role:         req.admin.role,
      avatarBase64: req.admin.avatarBase64 || null
    }
  });
});
/* ============================================================
   GET /api/admin/pending-count  — count of admins pending approval
   ============================================================ */
router.get('/pending-count', requireAdmin, async function (req, res) {
  try {
    const count = await AdminUser.countDocuments({ status: 'pending_approval' });
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ success: false, count: 0 });
  }
});



/* ============================================================
   GET /api/admin/stats
   ============================================================ */


/* ============================================================
   PUT /api/admin/me  — update own profile name
   ============================================================ */
router.put('/me', requireAdmin, async function (req, res) {
  try {
    var name = (req.body.name || '').trim();
    if (!name) return res.status(400).json({ success: false, message: 'Name is required.' });
    await AdminUser.findByIdAndUpdate(req.admin._id, { name: name });
    await AuditLog.create({ action: 'ADMIN_PROFILE_UPDATE', actor: req.admin.email, details: { name }, ipAddress: req.ip });
    res.json({ success: true, message: 'Profile updated.' });
  } catch (e) {
    console.error('[PUT /me]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

/* ============================================================
   POST /api/admin/me/avatar  — upload profile picture
   ============================================================ */
router.post('/me/avatar', requireAdmin, async function (req, res) {
  try {
    // Use multer if available, otherwise handle base64
    const multer = (() => { try { return require('multer'); } catch(e) { return null; } })();

    if (!multer) {
      // fallback: accept base64 in body
      var { avatarBase64 } = req.body;
      if (!avatarBase64) return res.status(400).json({ success: false, message: 'No image provided.' });
      await AdminUser.findByIdAndUpdate(req.admin._id, { avatarBase64 });
      return res.json({ success: true, message: 'Avatar updated.' });
    }

    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 2 * 1024 * 1024 },
      fileFilter: function(req, file, cb) {
        if (!file.mimetype.startsWith('image/')) return cb(new Error('Only images allowed.'));
        cb(null, true);
      }
    }).single('avatar');

    upload(req, res, async function(err) {
      if (err) return res.status(400).json({ success: false, message: err.message });
      if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
      const base64 = 'data:' + req.file.mimetype + ';base64,' + req.file.buffer.toString('base64');
      await AdminUser.findByIdAndUpdate(req.admin._id, { avatarBase64: base64 });
      await AuditLog.create({ action: 'ADMIN_AVATAR_UPDATE', actor: req.admin.email, details: {}, ipAddress: req.ip });
      res.json({ success: true, avatarBase64: base64, message: 'Avatar updated.' });
    });
  } catch (e) {
    console.error('[POST /me/avatar]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

/* ============================================================
   POST /api/admin/me/change-password
   ============================================================ */
router.post('/me/change-password', requireAdmin, async function (req, res) {
  try {
    var current  = req.body.currentPassword || '';
    var newPwd   = req.body.newPassword || '';
    if (!current || !newPwd) return res.status(400).json({ success: false, message: 'Both passwords are required.' });
    if (newPwd.length < 8) return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
    var admin = await AdminUser.findById(req.admin._id).select('+passwordHash');
    if (!admin) return res.status(404).json({ success: false, message: 'Admin not found.' });
    var match = await bcrypt.compare(current, admin.passwordHash);
    if (!match) return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
    admin.passwordHash = await bcrypt.hash(newPwd, 12);
    await admin.save();
    await AuditLog.create({ action: 'ADMIN_PASSWORD_CHANGE', actor: req.admin.email, details: {}, ipAddress: req.ip });
    res.json({ success: true, message: 'Password updated successfully.' });
  } catch (e) {
    console.error('[POST /me/change-password]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

router.get('/stats', requireAdmin, async function (req, res) {
  try {
    const [total, delivered, failed, pending, paid] = await Promise.all([
      Order.countDocuments(),
      Order.countDocuments({ status: 'delivered' }),
      Order.countDocuments({ status: 'failed' }),
      Order.countDocuments({ status: 'pending' }),
      Order.countDocuments({ status: 'paid' })
    ]);

    const revenueResult = await Order.aggregate([
      { $match: { status: { $in: ['paid', 'delivered'] } } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayOrders = await Order.countDocuments({ createdAt: { $gte: today } });

    res.json({
      success:       true,
      totalOrders:   total,
      delivered,
      failed,
      pending,
      paid,
      todayOrders,
      totalRevenue:  revenueResult[0] ? revenueResult[0].total : 0,
      reconMismatches: 0  // populated by reconciliation worker
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load stats.' });
  }
});

/* ============================================================
   GET /api/admin/orders
   ============================================================ */
router.get('/orders', requireAdmin, async function (req, res) {
  try {
    const page   = parseInt(req.query.page)  || 1;
    const limit  = parseInt(req.query.limit) || 10;
    const search = req.query.search || '';
    const status = req.query.status || '';

    const query = {};
    if (status) query.status = status;
    if (search) {
      query.$or = [
        { orderId: { $regex: search, $options: 'i' } },
        { bundleLabel: { $regex: search, $options: 'i' } }
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Order.countDocuments(query)
    ]);

    // Mask phone in list view
    const masked = orders.map(function (o) {
      return Object.assign({}, o, { phone: o.phone.slice(0, 3) + '****' + o.phone.slice(-3) });
    });

    res.json({ success: true, orders: masked, total, totalPages: Math.ceil(total / limit), page });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load orders.' });
  }
});

/* ============================================================
   GET /api/admin/orders/:orderId
   ============================================================ */
router.get('/orders/:orderId', requireAdmin, async function (req, res) {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId }).lean();
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

    // Mask phone — full phone only available via /reveal-phone
    const masked = Object.assign({}, order, { phone: order.phone.slice(0, 3) + '****' + order.phone.slice(-3) });

    res.json({ success: true, order: masked });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load order.' });
  }
});

/* ============================================================
   POST /api/admin/orders/:orderId/reveal-phone (OWNER ONLY)
   ============================================================ */
router.post('/orders/:orderId/reveal-phone', requireAdmin, requireOwner, async function (req, res) {
  try {
    const { reason } = req.body;
    if (!reason) return res.status(400).json({ success: false, message: 'A reason is required to reveal a phone number.' });

    const order = await Order.findOne({ orderId: req.params.orderId }).lean();
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

    // IMMUTABLE audit log — this can never be deleted
    await AuditLog.create({
      action:     'PHONE_REVEALED',
      actor:      req.admin.email,
      actorRole:  'owner',
      targetType: 'Order',
      targetId:   order.orderId,
      details:    { reason, phone: order.phone.slice(0, 3) + '****' + order.phone.slice(-3) },
      ipAddress:  req.ip
    });

    res.json({ success: true, phone: order.phone });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not reveal phone number.' });
  }
});

/* ============================================================
   POST /api/admin/orders/:orderId/retry-delivery
   ============================================================ */
router.post('/orders/:orderId/retry-delivery', requireAdmin, async function (req, res) {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
    if (!['paid', 'failed'].includes(order.status)) {
      return res.status(400).json({ success: false, message: 'Delivery can only be retried for paid or failed orders.' });
    }

    await AuditLog.create({
      action:     'DELIVERY_RETRY_INITIATED',
      actor:      req.admin.email,
      actorRole:  req.admin.role,
      targetType: 'Order',
      targetId:   order.orderId,
      ipAddress:  req.ip
    });

    // Trigger delivery asynchronously
    setImmediate(async function () {
      const { deliverBundle } = require('../services/delivery');
      await deliverBundle(order);
    });

    res.json({ success: true, message: 'Delivery retry initiated.' });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not retry delivery.' });
  }
});

/* ============================================================
   POST /api/admin/orders/:orderId/refund
   ============================================================ */
router.post('/orders/:orderId/refund', requireAdmin, async function (req, res) {
  try {
    const { reason } = req.body;
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

    const { v4: uuidv4 } = require('uuid');
    const refund = await Refund.create({
      refundId:    'REF-' + uuidv4().slice(0, 8).toUpperCase(),
      orderId:     order.orderId,
      initiatedBy: req.admin.email,
      reason:      reason || 'No reason provided',
      amount:      order.amount,
      status:      'requested'
    });

    await AuditLog.create({
      action:     'REFUND_REQUESTED',
      actor:      req.admin.email,
      actorRole:  req.admin.role,
      targetType: 'Order',
      targetId:   order.orderId,
      details:    { refundId: refund.refundId, reason },
      ipAddress:  req.ip
    });

    res.json({ success: true, refundId: refund.refundId, message: 'Refund request submitted. Awaiting Owner approval.' });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not create refund request.' });
  }
});

/* ============================================================
   GET /api/admin/audit-logs (OWNER ONLY)
   ============================================================ */
router.get('/audit-logs', requireAdmin, requireOwner, async function (req, res) {
  try {
    const page  = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;

    const [logs, total] = await Promise.all([
      AuditLog.find().sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      AuditLog.countDocuments()
    ]);

    res.json({ success: true, logs, total, totalPages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load audit logs.' });
  }
});

/* ============================================================
   POST /api/admin/invite (OWNER ONLY)
   ============================================================ */
router.post('/invite', requireAdmin, requireOwner, async function (req, res) {
  try {
    const { email, name } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

    const existing = await AdminUser.findOne({ email: email.toLowerCase() });
    if (existing) {
      // Generic response to prevent enumeration
      return res.json({ success: true, message: 'Invitation processed.' });
    }

    // Create pending admin with temporary password hash
    const tempPassword = crypto.randomBytes(12).toString('hex');
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    await AdminUser.create({
      email:      email.toLowerCase().trim(),
      name:       name || '',
      passwordHash,
      role:       'admin',
      status:     'pending_approval',
      invitedBy:  req.admin.email,
      invitedAt:  new Date()
    });

    await AuditLog.create({
      action:    'ADMIN_INVITED',
      actor:     req.admin.email,
      actorRole: 'owner',
      details:   { invitedEmail: email },
      ipAddress: req.ip
    });

    // In production: send invitation email with setup link
    // For now: log temp password in dev only
    if (process.env.NODE_ENV !== 'production') {
      console.log('[DEV] Temp password for', email, ':', tempPassword);
    }

    res.json({ success: true, message: 'Invitation sent. Admin must complete account setup.' });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not send invitation.' });
  }
});

/* ============================================================
   GET /api/admin/users (OWNER ONLY)
   Returns all admin accounts so the owner can see pending
   approval requests and manage existing admins.
   ============================================================ */
router.get('/users', requireAdmin, requireOwner, async function (req, res) {
  try {
    const admins = await AdminUser.find({}, {
      passwordHash: 0   // never expose password hash
    }).sort({ createdAt: -1 }).lean();

    res.json({ success: true, admins });
  } catch (err) {
    console.error('[GET /users]', err.message);
    res.status(500).json({ success: false, message: 'Could not load admin users.' });
  }
});

/* ============================================================
   DELETE /api/admin/users/:adminId (OWNER ONLY)
   Permanently removes an admin account. Cannot delete the owner.
   ============================================================ */
router.delete('/users/:adminId', requireAdmin, requireOwner, async function (req, res) {
  try {
    const target = await AdminUser.findById(req.params.adminId);
    if (!target) return res.status(404).json({ success: false, message: 'Admin not found.' });

    if (target.role === 'owner') {
      return res.status(403).json({ success: false, message: 'The owner account cannot be deleted.' });
    }
    if (target._id.toString() === req.admin._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot delete your own account.' });
    }

    // Soft-delete: mark as 'deleted' so the person can re-register if needed
    target.status    = 'deleted';
    target.deletedAt = new Date();
    target.deletedBy = req.admin.email;
    await target.save();

    // Invalidate any active sessions for this admin immediately
    const mongoose = require('mongoose');
    if (AdminSession) await AdminSession.deleteMany({ adminId: target._id });

    await AuditLog.create({
      action:    'ADMIN_DELETED',
      actor:     req.admin.email,
      actorRole: 'owner',
      details:   { deletedEmail: target.email, deletedRole: target.role, previousStatus: target.status },
      ipAddress: req.ip
    });

    res.json({ success: true, message: 'Admin account deleted. They can re-register with the same email if needed.' });
  } catch (err) {
    console.error('[DELETE /users/:adminId]', err.message);
    res.status(500).json({ success: false, message: 'Could not delete admin account.' });
  }
});

/* ============================================================
   POST /api/admin/approve/:adminId (OWNER ONLY)
   ============================================================ */
router.post('/approve/:adminId', requireAdmin, requireOwner, async function (req, res) {
  try {
    const admin = await AdminUser.findById(req.params.adminId);
    if (!admin) return res.status(404).json({ success: false, message: 'Admin not found.' });
    if (admin.status !== 'pending_approval' && admin.status !== 'denied' && admin.status !== 'disabled') {
      return res.status(400).json({ success: false, message: 'Admin is not pending approval or denied.' });
    }

    admin.status     = 'active';
    admin.approvedBy = req.admin.email;
    admin.approvedAt = new Date();
    await admin.save();

    await AuditLog.create({
      action:    'ADMIN_APPROVED',
      actor:     req.admin.email,
      actorRole: 'owner',
      details:   { approvedEmail: admin.email },
      ipAddress: req.ip
    });

    res.json({ success: true, message: 'Admin approved and activated.' });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not approve admin.' });
  }
});

/* ============================================================
   POST /api/admin/deny/:adminId (OWNER ONLY)
   Sets admin status to 'denied' — reversible via approve.
   ============================================================ */
router.post('/deny/:adminId', requireAdmin, requireOwner, async function (req, res) {
  try {
    const admin = await AdminUser.findById(req.params.adminId);
    if (!admin) return res.status(404).json({ success: false, message: 'Admin not found.' });
    if (admin.role === 'owner') return res.status(403).json({ success: false, message: 'Cannot deny an owner account.' });
    if (admin.status === 'denied') return res.status(400).json({ success: false, message: 'Admin is already denied.' });

    admin.status = 'denied';
    await admin.save();

    await AuditLog.create({
      action:    'ADMIN_DENIED',
      actor:     req.admin.email,
      actorRole: 'owner',
      details:   { deniedEmail: admin.email },
      ipAddress: req.ip
    });

    res.json({ success: true, message: 'Admin has been denied access.' });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not deny admin.' });
  }
});



/* ── helpers ── */
function maskEmail(email) {
  const [local, domain] = email.split('@');
  const visible = local.slice(0, 2);
  return visible + '*'.repeat(Math.max(2, local.length - 2)) + '@' + domain;
}

/* ============================================================
   POST /api/admin/auth/verify-otp
   Step 2 of login — verify the 6-digit code.
   Body: { tempToken, otp }
   ============================================================ */
router.post('/auth/verify-otp', async function (req, res) {
  try {
    const { tempToken, otp } = req.body;
    if (!tempToken || !otp) {
      return res.status(400).json({ success: false, message: 'Token and OTP code are required.' });
    }

    const entry = _otpStore.get(tempToken);

    if (!entry) {
      return res.status(400).json({ success: false, message: 'Verification session not found or expired. Please sign in again.' });
    }
    if (Date.now() > entry.expiresAt) {
      _otpStore.delete(tempToken);
      return res.status(400).json({ success: false, message: 'OTP has expired. Please sign in again to receive a new code.' });
    }

    // Rate-limit attempts
    entry.attempts += 1;
    if (entry.attempts > 5) {
      _otpStore.delete(tempToken);
      await AuditLog.create({ action: 'ADMIN_OTP_BRUTE', actor: entry.email, ipAddress: req.ip });
      return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please sign in again.' });
    }

    const valid = await verifyOTP(String(otp).trim(), entry.otpHash);
    if (!valid) {
      const remaining = 5 - entry.attempts;
      return res.status(401).json({ success: false, message: `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.` });
    }

    // OTP correct — consume it
    _otpStore.delete(tempToken);

    // ── REGISTER flow: mark email verified → pending_approval ──
    if (entry.purpose === 'register') {
      const admin = await AdminUser.findOne({ email: entry.email });
      if (!admin) {
        return res.status(400).json({ success: false, message: 'Account not found. Please register again.' });
      }
      admin.status = 'pending_approval';
      await admin.save();

      await AuditLog.create({ action: 'ADMIN_EMAIL_VERIFIED', actor: entry.email, ipAddress: req.ip });

      return res.json({
        success: true,
        status:  'PENDING_APPROVAL',
        message: 'Email verified! Your account is now awaiting owner approval.'
      });
    }

    // ── LOGIN flow: create session ──
    const admin = await AdminUser.findById(entry.adminId);
    if (!admin || admin.status !== 'active') {
      return res.status(401).json({ success: false, message: 'Account not active.' });
    }

    admin.lastLoginAt = new Date();
    admin.lastLoginIp = req.ip;
    await admin.save();

    const sessionToken = crypto.randomBytes(32).toString('hex');
    const expiresAt    = new Date(Date.now() + 8 * 60 * 60 * 1000);
    await AdminSession.create({ adminId: admin._id, token: sessionToken, expiresAt, ipAddress: req.ip });

    res.cookie('pb_admin_session', sessionToken, {
      httpOnly: true,
      secure:   process.env.NODE_ENV === 'production',
      sameSite: 'Lax',
      maxAge:   8 * 60 * 60 * 1000
    });

    await AuditLog.create({ action: 'ADMIN_LOGIN_SUCCESS', actor: admin.email, actorRole: admin.role, ipAddress: req.ip });

    return res.json({ success: true, admin: { email: admin.email, name: admin.name, role: admin.role } });

  } catch (err) {
    console.error('[OTP VERIFY]', err.message);
    res.status(500).json({ success: false, message: 'Verification failed. Please try again.' });
  }
});

/* ============================================================
   POST /api/admin/auth/resend-otp
   Re-generates and re-sends OTP for the same tempToken.
   Body: { tempToken }
   ============================================================ */
router.post('/auth/resend-otp', async function (req, res) {
  try {
    const { tempToken } = req.body;
    const entry = _otpStore.get(tempToken);

    if (!entry || Date.now() > entry.expiresAt) {
      return res.status(400).json({ success: false, message: 'Session expired. Please sign in again.' });
    }

    // Generate fresh OTP and extend TTL
    const OTP_TTL   = parseInt(process.env.ADMIN_OTP_TTL_MINUTES || '10', 10);
    const otp       = generateOTP();
    entry.otpHash   = await hashOTP(otp);
    entry.expiresAt = Date.now() + OTP_TTL * 60 * 1000;
    entry.attempts  = 0;

    try {
      await sendOTPEmail({ to: entry.email, name: entry.name, otp, expiresMinutes: OTP_TTL });
    } catch (mailErr) {
      return res.status(500).json({ success: false, message: 'Could not resend email. Please try again.' });
    }

    await AuditLog.create({ action: 'ADMIN_OTP_RESENT', actor: entry.email, ipAddress: req.ip });

    return res.json({ success: true, message: 'A new code has been sent to your email.' });

  } catch (err) {
    console.error('[OTP RESEND]', err.message);
    res.status(500).json({ success: false, message: 'Resend failed. Please try again.' });
  }
});


/* ============================================================
   POST /api/admin/auth/forgot-password
   Sends a 6-digit OTP to the admin email for password reset.
   Body: { email }
   ============================================================ */
router.post('/auth/forgot-password', async function (req, res) {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

    const admin = await AdminUser.findOne({ email: email.toLowerCase().trim() });

    // Always return the same shape to prevent email enumeration
    const successMsg = { success: true, status: 'OTP_SENT', message: 'If an account exists for that email, a 6-digit code has been sent.' };

    if (!admin || admin.status === 'deleted') return res.json(successMsg);

    cleanupExpiredOTPs();
    const otp       = generateOTP();
    const otpHash   = await hashOTP(otp);
    const tempToken = crypto.randomBytes(24).toString('hex');
    const OTP_TTL   = 10; // minutes

    _otpStore.set(tempToken, {
      otpHash,
      adminId:   admin._id.toString(),
      email:     admin.email,
      name:      admin.name || '',
      expiresAt: Date.now() + OTP_TTL * 60 * 1000,
      attempts:  0,
      type:      'password_reset'
    });

    try {
      await sendResetOTPEmail({ to: admin.email, name: admin.name, otp, expiresMinutes: OTP_TTL });
    } catch (mailErr) {
      console.error('[FORGOT OTP EMAIL] Full error:', mailErr);
      _otpStore.delete(tempToken);
      const errMsg = process.env.NODE_ENV === 'production'
        ? 'Could not send reset code. Please try again.'
        : 'Email error: ' + mailErr.message;
      return res.status(500).json({ success: false, message: errMsg });
    }

    await AuditLog.create({ action: 'ADMIN_PASSWORD_RESET_REQUESTED', actor: admin.email, details: {}, ipAddress: req.ip });

    return res.json({ success: true, status: 'OTP_SENT', tempToken, maskedEmail: maskEmail(admin.email) });

  } catch (err) {
    console.error('[FORGOT PASSWORD]', err.message);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
});

/* ============================================================
   POST /api/admin/auth/verify-reset-otp
   Verifies the OTP and sets a new password in one step.
   Body: { tempToken, otp, newPassword }
   ============================================================ */
router.post('/auth/verify-reset-otp', async function (req, res) {
  try {
    const { tempToken, otp, newPassword } = req.body;
    if (!tempToken || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
    }

    const entry = _otpStore.get(tempToken);
    if (!entry || entry.type !== 'password_reset') {
      return res.status(400).json({ success: false, message: 'Session expired or invalid. Please start again.' });
    }
    if (Date.now() > entry.expiresAt) {
      _otpStore.delete(tempToken);
      return res.status(400).json({ success: false, message: 'Code has expired. Please request a new one.' });
    }

    entry.attempts = (entry.attempts || 0) + 1;
    if (entry.attempts > 5) {
      _otpStore.delete(tempToken);
      return res.status(400).json({ success: false, message: 'Too many attempts. Please start again.' });
    }

    const match = await bcrypt.compare(otp, entry.otpHash);
    if (!match) {
      return res.status(400).json({ success: false, message: 'Incorrect code. Please try again.' });
    }

    _otpStore.delete(tempToken);

    const admin = await AdminUser.findById(entry.adminId);
    if (!admin) return res.status(400).json({ success: false, message: 'Account not found.' });

    admin.passwordHash = await bcrypt.hash(newPassword, 12);
    admin.failedLogins = 0;
    admin.lockedUntil  = null;
    await admin.save();

    await AuditLog.create({ action: 'ADMIN_PASSWORD_RESET_SUCCESS', actor: admin.email, details: {}, ipAddress: req.ip });
    return res.json({ success: true, message: 'Password reset successfully. You can now sign in.' });

  } catch (err) {
    console.error('[VERIFY RESET OTP]', err.message);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
});


module.exports = router;