/* ============================================================
   PRIMEBUNDLE — routes/orders.js
   POST /api/orders — create order
   POST /api/payments/initialize — init Paystack
   ============================================================ */

'use strict';

const express = require('express');
const router  = express.Router();
const { v4: uuidv4 } = require('uuid');
const { Order, AuditLog } = require('../models');

// Bundle catalog — 1 GB = GHS 4.10, no expiry
const BUNDLES = {
  mtn: [
    { id: 'mtn-1gb', label: '1GB', price: 4.10 },
    { id: 'mtn-2gb', label: '2GB', price: 8.20 },
    { id: 'mtn-3gb', label: '3GB', price: 12.30 },
    { id: 'mtn-4gb', label: '4GB', price: 16.40 },
    { id: 'mtn-5gb', label: '5GB', price: 20.50 },
    { id: 'mtn-6gb', label: '6GB', price: 24.60 },
    { id: 'mtn-7gb', label: '7GB', price: 28.70 },
    { id: 'mtn-8gb', label: '8GB', price: 32.80 },
    { id: 'mtn-9gb', label: '9GB', price: 36.90 },
    { id: 'mtn-10gb', label: '10GB', price: 41.00 },
    { id: 'mtn-11gb', label: '11GB', price: 45.10 },
    { id: 'mtn-12gb', label: '12GB', price: 49.20 },
    { id: 'mtn-13gb', label: '13GB', price: 53.30 },
    { id: 'mtn-14gb', label: '14GB', price: 57.40 },
    { id: 'mtn-15gb', label: '15GB', price: 61.50 },
    { id: 'mtn-16gb', label: '16GB', price: 65.60 },
    { id: 'mtn-17gb', label: '17GB', price: 69.70 },
    { id: 'mtn-18gb', label: '18GB', price: 73.80 },
    { id: 'mtn-19gb', label: '19GB', price: 77.90 },
    { id: 'mtn-20gb', label: '20GB', price: 82.00 },
    { id: 'mtn-30gb', label: '30GB', price: 123.00 },
    { id: 'mtn-50gb', label: '50GB', price: 205.00 },
    { id: 'mtn-70gb', label: '70GB', price: 287.00 },
    { id: 'mtn-85gb', label: '85GB', price: 348.50 },
    { id: 'mtn-100gb', label: '100GB', price: 410.00 },
  ],
  telecel: [
    { id: 'tel-1gb', label: '1GB', price: 4.10 },
    { id: 'tel-2gb', label: '2GB', price: 8.20 },
    { id: 'tel-3gb', label: '3GB', price: 12.30 },
    { id: 'tel-4gb', label: '4GB', price: 16.40 },
    { id: 'tel-5gb', label: '5GB', price: 20.50 },
    { id: 'tel-6gb', label: '6GB', price: 24.60 },
    { id: 'tel-7gb', label: '7GB', price: 28.70 },
    { id: 'tel-8gb', label: '8GB', price: 32.80 },
    { id: 'tel-9gb', label: '9GB', price: 36.90 },
    { id: 'tel-10gb', label: '10GB', price: 41.00 },
    { id: 'tel-11gb', label: '11GB', price: 45.10 },
    { id: 'tel-12gb', label: '12GB', price: 49.20 },
    { id: 'tel-13gb', label: '13GB', price: 53.30 },
    { id: 'tel-14gb', label: '14GB', price: 57.40 },
    { id: 'tel-15gb', label: '15GB', price: 61.50 },
    { id: 'tel-16gb', label: '16GB', price: 65.60 },
    { id: 'tel-17gb', label: '17GB', price: 69.70 },
    { id: 'tel-18gb', label: '18GB', price: 73.80 },
    { id: 'tel-19gb', label: '19GB', price: 77.90 },
    { id: 'tel-20gb', label: '20GB', price: 82.00 },
    { id: 'tel-30gb', label: '30GB', price: 123.00 },
    { id: 'tel-50gb', label: '50GB', price: 205.00 },
    { id: 'tel-70gb', label: '70GB', price: 287.00 },
    { id: 'tel-85gb', label: '85GB', price: 348.50 },
    { id: 'tel-100gb', label: '100GB', price: 410.00 },
  ],
  airteltigo: [
    { id: 'at-1gb', label: '1GB', price: 4.10 },
    { id: 'at-2gb', label: '2GB', price: 8.20 },
    { id: 'at-3gb', label: '3GB', price: 12.30 },
    { id: 'at-4gb', label: '4GB', price: 16.40 },
    { id: 'at-5gb', label: '5GB', price: 20.50 },
    { id: 'at-6gb', label: '6GB', price: 24.60 },
    { id: 'at-7gb', label: '7GB', price: 28.70 },
    { id: 'at-8gb', label: '8GB', price: 32.80 },
    { id: 'at-9gb', label: '9GB', price: 36.90 },
    { id: 'at-10gb', label: '10GB', price: 41.00 },
    { id: 'at-11gb', label: '11GB', price: 45.10 },
    { id: 'at-12gb', label: '12GB', price: 49.20 },
    { id: 'at-13gb', label: '13GB', price: 53.30 },
    { id: 'at-14gb', label: '14GB', price: 57.40 },
    { id: 'at-15gb', label: '15GB', price: 61.50 },
    { id: 'at-16gb', label: '16GB', price: 65.60 },
    { id: 'at-17gb', label: '17GB', price: 69.70 },
    { id: 'at-18gb', label: '18GB', price: 73.80 },
    { id: 'at-19gb', label: '19GB', price: 77.90 },
    { id: 'at-20gb', label: '20GB', price: 82.00 },
    { id: 'at-30gb', label: '30GB', price: 123.00 },
    { id: 'at-50gb', label: '50GB', price: 205.00 },
    { id: 'at-70gb', label: '70GB', price: 287.00 },
    { id: 'at-85gb', label: '85GB', price: 348.50 },
    { id: 'at-100gb', label: '100GB', price: 410.00 },
  ]
};
function maskPhone(phone) {
  if (!phone) return '—';
  const s = String(phone);
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-3);
}

function generateOrderId() {
  const ts  = Date.now().toString(36).toUpperCase();
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  return 'PB-' + ts + '-' + rnd;
}

// POST /api/orders
router.post('/', async function (req, res) {
  try {
    const { network, bundleId, phone } = req.body;

    // Validate network
    if (!BUNDLES[network]) {
      return res.status(400).json({ success: false, message: 'Invalid network.' });
    }

    // Validate bundle
    const bundle = BUNDLES[network].find(function (b) { return b.id === bundleId; });
    if (!bundle) {
      return res.status(400).json({ success: false, message: 'Invalid bundle.' });
    }

    // Validate phone (Ghana: 10 digits starting with 0)
    const cleanPhone = String(phone).replace(/\s/g, '');
    if (!/^0[0-9]{9}$/.test(cleanPhone)) {
      return res.status(400).json({ success: false, message: 'Invalid phone number.' });
    }

    // Create order
    const orderId = generateOrderId();
    const order = await Order.create({
      orderId,
      phone:       cleanPhone,
      network,
      bundleId,
      bundleLabel: bundle.label,
      amount:      bundle.price,
      status:      'pending'
    });

    // Log order creation
    await AuditLog.create({
      action:     'ORDER_CREATED',
      actor:      'customer',
      targetType: 'Order',
      targetId:   orderId,
      details:    { network, bundleId, amount: bundle.price },
      ipAddress:  req.ip
    });

    res.status(201).json({
      success:     true,
      orderId:     order.orderId,
      phone:       order.phone,
      maskedPhone: maskPhone(order.phone),
      bundleLabel: order.bundleLabel,
      amount:      order.amount
    });

  } catch (err) {
    console.error('[ORDER CREATE]', err.message);
    res.status(500).json({ success: false, message: 'Could not create order. Please try again.' });
  }
});

module.exports = router;
