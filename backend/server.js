/* ============================================================
   PRIMEBUNDLE — server.js
   Main Express application entry point
   ============================================================ */

'use strict';

const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
dns.setServers(['8.8.8.8','1.1.1.1','8.8.4.4']);

require('dotenv').config();

const express      = require('express');
const mongoose     = require('mongoose');
const cookieParser = require('cookie-parser');
const cors         = require('cors');
const path         = require('path');
const morgan       = require('morgan');
const rateLimit    = require('express-rate-limit');

const app  = express();
const PORT = process.env.PORT || 5000;

/* ============================================================
   SECURITY HEADERS (applied before all routes)
   ============================================================ */
app.use(function (req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://api.paystack.co;"
  );
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  next();
});

/* ============================================================
   CORS — allows same-origin requests regardless of port
   ============================================================ */
app.use(cors({
  origin: function (origin, callback) {
    // No origin = same-origin request (browser on same host) — always allow
    if (!origin) return callback(null, true);
    var allowed = [
      'http://localhost:' + PORT,
      'http://127.0.0.1:' + PORT,
      process.env.FRONTEND_URL
    ].filter(Boolean);
    if (allowed.indexOf(origin) !== -1) return callback(null, true);
    callback(new Error('Not allowed by CORS: ' + origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
}));

/* ============================================================
   BODY PARSER
   Note: Webhook route uses raw body — must be set up BEFORE
   express.json() for that specific route.
   ============================================================ */

// Paystack webhook needs raw body for HMAC verification
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

// All other routes use JSON
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

/* ============================================================
   LOGGING (dev only)
   ============================================================ */
if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

/* ============================================================
   GLOBAL RATE LIMITERS
   ============================================================ */

// General API rate limit
app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,   // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please slow down.' }
}));

// Strict rate limit for OTP endpoints
app.use('/api/tracking/', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, message: 'Too many tracking requests. Please try again later.' }
}));

// Strict rate limit for admin login
app.use('/api/admin/auth/login', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many login attempts. Please try again later.' }
}));

// Rate limit for order creation
app.use('/api/orders', rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many order requests. Please slow down.' }
}));

/* ============================================================
   ROUTES
   ============================================================ */
app.use('/api/orders',   require('./routes/orders'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/tracking', require('./routes/tracking'));
app.use('/api/admin',    require('./routes/admin'));
app.use('/api/chat', function(req, res, next) {
  console.log('CHAT ROUTE HIT:', req.method, req.path);
  next();
});
app.use('/api/chat',     require('./routes/chat'));

/* ============================================================
   SERVE UPLOADED FILES
   ============================================================ */
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

/* ============================================================
   SERVE STATIC FRONTEND
   ============================================================ */
const frontendPath = path.join(__dirname, '..'); // one level up from /backend
app.use(express.static(frontendPath));

// Customer routes → index.html
app.get('/', function (req, res) {
  res.sendFile(path.join(frontendPath, 'index.html'));
});

// Admin routes → admin/login.html or admin/dashboard.html
app.get('/admin', function (req, res) {
  res.sendFile(path.join(frontendPath, 'admin', 'login.html'));
});
app.get('/admin/*', function (req, res) {
  res.sendFile(path.join(frontendPath, 'admin', req.params[0] + '.html'), function (err) {
    if (err) res.sendFile(path.join(frontendPath, 'admin', 'login.html'));
  });
});

// 404 for unknown routes
app.use(function (req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, message: 'API endpoint not found.' });
  }
  res.status(404).sendFile(path.join(frontendPath, '404.html'));
});

/* ============================================================
   GLOBAL ERROR HANDLER
   ============================================================ */
app.use(function (err, req, res, next) {
  console.error('[ERROR]', err.message);
  const status = err.status || 500;
  res.status(status).json({
    success: false,
    message: process.env.NODE_ENV === 'production' ? 'An unexpected error occurred.' : err.message
  });
});

/* ============================================================
   DATABASE CONNECTION + SERVER START
   ============================================================ */
async function start() {
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000
    });
    console.log('✅ MongoDB connected');

    // Ensure owner account exists
    await require('./services/setupOwner')();

    app.listen(PORT, function () {
      console.log('🚀 Primebundle server running on http://localhost:' + PORT);
      console.log('   Customer site: http://localhost:' + PORT + '/');
      console.log('   Admin portal:  http://localhost:' + PORT + '/admin/login.html');
    });

  } catch (err) {
    console.error('❌ Failed to start server:', err.message);
    process.exit(1);
  }
}

start();
