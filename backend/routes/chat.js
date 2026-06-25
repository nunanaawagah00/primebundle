/* ============================================================
   PRIMEBUNDLE — routes/chat.js
   Internal chat + email centre for admins
   ============================================================ */

'use strict';

const express  = require('express');
const router   = express.Router();
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');
const { v4: uuidv4 } = require('uuid');
const { ChatConversation, ChatMessage, AdminUser, EmailThread, AuditLog } = require('../models');

/* ============================================================
   FILE UPLOAD SETUP (multer — stored in /uploads/chat)
   ============================================================ */
const uploadDir = path.join(__dirname, '..', '..', 'uploads', 'chat');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: function (req, file, cb) { cb(null, uploadDir); },
  filename:    function (req, file, cb) {
    const ext  = path.extname(file.originalname);
    const name = uuidv4() + ext;
    cb(null, name);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }  // 25 MB
});

/* ============================================================
   AUTH MIDDLEWARE (imported from admin route pattern)
   ============================================================ */
const mongoose = require('mongoose');
const AdminSession = require('../models').AdminSession;

async function requireAdmin(req, res, next) {
  const token = req.cookies && req.cookies['pb_admin_session'];
  if (!token) return res.status(401).json({ success: false, message: 'Authentication required.' });
  try {
    const session = await AdminSession.findOne({ token, expiresAt: { $gt: new Date() } });
    if (!session) return res.status(401).json({ success: false, message: 'Session expired.' });
    const admin = await AdminUser.findById(session.adminId);
    if (!admin || admin.status !== 'active') return res.status(401).json({ success: false, message: 'Account not active.' });
    req.admin = admin;
    next();
  } catch (err) {
    res.status(401).json({ success: false, message: 'Authentication error.' });
  }
}

function requireOwner(req, res, next) {
  if (!req.admin || req.admin.role !== 'owner') {
    return res.status(403).json({ success: false, message: 'Owner privileges required.' });
  }
  next();
}

/* ============================================================
   GET /api/chat/admins
   List all active admins (for starting a new conversation)
   ============================================================ */
router.get('/admins', requireAdmin, async function (req, res) {
  try {
    const admins = await AdminUser.find(
      { status: 'active', _id: { $ne: req.admin._id } },
      { name: 1, email: 1, role: 1 }
    ).lean();
    res.json({ success: true, admins });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load admins.' });
  }
});

/* ============================================================
   GET /api/chat/conversations
   List all conversations for the current admin
   ============================================================ */
router.get('/conversations', requireAdmin, async function (req, res) {
  try {
    const convos = await ChatConversation.find({
      participants: req.admin._id
    })
    .sort({ lastActivity: -1 })
    .lean();

    // Populate participant names
    const adminIds = [...new Set(convos.flatMap(c => c.participants.map(String)))];
    const adminMap = {};
    const admins = await AdminUser.find({ _id: { $in: adminIds } }, { name: 1, email: 1, role: 1 }).lean();
    admins.forEach(a => { adminMap[String(a._id)] = a; });

    const result = convos.map(c => ({
      ...c,
      participants: c.participants.map(id => adminMap[String(id)] || { _id: id }),
      unreadCount:  (c.unreadCounts && c.unreadCounts[String(req.admin._id)]) || 0
    }));

    res.json({ success: true, conversations: result });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load conversations.' });
  }
});

/* ============================================================
   POST /api/chat/conversations
   Start a new direct conversation (or return existing one)
   ============================================================ */
router.post('/conversations', requireAdmin, async function (req, res) {
  try {
    const { participantId, type, name } = req.body;

    if (type === 'group') {
      // Only owner can create group chats
      if (req.admin.role !== 'owner') {
        return res.status(403).json({ success: false, message: 'Only the owner can create group chats.' });
      }
      const participants = Array.isArray(req.body.participants) ? req.body.participants : [];
      participants.push(String(req.admin._id));
      const convo = await ChatConversation.create({
        type:         'group',
        name:         name || 'Group Chat',
        participants: [...new Set(participants)],
        createdBy:    req.admin._id,
        lastActivity: new Date()
      });
      return res.json({ success: true, conversation: convo });
    }

    // Direct chat — check if already exists
    if (!participantId) return res.status(400).json({ success: false, message: 'participantId is required.' });

    const existing = await ChatConversation.findOne({
      type:         'direct',
      participants: { $all: [req.admin._id, participantId], $size: 2 }
    });

    if (existing) return res.json({ success: true, conversation: existing });

    const convo = await ChatConversation.create({
      type:         'direct',
      participants: [req.admin._id, participantId],
      createdBy:    req.admin._id,
      lastActivity: new Date()
    });

    res.json({ success: true, conversation: convo });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not create conversation.' });
  }
});

/* ============================================================
   GET /api/chat/conversations/:id/messages
   Load messages in a conversation (paginated)
   ============================================================ */
router.get('/conversations/:id/messages', requireAdmin, async function (req, res) {
  try {
    const convo = await ChatConversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ success: false, message: 'Conversation not found.' });

    // Check participant
    const isParticipant = convo.participants.some(p => String(p) === String(req.admin._id));
    if (!isParticipant) return res.status(403).json({ success: false, message: 'Access denied.' });

    const page  = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip  = (page - 1) * limit;

    const messages = await ChatMessage.find({
      conversationId: req.params.id,
      deletedAt:      { $exists: false }
    })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

    // Mark messages as read
    await ChatMessage.updateMany(
      { conversationId: req.params.id, readBy: { $ne: req.admin._id } },
      { $addToSet: { readBy: req.admin._id } }
    );

    // Reset unread count for this user
    const unreadUpdate = {};
    unreadUpdate[`unreadCounts.${String(req.admin._id)}`] = 0;
    await ChatConversation.updateOne({ _id: req.params.id }, { $set: unreadUpdate });

    res.json({ success: true, messages: messages.reverse(), page, limit });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load messages.' });
  }
});

/* ============================================================
   POST /api/chat/conversations/:id/messages
   Send a text message
   ============================================================ */
router.post('/conversations/:id/messages', requireAdmin, async function (req, res) {
  try {
    const { text } = req.body;
    if (!text || !text.trim()) return res.status(400).json({ success: false, message: 'Message text is required.' });

    const convo = await ChatConversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ success: false, message: 'Conversation not found.' });

    const isParticipant = convo.participants.some(p => String(p) === String(req.admin._id));
    if (!isParticipant) return res.status(403).json({ success: false, message: 'Access denied.' });

    const msg = await ChatMessage.create({
      conversationId: req.params.id,
      sender:         req.admin._id,
      senderName:     req.admin.name || req.admin.email,
      senderRole:     req.admin.role,
      type:           'text',
      text:           text.trim(),
      readBy:         [req.admin._id]
    });

    // Update conversation unread counts for other participants
    const unreadUpdate = { lastActivity: new Date(), lastMessage: { text: text.trim(), senderName: req.admin.name, sentAt: new Date() } };
    for (const pid of convo.participants) {
      if (String(pid) !== String(req.admin._id)) {
        unreadUpdate[`unreadCounts.${String(pid)}`] = ((convo.unreadCounts && convo.unreadCounts.get(String(pid))) || 0) + 1;
      }
    }
    await ChatConversation.updateOne({ _id: req.params.id }, { $set: unreadUpdate });

    res.json({ success: true, message: msg });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not send message.' });
  }
});

/* ============================================================
   POST /api/chat/conversations/:id/files
   Upload and send a file
   ============================================================ */
router.post('/conversations/:id/files', requireAdmin, upload.single('file'), async function (req, res) {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });

    const convo = await ChatConversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ success: false, message: 'Conversation not found.' });

    const isParticipant = convo.participants.some(p => String(p) === String(req.admin._id));
    if (!isParticipant) return res.status(403).json({ success: false, message: 'Access denied.' });

    const isImage = req.file.mimetype.startsWith('image/');
    const fileUrl = '/uploads/chat/' + req.file.filename;

    const msg = await ChatMessage.create({
      conversationId: req.params.id,
      sender:         req.admin._id,
      senderName:     req.admin.name || req.admin.email,
      senderRole:     req.admin.role,
      type:           isImage ? 'image' : 'file',
      text:           req.body.caption || '',
      file: {
        originalName: req.file.originalname,
        storedName:   req.file.filename,
        mimeType:     req.file.mimetype,
        size:         req.file.size,
        url:          fileUrl
      },
      readBy: [req.admin._id]
    });

    const unreadUpdate = { lastActivity: new Date(), lastMessage: { text: '📎 ' + req.file.originalname, senderName: req.admin.name, sentAt: new Date() } };
    for (const pid of convo.participants) {
      if (String(pid) !== String(req.admin._id)) {
        unreadUpdate[`unreadCounts.${String(pid)}`] = ((convo.unreadCounts && convo.unreadCounts.get(String(pid))) || 0) + 1;
      }
    }
    await ChatConversation.updateOne({ _id: req.params.id }, { $set: unreadUpdate });

    res.json({ success: true, message: msg });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not upload file.' });
  }
});

/* ============================================================
   GET /api/chat/email-threads
   List email threads (owner only)
   ============================================================ */
router.get('/email-threads', requireAdmin, requireOwner, async function (req, res) {
  try {
    const threads = await EmailThread.find()
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    res.json({ success: true, threads });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not load email threads.' });
  }
});

/* ============================================================
   POST /api/chat/email-threads
   Compose and send a new email (owner only)
   ============================================================ */
router.post('/email-threads', requireAdmin, requireOwner, async function (req, res) {
  try {
    const { to, toName, subject, body, recipientType } = req.body;
    if (!to || !subject || !body) {
      return res.status(400).json({ success: false, message: 'To, subject, and body are required.' });
    }

    // Send via emailService
    const emailService = require('../services/emailService');
    await emailService.sendEmail({
      to,
      subject,
      html: body.replace(/\n/g, '<br>'),
      text: body
    });

    const thread = await EmailThread.create({
      subject,
      initiatedBy:    req.admin._id,
      recipientEmail: to,
      recipientName:  toName || to,
      recipientType:  recipientType || 'customer',
      status:         'open',
      messages: [{
        direction: 'outbound',
        from:      req.admin.email,
        to,
        body,
        sentAt:    new Date()
      }]
    });

    await AuditLog.create({
      action:    'EMAIL_SENT',
      actor:     req.admin.email,
      actorRole: 'owner',
      details:   { to, subject, threadId: thread._id }
    });

    res.json({ success: true, thread });
  } catch (err) {
    console.error('[EMAIL SEND]', err.message);
    res.status(500).json({ success: false, message: 'Could not send email: ' + err.message });
  }
});

/* ============================================================
   POST /api/chat/email-threads/:id/reply
   Reply to an existing email thread (owner only)
   ============================================================ */
router.post('/email-threads/:id/reply', requireAdmin, requireOwner, async function (req, res) {
  try {
    const { body } = req.body;
    if (!body) return res.status(400).json({ success: false, message: 'Reply body is required.' });

    const thread = await EmailThread.findById(req.params.id);
    if (!thread) return res.status(404).json({ success: false, message: 'Thread not found.' });

    const emailService = require('../services/emailService');
    await emailService.sendEmail({
      to:      thread.recipientEmail,
      subject: 'Re: ' + thread.subject,
      html:    body.replace(/\n/g, '<br>'),
      text:    body
    });

    thread.messages.push({
      direction: 'outbound',
      from:      req.admin.email,
      to:        thread.recipientEmail,
      body,
      sentAt:    new Date()
    });
    await thread.save();

    res.json({ success: true, thread });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not send reply.' });
  }
});

/* ============================================================
   POST /api/chat/profile-picture
   Upload a profile picture for the current admin
   ============================================================ */
const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: function (req, file, cb) {
      const dir = path.join(__dirname, '..', '..', 'uploads', 'avatars');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: function (req, file, cb) {
      const ext = path.extname(file.originalname);
      cb(null, 'avatar-' + uuidv4() + ext);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files allowed.'));
    cb(null, true);
  }
});

router.post('/profile-picture', requireAdmin, avatarUpload.single('avatar'), async function (req, res) {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No image uploaded.' });
    const avatarUrl = '/uploads/avatars/' + req.file.filename;
    await AdminUser.updateOne({ _id: req.admin._id }, { $set: { avatarUrl } });
    res.json({ success: true, avatarUrl });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not upload avatar.' });
  }
});

/* ============================================================
   GET /api/chat/unread-count
   Total unread messages for the current admin
   ============================================================ */
router.get('/unread-count', requireAdmin, async function (req, res) {
  try {
    const convos = await ChatConversation.find({ participants: req.admin._id }, { unreadCounts: 1 }).lean();
    let total = 0;
    convos.forEach(c => {
      if (c.unreadCounts) {
        const val = c.unreadCounts[String(req.admin._id)];
        if (val) total += val;
      }
    });
    res.json({ success: true, unread: total });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Could not get unread count.' });
  }
});

module.exports = router;
