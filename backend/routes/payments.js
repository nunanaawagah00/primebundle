/* ============================================================
   PRIMEBUNDLE — routes/payments.js
   POST /api/payments/initialize
   POST /api/payments/webhook
   ============================================================ */

'use strict';

const express  = require('express');
const router   = express.Router();
const crypto   = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { Order, PaystackTransaction, WebhookEvent, AuditLog } = require('../models');

// ---- Paystack API helper ----
async function paystackRequest(path, method, body) {
  const url = 'https://api.paystack.co' + path;
  const res = await fetch(url, {
    method: method || 'GET',
    headers: {
      'Authorization': 'Bearer ' + process.env.PAYSTACK_SECRET_KEY,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const err = await res.json().catch(function () { return {}; });
    throw new Error(err.message || 'Paystack API error');
  }
  return res.json();
}

/* ============================================================
   POST /api/payments/initialize
   Called after order is created; returns Paystack auth URL
   ============================================================ */
router.post('/initialize', async function (req, res) {
  try {
    const { orderId } = req.body;
    if (!orderId) return res.status(400).json({ success: false, message: 'Order ID is required.' });

    const order = await Order.findOne({ orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
    if (order.status !== 'pending') return res.status(400).json({ success: false, message: 'Order is no longer pending.' });

    // Initialize Paystack transaction
    const paystackRes = await paystackRequest('/transaction/initialize', 'POST', {
      amount:    Math.round(order.amount * 100),  // Paystack uses kobo/pesewas (1/100 of currency)
      reference: orderId + '-' + Date.now(),
      email:     order.phone.replace(/^0/, '') + '@primebundle.com', // Paystack requires email; generated from phone
      metadata:  { orderId: order.orderId, network: order.network, bundleId: order.bundleId },
      channels:  ['mobile_money', 'card']
    });

    if (!paystackRes.status) throw new Error('Paystack initialization failed.');

    // Save transaction reference
    await PaystackTransaction.create({
      orderId:   order.orderId,
      reference: paystackRes.data.reference,
      status:    'initialized',
      amount:    order.amount,
      rawData:   paystackRes.data
    });

    // Update order with reference
    await Order.updateOne({ orderId }, { paystackRef: paystackRes.data.reference });

    res.json({
      success:          true,
      authorizationUrl: paystackRes.data.authorization_url,
      reference:        paystackRes.data.reference
    });

  } catch (err) {
    console.error('[PAYMENT INIT]', err.message);
    res.status(500).json({ success: false, message: 'Could not initialize payment. Please try again.' });
  }
});

/* ============================================================
   POST /api/payments/webhook
   Called by Paystack when payment is confirmed.
   - Raw body required for HMAC verification
   - Must return 200 quickly; process async
   - Idempotent — same event must not process twice
   ============================================================ */
router.post('/webhook', async function (req, res) {
  // 1. Respond 200 immediately
  res.status(200).send('OK');

  // 2. Verify signature
  const signature = req.headers['x-paystack-signature'];
  const rawBody   = req.body;  // Buffer (express.raw used in server.js)

  const hash = crypto
    .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY || '')
    .update(rawBody)
    .digest('hex');

  const signatureValid = hash === signature;

  let payload;
  try {
    payload = JSON.parse(rawBody.toString());
  } catch (_) {
    console.error('[WEBHOOK] Could not parse payload');
    return;
  }

  const eventId = payload.data && payload.data.reference
    ? 'ps-' + payload.data.reference + '-' + (payload.event || 'unknown')
    : 'ps-' + Date.now() + '-' + Math.random();

  // 3. Check for duplicate event (idempotency)
  const existing = await WebhookEvent.findOne({ eventId }).lean();
  if (existing) {
    console.log('[WEBHOOK] Duplicate event ignored:', eventId);
    await WebhookEvent.updateOne({ eventId }, { processingStatus: 'duplicate' });
    return;
  }

  // 4. Save webhook record
  const webhookRecord = await WebhookEvent.create({
    eventId,
    event:            payload.event,
    signatureValid,
    rawBody:          rawBody.toString(),
    parsedPayload:    payload,
    processingStatus: signatureValid ? 'processing' : 'invalid_signature'
  });

  if (!signatureValid) {
    console.error('[WEBHOOK] Invalid signature — event ignored');
    return;
  }

  // 5. Process asynchronously
  setImmediate(async function () {
    try {
      if (payload.event === 'charge.success') {
        await handleChargeSuccess(payload.data);
      }

      await WebhookEvent.updateOne({ eventId }, { processingStatus: 'processed', processedAt: new Date() });

    } catch (err) {
      console.error('[WEBHOOK PROCESSING]', err.message);
      await WebhookEvent.updateOne({ eventId }, { processingStatus: 'error', processingError: err.message });
    }
  });
});

/* ============================================================
   HANDLE SUCCESSFUL CHARGE
   ============================================================ */
async function handleChargeSuccess(data) {
  const reference = data.reference;
  if (!reference) return;

  // Server-side verification (double-check with Paystack)
  const verified = await paystackRequest('/transaction/verify/' + reference);
  if (!verified.status || verified.data.status !== 'success') {
    console.error('[PAYMENT] Verification failed for ref:', reference);
    return;
  }

  // Find order
  const order = await Order.findOne({ paystackRef: reference });
  if (!order) {
    // Try matching by orderId in metadata
    const meta = data.metadata || {};
    if (meta.orderId) {
      const orderByMeta = await Order.findOne({ orderId: meta.orderId });
      if (!orderByMeta) { console.error('[PAYMENT] No order found for ref:', reference); return; }
      return processPaymentForOrder(orderByMeta, data, verified.data);
    }
    return;
  }

  // Idempotency — don't process same payment twice
  if (['paid', 'delivered'].includes(order.status)) {
    console.log('[PAYMENT] Order already paid:', order.orderId);
    return;
  }

  await processPaymentForOrder(order, data, verified.data);
}

async function processPaymentForOrder(order, webhookData, verifiedData) {
  // Update order status
  await Order.updateOne({ orderId: order.orderId }, { status: 'paid', paidAt: new Date() });

  // Update Paystack transaction record
  await PaystackTransaction.updateOne(
    { reference: webhookData.reference },
    { status: 'success', verifiedAt: new Date(), rawData: verifiedData },
    { upsert: true }
  );

  // Log payment
  await AuditLog.create({
    action:     'PAYMENT_CONFIRMED',
    actor:      'system',
    targetType: 'Order',
    targetId:   order.orderId,
    details:    { reference: webhookData.reference, amount: verifiedData.amount / 100 }
  });

  console.log('[PAYMENT] Confirmed for order:', order.orderId);

  // Delivery disabled for testing — no provider connected yet.
  // When you have a data provider, replace this comment with the delivery call.
  console.log('[DELIVERY] Skipped — no provider connected for order:', order.orderId);
}

module.exports = router;
