/* ============================================================
   PRIMEBUNDLE — routes/tracking.js
   POST /api/tracking/send-otp
   POST /api/tracking/verify-otp
   GET  /api/tracking/order (requires session cookie)
   ============================================================ */

'use strict';

const express  = require('express');
const router   = express.Router();
const bcrypt   = require('bcryptjs');
const crypto   = require('crypto');
const { Order, OTPChallenge, TrackingSession, SMSOutbox, AuditLog } = require('../models');

const OTP_EXPIRY_MS          = parseInt(process.env.OTP_EXPIRY_MINUTES || 5)  * 60 * 1000;
const RESEND_COOLDOWN_MS     = parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || 60) * 1000;
const MAX_RESENDS            = parseInt(process.env.OTP_MAX_RESENDS || 3);
const MAX_VERIFY_ATTEMPTS    = parseInt(process.env.OTP_MAX_VERIFY_ATTEMPTS || 5);
const LOCKOUT_MS             = parseInt(process.env.OTP_LOCKOUT_DURATION_MINUTES || 30) * 60 * 1000;
const SESSION_MS             = parseInt(process.env.TRACKING_SESSION_MINUTES || 15) * 60 * 1000;

function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-3);
}

function generateOtp() {
  // 6-digit cryptographically random OTP
  return String(crypto.randomInt(100000, 999999));
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

/* ============================================================
   POST /api/tracking/send-otp
   ============================================================ */
router.post('/send-otp', async function (req, res) {
  try {
    const { orderId, phone, resend } = req.body;

    if (!orderId || !phone) {
      return res.status(400).json({ success: false, message: 'Order ID and phone number are required.' });
    }

    const cleanPhone = String(phone).replace(/\s/g, '');

    // Find order — validate orderId + phone match
    const order = await Order.findOne({ orderId: orderId.toUpperCase().trim() });

    // Always return generic error if order not found (prevent enumeration)
    if (!order || order.phone !== cleanPhone) {
      return res.status(400).json({ success: false, message: 'Order not found. Please check your Order ID and phone number.' });
    }

    // Check for existing active challenge (for resend flow)
    const existingChallenge = await OTPChallenge.findOne({
      orderId: order.orderId,
      phone:   cleanPhone,
      verified: false,
      expiresAt: { $gt: new Date() }
    }).sort({ createdAt: -1 });

    if (resend && existingChallenge) {
      // Enforce resend cooldown
      const timeSinceCreated = Date.now() - existingChallenge.createdAt.getTime();
      if (timeSinceCreated < RESEND_COOLDOWN_MS) {
        const waitSeconds = Math.ceil((RESEND_COOLDOWN_MS - timeSinceCreated) / 1000);
        return res.status(429).json({ success: false, message: 'Please wait ' + waitSeconds + ' seconds before resending.' });
      }

      // Enforce max resends
      if (existingChallenge.resendCount >= MAX_RESENDS) {
        return res.status(429).json({ success: false, message: 'Maximum resend limit reached. Please try again later.' });
      }

      // Increment resend count on existing challenge
      existingChallenge.resendCount += 1;
    }

    // Check lockout
    if (existingChallenge && existingChallenge.lockedUntil && existingChallenge.lockedUntil > new Date()) {
      const mins = Math.ceil((existingChallenge.lockedUntil - Date.now()) / 60000);
      return res.status(429).json({ success: false, message: 'Account temporarily locked. Try again in ' + mins + ' minute(s).' });
    }

    // Generate OTP
    const otp     = generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);

    // Create new OTP challenge (or update existing for resend)
    if (resend && existingChallenge) {
      existingChallenge.otpHash   = otpHash;
      existingChallenge.expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);
      await existingChallenge.save();
    } else {
      await OTPChallenge.create({
        orderId:   order.orderId,
        phone:     cleanPhone,
        otpHash,
        expiresAt: new Date(Date.now() + OTP_EXPIRY_MS)
      });
    }

    // Queue SMS
    const smsMessage = 'Your Primebundle verification code is: ' + otp + '. Valid for 5 minutes. Do not share this code.';

    await SMSOutbox.create({
      to:      cleanPhone,
      message: smsMessage,
      type:    'otp',
      orderId: order.orderId,
      status:  'queued'
    });

    // Send SMS (fire and forget — queue handles retry in production)
    sendSMS(cleanPhone, smsMessage, order.orderId);

    // Log OTP send (never log the OTP itself)
    await AuditLog.create({
      action:     resend ? 'OTP_RESENT' : 'OTP_SENT',
      actor:      'system',
      targetType: 'Order',
      targetId:   order.orderId,
      ipAddress:  req.ip
    });

    res.json({
      success:     true,
      maskedPhone: maskPhone(cleanPhone),
      message:     'Verification code sent to ' + maskPhone(cleanPhone)
    });

  } catch (err) {
    console.error('[OTP SEND]', err.message);
    res.status(500).json({ success: false, message: 'Could not send verification code. Please try again.' });
  }
});

/* ============================================================
   POST /api/tracking/verify-otp
   ============================================================ */
router.post('/verify-otp', async function (req, res) {
  try {
    const { orderId, phone, otp } = req.body;

    if (!orderId || !phone || !otp) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    const cleanPhone = String(phone).replace(/\s/g, '');

    // Find most recent active challenge
    const challenge = await OTPChallenge.findOne({
      orderId:  orderId.toUpperCase().trim(),
      phone:    cleanPhone,
      verified: false,
      expiresAt:{ $gt: new Date() }
    }).sort({ createdAt: -1 });

    // Generic error for all failures
    const genericError = 'Invalid or expired verification code.';

    if (!challenge) {
      return res.status(400).json({ success: false, message: genericError });
    }

    // Check lockout
    if (challenge.lockedUntil && challenge.lockedUntil > new Date()) {
      const mins = Math.ceil((challenge.lockedUntil - Date.now()) / 60000);
      return res.status(429).json({ success: false, message: 'Too many failed attempts. Try again in ' + mins + ' minute(s).' });
    }

    // Verify OTP
    const isMatch = await bcrypt.compare(String(otp), challenge.otpHash);

    if (!isMatch) {
      challenge.verifyAttempts += 1;

      // Lock if max attempts reached
      if (challenge.verifyAttempts >= MAX_VERIFY_ATTEMPTS) {
        challenge.lockedUntil = new Date(Date.now() + LOCKOUT_MS);
      }

      await challenge.save();

      const remaining = MAX_VERIFY_ATTEMPTS - challenge.verifyAttempts;
      if (remaining <= 0) {
        return res.status(429).json({ success: false, message: 'Too many failed attempts. Please request a new code after 30 minutes.' });
      }

      return res.status(400).json({ success: false, message: genericError });
    }

    // ---- OTP CORRECT ----
    challenge.verified = true;
    await challenge.save();

    // Create tracking session
    const sessionToken = generateSessionToken();
    await TrackingSession.create({
      sessionToken,
      orderId:   orderId.toUpperCase().trim(),
      phone:     cleanPhone,
      expiresAt: new Date(Date.now() + SESSION_MS),
      ipAddress: req.ip
    });

    // Set httpOnly secure cookie
    res.cookie('pb_track_session', sessionToken, {
      httpOnly: true,
      secure:   process.env.NODE_ENV === 'production',
      sameSite: 'Strict',
      maxAge:   SESSION_MS
    });

    // Fetch order for response
    const order = await Order.findOne({ orderId: orderId.toUpperCase().trim() }).lean();

    // Log verification
    await AuditLog.create({
      action:     'OTP_VERIFIED',
      actor:      'customer',
      targetType: 'Order',
      targetId:   orderId,
      ipAddress:  req.ip
    });

    // Return order data with masked phone
    res.json({
      success: true,
      order: {
        orderId:     order.orderId,
        phone:       order.phone,          // will be masked by frontend
        network:     order.network,
        bundleLabel: order.bundleLabel,
        amount:      order.amount,
        status:      order.status,
        paystackRef: order.paystackRef,
        createdAt:   order.createdAt,
        paidAt:      order.paidAt,
        deliveredAt: order.deliveredAt
      }
    });

  } catch (err) {
    console.error('[OTP VERIFY]', err.message);
    res.status(500).json({ success: false, message: 'Verification failed. Please try again.' });
  }
});

/* ============================================================
   SMS SENDER (replace with your SMS provider)
   ============================================================ */
async function sendSMS(phone, message, orderId) {
  try {
    // Example using Arkesel (popular in Ghana)
    // Replace with your actual SMS provider API
    const payload = new URLSearchParams({
      action:  'send-sms',
      api_key: process.env.SMS_API_KEY || '',
      to:      phone,
      from:    process.env.SMS_SENDER_ID || 'Primebundle',
      sms:     message
    });

    const response = await fetch((process.env.SMS_API_URL || 'https://sms.arkesel.com/sms/api') + '?' + payload.toString());
    const data = await response.json();

    // Update SMS record
    await SMSOutbox.findOneAndUpdate(
      { to: phone, orderId, status: 'queued' },
      { status: data.code === 'ok' ? 'sent' : 'failed', sentAt: new Date(), providerRef: data.id, errorMsg: data.message },
      { sort: { createdAt: -1 } }
    );

  } catch (err) {
    console.error('[SMS SEND]', err.message);
    await SMSOutbox.findOneAndUpdate(
      { to: phone, orderId, status: 'queued' },
      { status: 'failed', errorMsg: err.message },
      { sort: { createdAt: -1 } }
    );
  }
}

module.exports = router;
