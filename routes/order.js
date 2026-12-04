const express = require('express');
const asyncHandler = require('express-async-handler');
const mongoose = require('mongoose');
const crypto = require('crypto');

const Food = require('../models/Food');
const Order = require('../models/Order');
const DeliveryRequest = require('../models/DeliveryRequest');
const { requireAuth } = require('../middleware/auth');
const { computeOrderTotals } = require('../utils/pricing');
const { streamBillPdf } = require('../utils/billGenerator');
const { getDeliveryCharge } = require('../utils/mapService');

const router = express.Router();

// ============================================================
// AREA-BASED DELIVERY CHARGE HELPER (NO DISTANCE BLOCKING)
// ============================================================
function calculateDeliveryByArea({ address, street, village, district, pincode }) {
  const fullAddress = [address, street, village, district, pincode].filter(Boolean);
  const formattedAddress = fullAddress.join(', ');
  const delivery = getDeliveryCharge(fullAddress);

  return {
    area: delivery.success ? delivery.area : 'Standard',
    deliveryCharge: delivery.success ? delivery.deliveryCharge : 60,
    district: (district || '').trim() || 'Virudhunagar',
    formattedAddress,
  };
}

function generateRequestCode() {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `REQ-${suffix}`;
}

// ============================================================
// SHOPPING CART PAGE
// ============================================================
router.get(
  '/cart',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.render('cart', {
      title: 'Shopping Cart',
      user: req.user,
    });
  })
);

// ============================================================
// SINGLE-ITEM ORDER PAGE ("Buy Now" flow -> submits delivery request)
// ============================================================
router.get(
  '/order',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { foodId, qty } = req.query;
    if (!foodId || !mongoose.isValidObjectId(foodId)) {
      return res.status(404).render('error', {
        title: 'Item unavailable',
        message: 'Invalid food item selected.',
      });
    }

    const food = await Food.findById(foodId);
    if (!food || !food.available) {
      return res.status(404).render('error', {
        title: 'Item unavailable',
        message: 'This item is no longer available.',
      });
    }

    const quantity = Math.max(1, Math.min(50, parseInt(qty, 10) || 1));

    res.render('order', {
      title: 'Your Order',
      food,
      quantity,
      user: req.user,
    });
  })
);

// ============================================================
// SUBMIT DELIVERY ELIGIBILITY REQUEST (Admin-Controlled)
// ============================================================
router.post(
  '/api/delivery-requests',
  requireAuth,
  asyncHandler(async (req, res) => {
    const {
      items,
      address,
      street,
      village,
      district,
      pincode,
      landmark,
      preferredPaymentMethod,
      idempotencyKey,
    } = req.body;

    // 1. Validate & recompute food items purely from MongoDB prices
    let totals;
    try {
      totals = await computeOrderTotals(items);
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }

    // 2. Validate customer delivery address
    const cleanAddress = String(address || '').trim();
    const cleanStreet = String(street || '').trim();
    const cleanVillage = String(village || '').trim();
    const cleanDistrict = String(district || '').trim();
    const cleanPincode = String(pincode || '').trim();
    const cleanLandmark = String(landmark || '').trim();

    if (!cleanAddress || cleanAddress.length < 3) {
      return res.status(400).json({ success: false, message: 'Please enter your complete house / street address.' });
    }
    if (!cleanVillage) {
      return res.status(400).json({ success: false, message: 'Please enter your Village / Town.' });
    }
    if (!cleanDistrict) {
      return res.status(400).json({ success: false, message: 'Please enter your District.' });
    }
    if (!/^[0-9]{6}$/.test(cleanPincode)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 6-digit PIN code.' });
    }

    const paymentMethod = preferredPaymentMethod === 'cod' ? 'cod' : 'upi';

    // 3. Idempotency check to avoid duplicate pending requests on double clicks / retries
    const cleanIdempotency = String(idempotencyKey || '').trim();
    if (cleanIdempotency) {
      const existing = await DeliveryRequest.findOne({
        user: req.user._id,
        idempotencyKey: cleanIdempotency,
      });
      if (existing) {
        return res.json({
          success: true,
          requestId: String(existing._id),
          requestCode: existing.requestCode,
          status: existing.status,
          redirect: `/delivery-request/${existing._id}`,
        });
      }
    }

    // 4. Calculate area delivery fee server-side (NO distance blocking, NO min order blocking)
    const delivery = calculateDeliveryByArea({
      address: cleanAddress,
      street: cleanStreet,
      village: cleanVillage,
      district: cleanDistrict,
      pincode: cleanPincode,
    });

    const discount = 0;
    const finalTotal = Math.round((totals.subtotal + delivery.deliveryCharge - discount) * 100) / 100;

    // 5. Save latest address on user profile for convenience (non-blocking on failure)
    try {
      req.user.savedAddress = {
        address: cleanAddress,
        street: cleanStreet,
        village: cleanVillage,
        pincode: cleanPincode,
      };
      await req.user.save();
    } catch (_) {}

    // 6. Create DeliveryRequest in MongoDB with PENDING status (never auto-approved)
    const reqDoc = await DeliveryRequest.create({
      requestCode: generateRequestCode(),
      user: req.user._id,
      customerSnapshot: {
        username: req.user.username,
        phone: req.user.phone || '',
        email: req.user.email || '',
      },
      deliveryAddress: {
        address: cleanAddress,
        street: cleanStreet,
        village: cleanVillage,
        district: cleanDistrict,
        pincode: cleanPincode,
        landmark: cleanLandmark,
        formattedAddress: delivery.formattedAddress,
      },
      items: totals.items,
      subtotal: totals.subtotal,
      deliveryCharge: delivery.deliveryCharge,
      discount,
      totalAmount: finalTotal,
      zoneLabel: delivery.area,
      preferredPaymentMethod: paymentMethod,
      status: 'PENDING',
      idempotencyKey: cleanIdempotency || undefined,
    });

    return res.status(201).json({
      success: true,
      requestId: String(reqDoc._id),
      requestCode: reqDoc.requestCode,
      status: reqDoc.status,
      subtotal: reqDoc.subtotal,
      deliveryCharge: reqDoc.deliveryCharge,
      discount: reqDoc.discount,
      totalAmount: reqDoc.totalAmount,
      redirect: `/delivery-request/${reqDoc._id}`,
    });
  })
);

// ============================================================
// CUSTOMER WAITING & APPROVAL RESULT PAGE
// Survives browser refreshes with real MongoDB state.
// ============================================================
router.get(
  '/delivery-request/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).render('error', {
        title: 'Request Not Found',
        message: 'Invalid delivery request reference.',
      });
    }

    const deliveryRequest = await DeliveryRequest.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deliveryRequest) {
      return res.status(404).render('error', {
        title: 'Request Not Found',
        message: 'We could not find this delivery request on your account.',
      });
    }

    let linkedOrder = null;
    if (deliveryRequest.orderId) {
      linkedOrder = await Order.findById(deliveryRequest.orderId);
    }

    res.render('delivery-request', {
      title: 'Delivery Eligibility Status',
      deliveryRequest,
      linkedOrder,
      user: req.user,
    });
  })
);

// ============================================================
// POLLING ENDPOINT: GET DELIVERY REQUEST STATUS (Customer Only)
// Never leaks internal admin details.
// ============================================================
router.get(
  '/api/delivery-requests/:id/status',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid delivery request ID.' });
    }

    const deliveryRequest = await DeliveryRequest.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deliveryRequest) {
      return res.status(404).json({ success: false, message: 'Delivery request not found.' });
    }

    let orderPlaced = false;
    if (deliveryRequest.orderId) {
      const linked = await Order.findById(deliveryRequest.orderId).select('status');
      if (linked && linked.status !== 'PENDING_PAYMENT') {
        orderPlaced = true;
      }
    }

    return res.json({
      success: true,
      requestId: String(deliveryRequest._id),
      requestCode: deliveryRequest.requestCode,
      status: deliveryRequest.status,
      rejectionReason: deliveryRequest.status === 'REJECTED' ? deliveryRequest.rejectionReason : '',
      orderId: deliveryRequest.orderId ? String(deliveryRequest.orderId) : null,
      orderPlaced,
      subtotal: deliveryRequest.subtotal,
      deliveryCharge: deliveryRequest.deliveryCharge,
      discount: deliveryRequest.discount,
      totalAmount: deliveryRequest.totalAmount,
      preferredPaymentMethod: deliveryRequest.preferredPaymentMethod,
      updatedAt: deliveryRequest.updatedAt,
    });
  })
);

// ============================================================
// APPROVED CHECKOUT PAGE (Payment Selection: UPI / COD)
// ============================================================
router.get(
  '/checkout/:requestId',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.requestId)) {
      return res.redirect('/dashboard');
    }

    const deliveryRequest = await DeliveryRequest.findOne({
      _id: req.params.requestId,
      user: req.user._id,
    });

    if (!deliveryRequest) {
      return res.status(404).render('error', {
        title: 'Request Not Found',
        message: 'Delivery request not found.',
      });
    }

    // Never allow unapproved or rejected requests onto checkout
    if (deliveryRequest.status !== 'APPROVED') {
      return res.redirect(`/delivery-request/${deliveryRequest._id}`);
    }

    // If order is already placed (not PENDING_PAYMENT), send straight to live tracking
    let existingOrder = null;
    if (deliveryRequest.orderId) {
      existingOrder = await Order.findById(deliveryRequest.orderId);
      if (existingOrder && existingOrder.status !== 'PENDING_PAYMENT') {
        return res.redirect(`/order/${existingOrder._id}/confirmation`);
      }
    }

    res.render('checkout', {
      title: 'Complete Your Order',
      deliveryRequest,
      existingOrderId: existingOrder ? String(existingOrder._id) : '',
      user: req.user,
    });
  })
);

// ============================================================
// CREATE ORDER FROM APPROVED DELIVERY REQUEST (Idempotent)
// Never accepts unapproved requests or client-supplied totals.
// ============================================================
async function createOrderFromApprovedRequest(req, res) {
  const requestId = String(req.body?.requestId || '').trim();
  if (!requestId || !mongoose.isValidObjectId(requestId)) {
    return res.status(400).json({
      success: false,
      message: 'An approved delivery eligibility request is required before placing an order.',
    });
  }

  const deliveryRequest = await DeliveryRequest.findOne({
    _id: requestId,
    user: req.user._id,
  });

  if (!deliveryRequest) {
    return res.status(404).json({ success: false, message: 'Delivery request not found.' });
  }

  if (deliveryRequest.status !== 'APPROVED') {
    return res.status(403).json({
      success: false,
      message:
        deliveryRequest.status === 'REJECTED'
          ? 'This delivery request was declined by the restaurant.'
          : 'Your delivery request is still waiting for admin approval.',
    });
  }

  // Idempotent return if order already exists for this request
  if (deliveryRequest.orderId) {
    const existing = await Order.findById(deliveryRequest.orderId);
    if (existing) {
      return res.json({
        success: true,
        orderId: String(existing._id),
        alreadyPlaced: existing.status !== 'PENDING_PAYMENT',
        redirect: `/order/${existing._id}/confirmation`,
      });
    }
  }

  const existingByRef = await Order.findOne({ deliveryRequest: deliveryRequest._id });
  if (existingByRef) {
    deliveryRequest.orderId = existingByRef._id;
    await deliveryRequest.save();
    return res.json({
      success: true,
      orderId: String(existingByRef._id),
      alreadyPlaced: existingByRef.status !== 'PENDING_PAYMENT',
      redirect: `/order/${existingByRef._id}/confirmation`,
    });
  }

  // Create new order using locked server-side snapshots from DeliveryRequest
  try {
    const order = await Order.create({
      user: req.user._id,
      deliveryRequest: deliveryRequest._id,
      items: deliveryRequest.items,
      subtotal: deliveryRequest.subtotal,
      deliveryCharge: deliveryRequest.deliveryCharge,
      discount: deliveryRequest.discount,
      totalAmount: deliveryRequest.totalAmount,
      deliveryAddress: deliveryRequest.deliveryAddress,
      eligibilityZoneLabel: deliveryRequest.zoneLabel || 'Standard',
      payment: {
        provider: deliveryRequest.preferredPaymentMethod || 'upi',
        amount: deliveryRequest.totalAmount,
        status: 'created',
      },
      status: 'PENDING_PAYMENT',
    });

    deliveryRequest.orderId = order._id;
    await deliveryRequest.save();

    return res.json({
      success: true,
      orderId: String(order._id),
      alreadyPlaced: false,
    });
  } catch (err) {
    // Handle concurrent duplicate-click race cleanly
    if (err.code === 11000) {
      const existing = await Order.findOne({ deliveryRequest: deliveryRequest._id });
      if (existing) {
        return res.json({
          success: true,
          orderId: String(existing._id),
          alreadyPlaced: existing.status !== 'PENDING_PAYMENT',
          redirect: `/order/${existing._id}/confirmation`,
        });
      }
    }
    throw err;
  }
}

router.post('/api/orders/create-from-request', requireAuth, asyncHandler(createOrderFromApprovedRequest));
router.post('/api/orders/create', requireAuth, asyncHandler(createOrderFromApprovedRequest));

// ============================================================
// ORDER CONFIRMATION & LIVE COOKING TRACKER PAGE
// ============================================================
router.get(
  '/order/:id/confirmation',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.redirect('/dashboard');
    }

    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!order) {
      return res.redirect('/dashboard');
    }

    res.render('confirmation', {
      title: 'Order Confirmation',
      order,
      ownerPhone: process.env.OWNER_PHONE,
      user: req.user,
    });
  })
);

// ============================================================
// LIVE ORDER STATUS POLLING API (Customer Only)
// ============================================================
router.get(
  '/api/orders/:id/status',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid order ID.' });
    }

    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    }).select('status payment rejectionReason updatedAt');

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    return res.json({
      success: true,
      orderId: String(order._id),
      status: order.status,
      paymentStatus: order.payment?.status || 'created',
      paymentProvider: order.payment?.provider || 'cod',
      rejectionReason: order.rejectionReason || '',
      updatedAt: order.updatedAt,
    });
  })
);

// ============================================================
// MY ORDERS (+ Recent Delivery Requests)
// ============================================================
router.get(
  '/orders',
  requireAuth,
  asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const perPage = 10;

    const [orders, total, recentRequests] = await Promise.all([
      Order.find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .skip((page - 1) * perPage)
        .limit(perPage),
      Order.countDocuments({ user: req.user._id }),
      DeliveryRequest.find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .limit(5),
    ]);

    res.render('orders', {
      title: 'My Orders',
      orders,
      recentRequests,
      page,
      totalPages: Math.ceil(total / perPage),
    });
  })
);

// ============================================================
// BILL VIEW
// ============================================================
router.get(
  '/bill/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).render('error', { title: 'Bill unavailable', message: 'Invalid order ID.' });
    }

    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!order || order.status === 'PENDING_PAYMENT') {
      return res.status(404).render('error', {
        title: 'Bill unavailable',
        message: 'Bill is available only after an order has been placed.',
      });
    }

    res.render('bill', {
      title: 'Bill',
      order,
      user: req.user,
    });
  })
);

// ============================================================
// BILL DOWNLOAD
// ============================================================
router.get(
  '/bill/:id/download',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).send('Invalid order ID.');
    }

    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!order || order.status === 'PENDING_PAYMENT') {
      return res.status(404).send('Bill is available only after an order has been placed.');
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="bill-${order._id}.pdf"`);

    streamBillPdf(order, req.user, res);
  })
);

module.exports = router;
