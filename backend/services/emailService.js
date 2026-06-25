/* ============================================================
   PRIMEBUNDLE — services/emailService.js
   Sends transactional emails via Nodemailer.
   Supports: OTP emails for admin 2FA login.

   Setup: add these to your .env file:
     EMAIL_HOST=smtp.gmail.com
     EMAIL_PORT=587
     EMAIL_USER=your@gmail.com
     EMAIL_PASS=your_app_password   ← Gmail: use an App Password
     EMAIL_FROM="Primebundle Admin <your@gmail.com>"
   ============================================================ */

'use strict';

const nodemailer = require('nodemailer');

/* Lazy-initialised transporter — created once on first use */
let _transporter = null;

function getTransporter() {
  if (_transporter) return _transporter;

  const port   = parseInt(process.env.EMAIL_PORT || '587', 10);
  const secure = port === 465;

  console.log('[EMAIL] Initialising transporter:', {
    host:   process.env.EMAIL_HOST,
    port,
    secure,
    user:   process.env.EMAIL_USER,
    hasPass: !!process.env.EMAIL_PASS
  });

  _transporter = nodemailer.createTransport({
    host:   process.env.EMAIL_HOST || 'smtp.gmail.com',
    port,
    secure,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    },
    tls: { rejectUnauthorized: false }
  });

  return _transporter;
}

/* ── OTP email ─────────────────────────────────────────────── */
async function sendOTPEmail({ to, name, otp, expiresMinutes = 10 }) {
  const transporter = getTransporter();
  const fromAddress = process.env.EMAIL_FROM || `"Primebundle Admin" <${process.env.EMAIL_USER}>`;

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Your Login OTP</title>
<style>
  body{margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#1e293b}
  .wrap{max-width:480px;margin:40px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08)}
  .header{background:linear-gradient(135deg,#0f172a 0%,#134e4a 100%);padding:32px 32px 24px;text-align:center}
  .header-logo{color:#fff;font-size:22px;font-weight:800;letter-spacing:-.5px}
  .header-sub{color:rgba(255,255,255,.55);font-size:12px;margin-top:4px;text-transform:uppercase;letter-spacing:.08em}
  .body{padding:32px}
  .greeting{font-size:16px;color:#334155;margin-bottom:8px}
  .desc{font-size:14px;color:#64748b;line-height:1.6;margin-bottom:28px}
  .otp-block{text-align:center;background:#f8fafc;border:2px dashed #e2e8f0;border-radius:12px;padding:24px 16px;margin-bottom:28px}
  .otp-label{font-size:11px;text-transform:uppercase;letter-spacing:.1em;color:#94a3b8;font-weight:700;margin-bottom:12px}
  .otp-code{font-size:48px;font-weight:800;letter-spacing:12px;color:#0f172a;font-family:'Courier New',monospace;line-height:1}
  .otp-expiry{font-size:12px;color:#94a3b8;margin-top:12px}
  .warning{background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:12px 16px;font-size:13px;color:#92400e;margin-bottom:24px}
  .footer{border-top:1px solid #f1f5f9;padding:20px 32px;text-align:center;font-size:12px;color:#94a3b8}
  .footer a{color:#10b981;text-decoration:none}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div class="header-logo">PRIMEBUNDLE</div>
    <div class="header-sub">Admin Portal</div>
  </div>
  <div class="body">
    <div class="greeting">Hello${name ? ', ' + name : ''}!</div>
    <div class="desc">
      A sign-in attempt was made to your Primebundle admin account.
      Use the one-time code below to complete your login.
    </div>
    <div class="otp-block">
      <div class="otp-label">Your verification code</div>
      <div class="otp-code">${otp}</div>
      <div class="otp-expiry">Expires in ${expiresMinutes} minutes</div>
    </div>
    <div class="warning">
      ⚠️ <strong>Never share this code.</strong> Primebundle staff will never ask for it.
      If you did not request this, your password may be compromised — change it immediately.
    </div>
    <div style="font-size:13px;color:#64748b">
      This code is single-use and valid for one sign-in only.
      If it expires, simply return to the login page and sign in again to receive a new code.
    </div>
  </div>
  <div class="footer">
    &copy; ${new Date().getFullYear()} Primebundle &nbsp;·&nbsp;
    All login attempts are logged and monitored.<br/>
    <span style="font-size:11px;color:#cbd5e1">This email was sent to ${to}</span>
  </div>
</div>
</body>
</html>`;

  await transporter.sendMail({
    from:    fromAddress,
    to,
    subject: `${otp} — Your Primebundle Admin Login Code`,
    html,
    text: `Your Primebundle admin login code is: ${otp}\n\nIt expires in ${expiresMinutes} minutes.\nNever share this code with anyone.`
  });
}


/* ── Password reset OTP email ──────────────────────────────── */
async function sendResetOTPEmail({ to, name, otp, expiresMinutes = 10 }) {
  const transporter = getTransporter();
  const fromAddress = process.env.EMAIL_FROM || `"Primebundle Admin" <${process.env.EMAIL_USER}>`;

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Reset your password</title>
<style>
  body{margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#1e293b}
  .wrap{max-width:480px;margin:40px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08)}
  .header{background:linear-gradient(135deg,#0f172a 0%,#134e4a 100%);padding:32px 32px 24px;text-align:center}
  .header-logo{color:#fff;font-size:22px;font-weight:800;letter-spacing:-.5px}
  .header-sub{color:rgba(255,255,255,.55);font-size:12px;margin-top:4px;text-transform:uppercase;letter-spacing:.08em}
  .body{padding:32px}
  .greeting{font-size:16px;color:#334155;margin-bottom:8px}
  .desc{font-size:14px;color:#64748b;line-height:1.6;margin-bottom:28px}
  .otp-block{text-align:center;background:#f8fafc;border:2px dashed #e2e8f0;border-radius:12px;padding:24px 16px;margin-bottom:28px}
  .otp-label{font-size:11px;text-transform:uppercase;letter-spacing:.1em;color:#94a3b8;font-weight:700;margin-bottom:12px}
  .otp-code{font-size:48px;font-weight:800;letter-spacing:12px;color:#0f172a;font-family:'Courier New',monospace;line-height:1}
  .otp-expiry{font-size:12px;color:#94a3b8;margin-top:12px}
  .warning{background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:12px 16px;font-size:13px;color:#92400e;margin-bottom:24px}
  .footer{border-top:1px solid #f1f5f9;padding:20px 32px;text-align:center;font-size:12px;color:#94a3b8}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div class="header-logo">PRIMEBUNDLE</div>
    <div class="header-sub">Admin Portal</div>
  </div>
  <div class="body">
    <div class="greeting">Hello${name ? ', ' + name : ''}!</div>
    <div class="desc">
      We received a request to reset the password for your Primebundle admin account.
      Use the code below to set a new password. It expires in ${expiresMinutes} minutes.
    </div>
    <div class="otp-block">
      <div class="otp-label">Password reset code</div>
      <div class="otp-code">${otp}</div>
      <div class="otp-expiry">Expires in ${expiresMinutes} minutes</div>
    </div>
    <div class="warning">
      ⚠️ <strong>Did not request this?</strong> Ignore this email — your password will not change.
      If you are concerned, contact your system administrator immediately.
    </div>
  </div>
  <div class="footer">
    &copy; ${new Date().getFullYear()} Primebundle &nbsp;·&nbsp; This email was sent to ${to}
  </div>
</div>
</body>
</html>`;

  await transporter.sendMail({
    from:    fromAddress,
    to,
    subject: `${otp} — Reset your Primebundle admin password`,
    html,
    text: `Your Primebundle password reset code is: ${otp}

It expires in ${expiresMinutes} minutes.
If you did not request this, ignore this email.`
  });
}

module.exports = { sendOTPEmail, sendResetOTPEmail, sendEmail };

/* ── Generic email sender (used by chat/email centre) ─────── */
async function sendEmail({ to, subject, html, text }) {
  const transporter = getTransporter();
  const fromAddress = process.env.EMAIL_FROM || `"Primebundle" <${process.env.EMAIL_USER}>`;
  await transporter.sendMail({ from: fromAddress, to, subject, html, text });
}