/* ============================================================
   PRIMEBUNDLE — services/setupOwner.js
   Creates the Ultimate Admin (Owner) account on first run.
   Only runs if no owner exists in the database.
   ============================================================ */

'use strict';

const bcrypt = require('bcryptjs');
const { AdminUser } = require('../models');

async function setupOwner() {
  try {
    const existing = await AdminUser.findOne({ role: 'owner' });
    if (existing) {
      // Fix owner account if it somehow ended up with wrong status
      if (existing.status !== 'active') {
        existing.status = 'active';
        await existing.save();
        console.log('✅ Owner account status corrected to active');
      }
      return;
    }

    const email    = process.env.OWNER_EMAIL    || 'owner@primebundle.com';
    const password = process.env.OWNER_PASSWORD || 'ChangeThisImmediately123!';

    const passwordHash = await bcrypt.hash(password, 12);

    await AdminUser.create({
      email,
      name:         'Ultimate Admin',
      passwordHash,
      role:         'owner',
      status:       'active',
      invitedBy:    'system',
      invitedAt:    new Date(),
      approvedBy:   'system',
      approvedAt:   new Date()
    });

    console.log('✅ Owner account created:', email);
    if (process.env.NODE_ENV !== 'production') {
      console.log('   ⚠️  Change the owner password immediately after first login!');
    }

  } catch (err) {
    console.error('❌ Failed to create owner account:', err.message);
  }
}

module.exports = setupOwner;