# PRIMEBUNDLE — Setup & Deployment Guide

## Project Structure

```
primebundle/
├── index.html              ← Home page
├── 404.html                ← Error page
├── pages/
│   ├── buy.html            ← Buy data bundles
│   ├── track.html          ← Track order (OTP flow)
│   ├── faq.html            ← FAQs
│   ├── support.html        ← Contact support
│   ├── terms.html          ← Terms of Service
│   ├── privacy.html        ← Privacy Policy
│   └── refund-policy.html  ← Refund Policy
├── admin/
│   ├── login.html          ← Admin login
│   └── dashboard.html      ← Admin dashboard
├── css/
│   ├── variables.css       ← Design tokens (colors, spacing)
│   ├── base.css            ← Reset + global styles
│   ├── layout.css          ← Header + footer
│   ├── customer.css        ← Customer pages
│   └── admin.css           ← Admin portal
├── js/
│   ├── theme.js            ← Light/dark mode
│   ├── main.js             ← Shared utilities
│   ├── buy.js              ← Buy page logic
│   ├── track.js            ← OTP tracking logic
│   └── admin.js            ← Admin dashboard logic
├── assets/
│   └── logo/               ← PUT YOUR LOGO HERE
│       ├── primebundle-logo.svg   ← Main logo (SVG preferred)
│       ├── primebundle-logo.png   ← PNG fallback
│       └── favicon.ico            ← Browser tab icon
└── backend/
    ├── server.js           ← Main Express server
    ├── package.json        ← Node.js dependencies
    ├── .env.example        ← Environment variable template
    ├── models/
    │   └── index.js        ← All MongoDB models
    ├── routes/
    │   ├── orders.js       ← Order creation
    │   ├── payments.js     ← Paystack webhook + initialize
    │   ├── tracking.js     ← OTP send + verify
    │   └── admin.js        ← Admin API endpoints
    └── services/
        ├── delivery.js     ← Bundle delivery (idempotent)
        └── setupOwner.js   ← Creates owner account on first run
```

---

## Step 1 — Install Node.js

1. Go to https://nodejs.org
2. Download the **LTS** version
3. Install it (click Next → Next → Finish)
4. Open Command Prompt and verify:
   ```
   node -v
   ```
   You should see something like `v18.19.0`

---

## Step 2 — Set Up MongoDB Atlas (Free)

1. Go to https://cloud.mongodb.com and create a free account
2. Create a free **M0 cluster** (Shared, free tier)
3. Create a database user (username + password — save these)
4. Under **Network Access** → Add IP Address → Allow access from anywhere (`0.0.0.0/0`)
5. Click **Connect** → **Drivers** → **Node.js**
6. Copy the connection string. It looks like:
   ```
   mongodb+srv://<username>:<password>@cluster0.shfp5gn.mongodb.net/?primebundle=Cluster0
   ```
7. Replace `<password>` with your actual password in the string

---

## Step 3 — Configure Environment Variables

1. Go into the `backend` folder
2. Copy `.env.example` to a new file called `.env`:
   ```
   copy .env.example .env
   ```
3. Open `.env` and fill in:

   ```
   MONGODB_URI=mongodb+srv://your-connection-string-here
   SESSION_SECRET=any-long-random-string-here
   PAYSTACK_SECRET_KEY=sk_test_xxxxxxxxxxxx
   PAYSTACK_PUBLIC_KEY=pk_test_xxxxxxxxxxxx
   OWNER_EMAIL=your-email@example.com
   OWNER_PASSWORD=YourSecurePassword123!
   PORT=5000
   NODE_ENV=development
   ```

   **Get Paystack keys from:** https://dashboard.paystack.com → Settings → API Keys & Webhooks
   - Use **Test keys** first (`sk_test_...`), switch to Live when ready

---

## Step 4 — Add Your Logo

Place your logo files in:
```
primebundle/assets/logo/
```

Required files:
- `primebundle-logo.svg` ← Main logo (SVG recommended)
- `primebundle-logo.png` ← PNG fallback
- `favicon.ico` ← Browser tab icon (32×32px)

The site will automatically display your logo everywhere. If no logo file is found, it shows "PRIMEBUNDLE" as text.

---

## Step 5 — Install & Run the Backend

Open Command Prompt in the `primebundle/backend` folder:

```bash
cd primebundle/backend
npm install
node server.js
```

You should see:
```
✅ MongoDB connected
✅ Owner account created: owner@primebundle.com
🚀 Primebundle server running on http://localhost:5000
   Customer site: http://localhost:5000/
   Admin portal:  http://localhost:5000/admin/login.html
```

---

## Step 6 — Test the Site

Open your browser:

- **Customer site:** http://localhost:5000
- **Admin login:** http://localhost:5000/admin/login.html

**Admin credentials (first login):**
- Email: whatever you set as `OWNER_EMAIL` in `.env`
- Password: whatever you set as `OWNER_PASSWORD` in `.env`

⚠️ **Change your password immediately after first login!**

---

## Step 7 — Configure Paystack Webhook

After deploying to Render (see Step 8):

1. Go to https://dashboard.paystack.com
2. Settings → API Keys & Webhooks
3. Add webhook URL: `https://your-domain.onrender.com/api/payments/webhook`
4. Copy the webhook secret into your `.env` as `PAYSTACK_WEBHOOK_SECRET`

---

## Step 8 — Deploy to Render (Free Hosting)

1. Go to https://render.com and create a free account
2. Connect your GitHub account and push your code to GitHub first:
   ```bash
   git init
   git add .
   git commit -m "Initial Primebundle commit"
   git push origin main
   ```
3. In Render → New → **Web Service**
4. Connect your GitHub repo
5. Set:
   - **Root directory:** `backend`
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
6. Add all your environment variables from `.env` under **Environment**
7. Click **Create Web Service**

Your site will be live at: `https://your-app-name.onrender.com`

---

## SMS Provider Setup (for OTP)

Replace the SMS function in `backend/routes/tracking.js` with your provider:

**Recommended for Ghana:**
- **Arkesel** (https://arkesel.com) — Ghanaian, easy setup
- **Hubtel** (https://hubtel.com) — Popular in Ghana
- **Africa's Talking** (https://africastalking.com) — Pan-Africa

Set in `.env`:
```
SMS_API_KEY=your-sms-api-key
SMS_SENDER_ID=Primebundle
SMS_API_URL=https://sms.arkesel.com/sms/api
```

---

## Delivery API Setup

Replace the `callProvisioningAPI` function in `backend/services/delivery.js` with your data provider's API.

In **development mode** (`NODE_ENV=development`), delivery is simulated automatically — no real API call is made.

---

## Admin Portal Features

**Ultimate Admin (Owner) can:**
- View all orders with full details
- Retry failed deliveries
- Request and approve refunds
- Reveal customer phone numbers (with justification — logged permanently)
- Invite and approve additional admins
- View all audit logs
- Run reconciliation

**Admin (after Owner approval) can:**
- View orders (phone masked)
- Add notes to orders
- Initiate refund requests (Owner approves)
- Retry deliveries

---

## Common Questions

**Q: The site opens but API calls fail**
A: Make sure the backend server is running (`node server.js` in the `backend` folder)

**Q: MongoDB connection fails**
A: Check your Atlas connection string in `.env`. Make sure you allowed all IPs in Atlas Network Access.

**Q: SMS not sending**
A: In development mode, OTP is only logged to the console. Set up your SMS provider for real sending.

**Q: Paystack webhook not working**
A: Webhooks only work on a publicly accessible URL (not localhost). Deploy to Render first, then configure the webhook URL.

---

## Security Checklist Before Going Live

- [ ] Change `OWNER_PASSWORD` in `.env`
- [ ] Set `NODE_ENV=production` on your server
- [ ] Use live Paystack keys (not test keys)
- [ ] Configure real SMS provider
- [ ] Set up Paystack webhook with correct URL
- [ ] Verify HTTPS is active on your domain
- [ ] Test a complete buy → pay → deliver → track flow

---

© 2025 Primebundle



USE THIS TO RUN SERVER ON SCH PC
\node-v24.16.0-win-x64\node server.js




1.forget password ✅
2.No OTP verification for login    ✅
3.Verify correct domain extension(@gmail.com).
4.Admin ban and release ✅
5.Mobile view Send customer message missing.
6.Add profile picture.
7.Unecessary log outing.
