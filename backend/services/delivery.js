/* ============================================================
   PRIMEBUNDLE — services/delivery.js
   Handles idempotent data bundle delivery via provisioning API
   ============================================================ */

'use strict';

const { Order, DeliveryAttempt, AuditLog } = require('../models');

const MAX_DELIVERY_ATTEMPTS = 3;

/* ============================================================
   deliverBundle — idempotent delivery
   Called after payment confirmed (webhook) or admin retry.
   ============================================================ */
async function deliverBundle(order) {
  if (!order) throw new Error('Order is required.');

  const orderId = order.orderId || order._id;

  // Count existing delivery attempts
  const attemptCount = await DeliveryAttempt.countDocuments({ orderId });

  if (attemptCount >= MAX_DELIVERY_ATTEMPTS) {
    console.log('[DELIVERY] Max attempts reached for order:', orderId);
    await Order.updateOne({ orderId }, { status: 'failed' });
    return;
  }

  // Build idempotency key — ensures same order cannot deliver twice
  const attemptNumber    = attemptCount + 1;
  const idempotencyKey   = orderId + '-attempt-' + attemptNumber;

  // Check if this exact attempt already ran (double-click / duplicate webhook protection)
  const existingAttempt = await DeliveryAttempt.findOne({ idempotencyKey });
  if (existingAttempt && existingAttempt.status === 'success') {
    console.log('[DELIVERY] Already delivered (idempotent):', idempotencyKey);
    return;
  }

  // Create delivery attempt record
  const attempt = await DeliveryAttempt.create({
    orderId,
    attemptNumber,
    idempotencyKey,
    status: 'pending',
    requestPayload: {
      network:     order.network,
      phone:       order.phone,
      bundleId:    order.bundleId,
      referenceId: orderId
    }
  });

  const startTime = Date.now();

  try {
    // Update order to delivering
    await Order.updateOne({ orderId }, { status: 'delivering' });

    // Call provisioning API
    const response = await callProvisioningAPI({
      network:     order.network,
      phone:       order.phone,
      bundleId:    order.bundleId,
      referenceId: orderId
    });

    const latencyMs = Date.now() - startTime;

    if (response.success) {
      // Mark attempt as success
      await DeliveryAttempt.updateOne({ idempotencyKey }, {
        status:       'success',
        responseCode: response.code || 200,
        responseBody: response.data,
        providerRef:  response.providerRef,
        latencyMs
      });

      // Update order
      await Order.updateOne({ orderId }, { status: 'delivered', deliveredAt: new Date() });

      await AuditLog.create({
        action:     'DELIVERY_SUCCESS',
        actor:      'system',
        targetType: 'Order',
        targetId:   orderId,
        details:    { attemptNumber, latencyMs, providerRef: response.providerRef }
      });

      console.log('[DELIVERY] Success for order:', orderId, 'in', latencyMs + 'ms');

    } else {
      throw new Error(response.message || 'Provisioning API returned failure.');
    }

  } catch (err) {
    const latencyMs = Date.now() - startTime;

    await DeliveryAttempt.updateOne({ idempotencyKey }, {
      status:       'failed',
      responseCode: err.status || 500,
      errorMessage: err.message,
      latencyMs
    });

    await AuditLog.create({
      action:     'DELIVERY_FAILED',
      actor:      'system',
      targetType: 'Order',
      targetId:   orderId,
      details:    { attemptNumber, error: err.message, latencyMs }
    });

    // If we've hit max attempts, mark order failed
    const totalAttempts = await DeliveryAttempt.countDocuments({ orderId });
    if (totalAttempts >= MAX_DELIVERY_ATTEMPTS) {
      await Order.updateOne({ orderId }, { status: 'failed' });
      console.error('[DELIVERY] Order marked failed after', totalAttempts, 'attempts:', orderId);
    } else {
      // Revert to paid for next retry
      await Order.updateOne({ orderId }, { status: 'paid' });
      console.error('[DELIVERY] Attempt', attemptNumber, 'failed for order:', orderId, '-', err.message);
    }
  }
}

/* ============================================================
   PROVISIONING API CALL
   Replace the mock below with your actual data provider API
   ============================================================ */
async function callProvisioningAPI(payload) {
  const apiUrl = process.env.DELIVERY_API_URL;
  const apiKey = process.env.DELIVERY_API_KEY;

  if (!apiUrl || !apiKey) {
    // Dev fallback — simulate success
    if (process.env.NODE_ENV !== 'production') {
      console.log('[DELIVERY DEV] Simulating delivery for:', payload.phone, payload.bundleId);
      await new Promise(function (r) { setTimeout(r, 500); });
      return { success: true, providerRef: 'MOCK-' + Date.now(), code: 200 };
    }
    throw new Error('Delivery API not configured.');
  }

  const response = await fetch(apiUrl + '/deliver', {
    method: 'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': 'Bearer ' + apiKey
    },
    body: JSON.stringify({
      network:     payload.network,
      phone:       payload.phone,
      bundleId:    payload.bundleId,
      referenceId: payload.referenceId
    })
  });

  const data = await response.json();

  return {
    success:     response.ok && data.success,
    code:        response.status,
    data,
    providerRef: data.reference || data.id || null,
    message:     data.message || null
  };
}

module.exports = { deliverBundle };
