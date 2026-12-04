const mongoose = require('mongoose');

const requestItemSchema = new mongoose.Schema(
  {
    food: { type: mongoose.Schema.Types.ObjectId, ref: 'Food', required: true },
    name: { type: String, required: true },
    image: { type: String },
    unitPrice: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
    lineTotal: { type: Number, required: true },
  },
  { _id: false }
);

const deliveryRequestSchema = new mongoose.Schema(
  {
    requestCode: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    customerSnapshot: {
      username: { type: String, required: true },
      phone: { type: String, default: '' },
      email: { type: String, default: '' },
    },
    deliveryAddress: {
      address: { type: String, required: true, trim: true },
      street: { type: String, trim: true, default: '' },
      village: { type: String, required: true, trim: true },
      district: { type: String, required: true, trim: true },
      pincode: { type: String, required: true, trim: true },
      landmark: { type: String, trim: true, default: '' },
      formattedAddress: { type: String, trim: true, default: '' },
    },
    items: {
      type: [requestItemSchema],
      required: true,
    },
    subtotal: { type: Number, required: true },
    deliveryCharge: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true },
    zoneLabel: { type: String, default: 'Standard' },
    preferredPaymentMethod: {
      type: String,
      enum: ['upi', 'cod'],
      default: 'upi',
    },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED'],
      default: 'PENDING',
      index: true,
    },
    adminDecision: {
      decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
      decidedByUsername: { type: String, default: '' },
      decidedAt: { type: Date, default: null },
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      index: true,
    },
  },
  { timestamps: true }
);

deliveryRequestSchema.index({ user: 1, createdAt: -1 });
deliveryRequestSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('DeliveryRequest', deliveryRequestSchema);
