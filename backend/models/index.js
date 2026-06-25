/* ============================================================
   PRIMEBUNDLE — MongoDB Models
   File: models/index.js
   ============================================================ */

'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

/* ============================================================
   ORDER MODEL
   ============================================================ */
const OrderSchema = new Schema({
  orderId:      { type: String, required: true, unique: true, index: true },
  phone:        { type: String, required: true },   // stored full; masked on output
  network:      { type: String, required: true, enum: ['mtn', 'telecel', 'airteltigo'] },
  bundleId:     { type: String, required: true },
  bundleLabel:  { type: String, required: true },
  amount:       { type: Number, required: true },
  status:       { type: String, required: true, enum: ['pending', 'paid', 'delivering', 'delivered', 'failed', 'refunded'], default: 'pending', index: true },
  paystackRef:  { type: String, index: true },
  paystackData: { type: Schema.Types.Mixed },
  paidAt:       { type: Date },
  deliveredAt:  { type: Date },
  notes:        { type: String },
  tags:         [String],
  isArchived:   { type: Boolean, default: false }
}, { timestamps: true });

/* ============================================================
   PAYSTACK TRANSACTION MODEL
   ============================================================ */
const PaystackTransactionSchema = new Schema({
  orderId:    { type: String, required: true, index: true },
  reference:  { type: String, required: true, unique: true },
  status:     { type: String },
  amount:     { type: Number },
  currency:   { type: String, default: 'GHS' },
  channel:    { type: String },
  rawData:    { type: Schema.Types.Mixed },
  verifiedAt: { type: Date }
}, { timestamps: true });

/* ============================================================
   DELIVERY ATTEMPT MODEL
   ============================================================ */
const DeliveryAttemptSchema = new Schema({
  orderId:        { type: String, required: true, index: true },
  attemptNumber:  { type: Number, required: true },
  idempotencyKey: { type: String, required: true, unique: true },
  status:         { type: String, enum: ['pending', 'success', 'failed'], default: 'pending' },
  requestPayload: { type: Schema.Types.Mixed },
  responseCode:   { type: Number },
  responseBody:   { type: Schema.Types.Mixed },
  providerRef:    { type: String },
  latencyMs:      { type: Number },
  initiatedBy:    { type: String, default: 'system' },
  errorMessage:   { type: String }
}, { timestamps: true });

/* ============================================================
   WEBHOOK EVENT MODEL (immutable — never deleted)
   ============================================================ */
const WebhookEventSchema = new Schema({
  eventId:          { type: String, unique: true, required: true },
  source:           { type: String, default: 'paystack' },
  event:            { type: String },
  signatureValid:   { type: Boolean, required: true },
  rawBody:          { type: String },
  parsedPayload:    { type: Schema.Types.Mixed },
  processingStatus: { type: String, enum: ['received', 'processing', 'processed', 'duplicate', 'invalid_signature', 'error'], default: 'received' },
  processingError:  { type: String },
  processedAt:      { type: Date }
}, { timestamps: true });

/* ============================================================
   OTP CHALLENGE MODEL
   ============================================================ */
const OTPChallengeSchema = new Schema({
  orderId:        { type: String, required: true, index: true },
  phone:          { type: String, required: true },
  otpHash:        { type: String, required: true },  // bcrypt hash — never store plaintext
  expiresAt:      { type: Date, required: true },
  resendCount:    { type: Number, default: 0 },
  verifyAttempts: { type: Number, default: 0 },
  verified:       { type: Boolean, default: false },
  lockedUntil:    { type: Date }
}, { timestamps: true });

/* ============================================================
   TRACKING SESSION MODEL
   ============================================================ */
const TrackingSessionSchema = new Schema({
  sessionToken: { type: String, required: true, unique: true },  // stored in httpOnly cookie
  orderId:      { type: String, required: true },
  phone:        { type: String, required: true },
  expiresAt:    { type: Date, required: true },
  ipAddress:    { type: String }
}, { timestamps: true });

/* ============================================================
   REFUND MODEL
   ============================================================ */
const RefundSchema = new Schema({
  refundId:       { type: String, required: true, unique: true },
  orderId:        { type: String, required: true, index: true },
  initiatedBy:    { type: String, required: true },   // admin email
  reason:         { type: String, required: true },
  amount:         { type: Number },
  paystackRef:    { type: String },
  status:         { type: String, enum: ['requested', 'approved', 'rejected', 'processed'], default: 'requested' },
  approvedBy:     { type: String },
  approvedAt:     { type: Date },
  rejectedBy:     { type: String },
  rejectedAt:     { type: Date },
  processedAt:    { type: Date },
  notes:          { type: String }
}, { timestamps: true });

/* ============================================================
   ADMIN USER MODEL
   ============================================================ */
const AdminUserSchema = new Schema({
  email:          { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash:   { type: String, required: true },
  name:           { type: String },
  role:           { type: String, enum: ['owner', 'admin'], default: 'admin' },
  avatarBase64:   { type: String, default: null },
  status:         { type: String, enum: ['active', 'pending_approval', 'email_unverified', 'disabled', 'denied', 'deleted'], default: 'pending_approval' },
  deletedAt:      { type: Date },
  deletedBy:      { type: String },
  invitedBy:      { type: String },
  invitedAt:      { type: Date },
  approvedBy:     { type: String },
  approvedAt:     { type: Date },
  lastLoginAt:    { type: Date },
  lastLoginIp:    { type: String },
  failedLogins:   { type: Number, default: 0 },
  lockedUntil:    { type: Date },
  avatarUrl:      { type: String }   // profile picture
}, { timestamps: true });

/* ============================================================
   AUDIT LOG MODEL (append-only — never updated or deleted)
   ============================================================ */
const AuditLogSchema = new Schema({
  action:      { type: String, required: true },
  actor:       { type: String, required: true },    // admin email or 'system'
  actorRole:   { type: String },
  targetType:  { type: String },
  targetId:    { type: String },
  details:     { type: Schema.Types.Mixed },
  ipAddress:   { type: String },
  userAgent:   { type: String }
}, {
  timestamps: true,
  // Prevent accidental updates to audit logs
  statics: {
    findOneAndUpdate: undefined,
    updateOne: undefined,
    updateMany: undefined,
    findByIdAndUpdate: undefined
  }
});

/* ============================================================
   RECONCILIATION MODEL
   ============================================================ */
const ReconciliationRunSchema = new Schema({
  runId:        { type: String, required: true, unique: true },
  triggeredBy:  { type: String, required: true },
  type:         { type: String, enum: ['manual', 'scheduled'], default: 'manual' },
  status:       { type: String, enum: ['running', 'completed', 'failed'], default: 'running' },
  findings:     [{
    findingType: String,   // paid_not_delivered, delivered_not_paid, refunded_not_updated
    orderId:     String,
    details:     Schema.Types.Mixed,
    resolved:    { type: Boolean, default: false }
  }],
  totalChecked: { type: Number, default: 0 },
  totalIssues:  { type: Number, default: 0 },
  completedAt:  { type: Date }
}, { timestamps: true });

/* ============================================================
   SMS OUTBOX MODEL
   ============================================================ */
const SMSOutboxSchema = new Schema({
  to:          { type: String, required: true },
  message:     { type: String, required: true },
  type:        { type: String, enum: ['otp', 'delivery_confirm', 'support'], default: 'otp' },
  status:      { type: String, enum: ['queued', 'sent', 'failed'], default: 'queued' },
  providerRef: { type: String },
  sentAt:      { type: Date },
  errorMsg:    { type: String },
  orderId:     { type: String }
}, { timestamps: true });

/* ============================================================
   CONFIG CHANGE MODEL (append-only)
   ============================================================ */
const ConfigChangeSchema = new Schema({
  changedBy:   { type: String, required: true },
  setting:     { type: String, required: true },
  oldValue:    { type: String },   // masked for secrets
  newValue:    { type: String },   // masked for secrets
  ipAddress:   { type: String }
}, { timestamps: true });

/* ============================================================
   ADMIN SESSION MODEL
   ============================================================ */
const AdminSessionSchema = new Schema({
  adminId:   { type: Schema.Types.ObjectId, ref: 'AdminUser' },
  token:     { type: String, unique: true },
  expiresAt: Date,
  ipAddress: String
}, { timestamps: true });

/* ============================================================
   CHAT CONVERSATION MODEL
   ============================================================ */
const ChatConversationSchema = new Schema({
  type:         { type: String, enum: ['direct', 'group'], default: 'direct' },
  participants: [{ type: Schema.Types.ObjectId, ref: 'AdminUser' }],
  name:         { type: String },           // for group chats
  createdBy:    { type: Schema.Types.ObjectId, ref: 'AdminUser' },
  lastMessage:  { type: Schema.Types.Mixed },
  lastActivity: { type: Date, default: Date.now },
  unreadCounts: { type: Map, of: Number, default: {} }
}, { timestamps: true });

/* ============================================================
   CHAT MESSAGE MODEL
   ============================================================ */
const ChatMessageSchema = new Schema({
  conversationId: { type: Schema.Types.ObjectId, ref: 'ChatConversation', required: true, index: true },
  sender:         { type: Schema.Types.ObjectId, ref: 'AdminUser', required: true },
  senderName:     { type: String, required: true },
  senderRole:     { type: String },
  type:           { type: String, enum: ['text', 'file', 'image', 'email_thread'], default: 'text' },
  text:           { type: String },
  file: {
    originalName: String,
    storedName:   String,
    mimeType:     String,
    size:         Number,
    url:          String
  },
  readBy:         [{ type: Schema.Types.ObjectId, ref: 'AdminUser' }],
  editedAt:       { type: Date },
  deletedAt:      { type: Date }
}, { timestamps: true });

/* ============================================================
   EMAIL THREAD MODEL (owner → admin or customer)
   ============================================================ */
const EmailThreadSchema = new Schema({
  subject:      { type: String, required: true },
  initiatedBy:  { type: Schema.Types.ObjectId, ref: 'AdminUser', required: true },
  recipientEmail: { type: String, required: true },
  recipientName:  { type: String },
  recipientType:  { type: String, enum: ['admin', 'customer'], default: 'customer' },
  status:       { type: String, enum: ['open', 'closed'], default: 'open' },
  messages: [{
    direction:  { type: String, enum: ['outbound', 'inbound'] },
    from:       String,
    to:         String,
    body:       String,
    sentAt:     { type: Date, default: Date.now },
    messageId:  String   // email message-id header for threading
  }]
}, { timestamps: true });

/* ============================================================
   EXPORTS
   ============================================================ */
module.exports = {
  AdminSession:        mongoose.model('AdminSession',        AdminSessionSchema),
  Order:               mongoose.model('Order',               OrderSchema),
  PaystackTransaction: mongoose.model('PaystackTransaction', PaystackTransactionSchema),
  DeliveryAttempt:     mongoose.model('DeliveryAttempt',     DeliveryAttemptSchema),
  WebhookEvent:        mongoose.model('WebhookEvent',        WebhookEventSchema),
  OTPChallenge:        mongoose.model('OTPChallenge',        OTPChallengeSchema),
  TrackingSession:     mongoose.model('TrackingSession',      TrackingSessionSchema),
  Refund:              mongoose.model('Refund',              RefundSchema),
  AdminUser:           mongoose.model('AdminUser',           AdminUserSchema),
  AuditLog:            mongoose.model('AuditLog',            AuditLogSchema),
  ReconciliationRun:   mongoose.model('ReconciliationRun',   ReconciliationRunSchema),
  SMSOutbox:           mongoose.model('SMSOutbox',           SMSOutboxSchema),
  ConfigChange:        mongoose.model('ConfigChange',        ConfigChangeSchema),
  ChatConversation:    mongoose.model('ChatConversation',    ChatConversationSchema),
  ChatMessage:         mongoose.model('ChatMessage',         ChatMessageSchema),
  EmailThread:         mongoose.model('EmailThread',         EmailThreadSchema)
};