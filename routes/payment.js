const express = require('express');
const asyncHandler = require('express-async-handler');
const mongoose = require('mongoose');
const QRCode = require('qrcode');

const Order = require('../models/Order');
const { requireAuth } = require('../middleware/auth');
const { sendOrderNotificationEmail } = require('../utils/emailService');

const router = express.Router();

const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/;

/**
 * Shared handler for generating dynamic UPI payment details and QR code.
 * Supports both GET (?orderId=...) and POST ({ orderId }) callers safely.
 */
async function handleGetUpiDetails(req, res) {
  const orderId = String(req.query.orderId || req.body?.orderId || '').trim();
  if (!orderId || !mongoose.isValidObjectId(orderId)) {
    return res.status(400).json({
      success: false,
      upiAvailable: false,
      message: 'A valid Order ID is required to generate UPI payment details.',
    });
  }

  const order = await Order.findOne({ _id: orderId, user: req.user._id });
  if (!order) {
    return res.status(404).json({
      success: false,
      upiAvailable: false,
      message: 'Order not found for your account.',
    });
  }

  if (order.status !== 'PENDING_PAYMENT') {
    return res.status(409).json({
      success: false,
      upiAvailable: false,
      message: 'This order has already been submitted and is no longer awaiting initial payment.',
    });
  }

  const upiId = (process.env.UPI_ID || '').trim();
  const upiName = (process.env.UPI_NAME || process.env.HOTEL_NAME || 'HOTEL LITTLE JAPPAN').trim();

  if (!upiId) {
    return res.status(503).json({
      success: false,
      upiAvailable: false,
      code: 'UPI_NOT_CONFIGURED',
      message:
        'UPI payment is not configured yet (missing restaurant UPI ID). Please select Cash on Delivery or contact the restaurant.',
    });
  }

  if (!UPI_ID_REGEX.test(upiId)) {
    return res.status(503).json({
      success: false,
      upiAvailable: false,
      code: 'UPI_INVALID_CONFIG',
      message:
        'The configured restaurant UPI ID is invalid. Please select Cash on Delivery or contact the restaurant.',
    });
  }

  const numericAmount = Number(order.totalAmount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({
      success: false,
      upiAvailable: false,
      message: 'Order total amount must be greater than zero for UPI payment.',
    });
  }

  const amount = numericAmount.toFixed(2);
  const orderRef = `HLJ-${String(order._id).slice(-8).toUpperCase()}`;
  const upiUri =
    `upi://pay?pa=${encodeURIComponent(upiId)}` +
    `&pn=${encodeURIComponent(upiName)}` +
    `&am=${encodeURIComponent(amount)}` +
    `&cu=INR` +
    `&tn=${encodeURIComponent(orderRef)}`;

  try {
    const qrCodeDataUrl = await QRCode.toDataURL(upiUri, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: { dark: '#17130F', light: '#FFFFFF' },
    });

    return res.json({
      success: true,
      upiAvailable: true,
      upiId,
      upiName,
      amount: numericAmount,
      amountFormatted: amount,
      orderRef,
      upiUri,
      qrCodeDataUrl,
      qrCode: qrCodeDataUrl,
      paymentStatus: 'PENDING_MANUAL_VERIFICATION',
      manualVerificationNotice:
        'Payment requires manual verification by the restaurant admin after transfer. Your order is not marked paid automatically.',
    });
  } catch (err) {
    console.error('[payment] UPI QR generation error:', err.name, err.message);
    return res.status(500).json({
      success: false,
      upiAvailable: false,
      code: 'QR_GENERATION_FAILED',
      message: 'Failed to generate UPI QR code. Please use Copy UPI ID or select Cash on Delivery.',
    });
  }
}

router.get('/api/payment/upi/details', requireAuth, asyncHandler(handleGetUpiDetails));
router.post('/api/payment/upi/details', requireAuth, asyncHandler(handleGetUpiDetails));

// ============================================================
// UPI — customer confirms they have transferred (manual admin verification)
// Never automatically marks payment.status as 'paid'.
// ============================================================
router.post(
  '/api/payment/upi/confirm',
  requireAuth,
  asyncHandler(async (req, res) => {
    const orderId = String(req.body?.orderId || '').trim();
    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: 'Valid Order ID is required.' });
    }

    const order = await Order.findOne({ _id: orderId, user: req.user._id });
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    // Idempotency guard: if already submitted for verification, return redirect cleanly
    if (order.status === 'PAYMENT_VERIFICATION_PENDING') {
      return res.json({
        success: true,
        orderId: String(order._id),
        paymentMethod: 'upi',
        status: order.status,
        redirect: `/order/${order._id}/confirmation`,
      });
    }

    if (order.status !== 'PENDING_PAYMENT') {
      return res.status(409).json({ success: false, message: 'This order has already been processed.' });
    }

    const txRef = String(req.body?.transactionRef || '').trim().slice(0, 64);

    order.payment.provider = 'upi';
    order.payment.status = 'pending_verification';
    order.payment.amount = order.totalAmount;
    if (txRef) order.payment.transactionRef = txRef;
    order.status = 'PAYMENT_VERIFICATION_PENDING';
    order.ownerNotified = true;
    await order.save();

    sendOrderNotificationEmail({
      order,
      user: req.user,
      type: 'ORDER_PLACED',
      customMessage:
        'We received your UPI payment transfer notice. Our admin team will verify your payment shortly and begin preparing your order.',
    }).catch(() => {});

    return res.json({
      success: true,
      orderId: String(order._id),
      paymentMethod: 'upi',
      status: 'PAYMENT_VERIFICATION_PENDING',
      redirect: `/order/${order._id}/confirmation`,
    });
  })
);

// ============================================================
// COD — place order with Cash on Delivery
// ============================================================
router.post(
  '/api/payment/cod',
  requireAuth,
  asyncHandler(async (req, res) => {
    const orderId = String(req.body?.orderId || '').trim();
    if (!orderId || !mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: 'Valid Order ID is required.' });
    }

    const order = await Order.findOne({ _id: orderId, user: req.user._id });
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    // Idempotency guard: if already placed as COD, redirect cleanly
    if (order.status === 'PLACED' && order.payment?.provider === 'cod') {
      return res.json({
        success: true,
        orderId: String(order._id),
        paymentMethod: 'cod',
        status: 'PLACED',
        redirect: `/order/${order._id}/confirmation`,
      });
    }

    if (order.status !== 'PENDING_PAYMENT') {
      return res.status(409).json({ success: false, message: 'This order is no longer awaiting payment.' });
    }

    order.payment.provider = 'cod';
    order.payment.status = 'pending';
    order.payment.amount = order.totalAmount;
    order.status = 'PLACED';
    order.ownerNotified = true;
    await order.save();

    sendOrderNotificationEmail({ order, user: req.user, type: 'ORDER_PLACED' }).catch(() => {});

    return res.json({
      success: true,
      orderId: String(order._id),
      paymentMethod: 'cod',
      status: 'PLACED',
      redirect: `/order/${order._id}/confirmation`,
    });
  })
);

module.exports = router;
