const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const asyncHandler = require('express-async-handler');
const mongoose = require('mongoose');

const Admin = require('../models/Admin');
const Food = require('../models/Food');
const Order = require('../models/Order');
const Review = require('../models/Review');
const DeliveryZone = require('../models/DeliveryZone');
const DeliveryRequest = require('../models/DeliveryRequest');
const { requireAdmin } = require('../middleware/adminAuth');
const { authLimiter } = require('../middleware/rateLimiter');
const { sendOrderNotificationEmail } = require('../utils/emailService');

const router = express.Router();
function issueAdminToken(res, admin) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in server environment.');
  }

  const token = jwt.sign(
    {
      id: admin._id.toString(),
      username: admin.username,
      role: 'admin',
    },
    secret,
    {
      expiresIn: '1d',
      audience: 'admin',
    }
  );

  res.cookie('admin_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  });
}

// ---------- Image upload config ----------

const cloudinary = require('../config/cloudinary');
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(jpe?g|png|webp)$/i.test(file.originalname);
    cb(ok ? null : new Error('Only JPG, PNG, or WEBP images are allowed.'), ok);
  },
});

function uploadImageToCloudinary(file) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'hotel-little-jappan/foods', resource_type: 'image' },
      (error, result) => {
        if (error) return reject(error);
        resolve(result.secure_url);
      }
    );
    stream.end(file.buffer);
  });
}



// ---------- Admin auth ----------
router.get('/admin/login', (req, res) => res.render('admin/login', { title: 'Admin Login' }));

router.post(
  '/api/admin/login',
  authLimiter,
  asyncHandler(async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Please enter both username and password.' });
    }
    const admin = await Admin.findOne({ username: String(username).trim() });
    if (!admin || !(await admin.verifyPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid admin credentials.' });
    }
    issueAdminToken(res, admin);
    res.json({ success: true, redirect: '/admin' });
  })
);

router.post('/api/admin/logout', (req, res) => {
  res.clearCookie('admin_token', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
  res.json({ success: true, redirect: '/admin/login' });
});

// ---------- Feature 3: Admin Analytics Dashboard ----------
router.get(
  '/admin',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { startDate, endDate } = req.query;

    // Optional date range filter
    const dateMatch = {};
    if (startDate) {
      dateMatch.createdAt = dateMatch.createdAt || {};
      dateMatch.createdAt.$gte = new Date(startDate);
    }
    if (endDate) {
      dateMatch.createdAt = dateMatch.createdAt || {};
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      dateMatch.createdAt.$lte = end;
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    // Parallel metric queries
    const [
      foodCount,
      totalOrders,
      paidOrdersCount,
      pendingOrdersCount,
      cancelledOrdersCount,
      totalRevenueAgg,
      todayOrdersCount,
      todayRevenueAgg,
      monthOrdersCount,
      monthRevenueAgg,
      bestSellers,
      recentOrders,
      dailySalesAgg,
      totalReviewsCount,
      pendingDeliveryRequestsCount,
      pendingRequests,
    ] = await Promise.all([
      Food.countDocuments(),
      Order.countDocuments(dateMatch),
      Order.countDocuments({ ...dateMatch, 'payment.status': 'paid' }),
      Order.countDocuments({ ...dateMatch, status: { $in: ['PENDING_PAYMENT', 'PAYMENT_VERIFICATION_PENDING'] } }),
      Order.countDocuments({ ...dateMatch, status: 'CANCELLED' }),
      Order.aggregate([
        { $match: { ...dateMatch, 'payment.status': 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.countDocuments({ createdAt: { $gte: startOfToday } }),
      Order.aggregate([
        { $match: { createdAt: { $gte: startOfToday }, 'payment.status': 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.countDocuments({ createdAt: { $gte: startOfMonth } }),
      Order.aggregate([
        { $match: { createdAt: { $gte: startOfMonth }, 'payment.status': 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.aggregate([
        { $match: { 'payment.status': 'paid' } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.food',
            name: { $first: '$items.name' },
            totalQuantity: { $sum: '$items.quantity' },
            totalRevenue: { $sum: '$items.lineTotal' },
          },
        },
        { $sort: { totalQuantity: -1 } },
        { $limit: 5 },
      ]),
      Order.find(dateMatch)
        .populate('user', 'username phone email')
        .sort({ createdAt: -1 })
        .limit(6),
      Order.aggregate([
        { $match: { createdAt: { $gte: sevenDaysAgo }, 'payment.status': 'paid' } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            sales: { $sum: '$totalAmount' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Review.countDocuments(),
      DeliveryRequest.countDocuments({ status: 'PENDING' }),
      DeliveryRequest.find({ status: 'PENDING' }).sort({ createdAt: -1 }).limit(5),
    ]);

    const totalRevenue = totalRevenueAgg[0] ? totalRevenueAgg[0].total : 0;
    const todayRevenue = todayRevenueAgg[0] ? todayRevenueAgg[0].total : 0;
    const monthlyRevenue = monthRevenueAgg[0] ? monthRevenueAgg[0].total : 0;

    // Fill last 7 days chart array
    const chartDays = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const dayLabel = d.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
      const found = dailySalesAgg.find((s) => s._id === dateStr);
      chartDays.push({
        date: dateStr,
        label: dayLabel,
        sales: found ? found.sales : 0,
        orders: found ? found.orders : 0,
      });
    }

    const maxChartSales = Math.max(1, ...chartDays.map((d) => d.sales));

    res.render('admin/dashboard', {
      title: 'Admin Dashboard',
      stats: {
        foodCount,
        totalOrders,
        paidOrdersCount,
        pendingOrdersCount,
        cancelledOrdersCount,
        totalRevenue,
        todayOrdersCount,
        todayRevenue,
        monthOrdersCount,
        monthlyRevenue,
        totalReviewsCount,
        pendingDeliveryRequestsCount,
      },
      pendingRequests,
      bestSellers,
      recentOrders,
      chartDays,
      maxChartSales,
      dateFilter: {
        startDate: startDate || '',
        endDate: endDate || '',
      },
    });
  })
);

// ---------- Food management ----------
router.get(
  '/admin/foods',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const foods = await Food.find().sort({ createdAt: -1 });
    res.render('admin/foods', { title: 'Manage Foods', foods });
  })
);

router.post(
  '/api/admin/foods',
  requireAdmin,
  upload.single('image'),
  asyncHandler(async (req, res) => {
    const { name, description, price, category, isVeg } = req.body;
    if (!name || price === undefined) {
      return res.status(400).json({ success: false, message: 'Name and price are required.' });
    }
    const food = await Food.create({
      name,
      description,
      category: category || 'General',
      isVeg: isVeg === 'true' || isVeg === true,
      price: Number(price),
      image: req.file ? await uploadImageToCloudinary(req.file) : undefined,
      createdBy: req.admin._id,
    });
    res.json({ success: true, food });
  })
);

router.put(
  '/api/admin/foods/:id',
  requireAdmin,
  upload.single('image'),
  asyncHandler(async (req, res) => {
    const food = await Food.findById(req.params.id);
    if (!food) return res.status(404).json({ success: false, message: 'Food not found.' });

    const { name, description, price, category, available, isVeg } = req.body;
    if (name !== undefined) food.name = name;
    if (description !== undefined) food.description = description;
    if (category !== undefined) food.category = category;
    if (price !== undefined) food.price = Number(price);
    if (available !== undefined) food.available = available === 'true' || available === true;
    if (isVeg !== undefined) food.isVeg = isVeg === 'true' || isVeg === true;
    if (req.file) food.image = await uploadImageToCloudinary(req.file);

    await food.save();
    res.json({ success: true, food });
  })
);

router.patch(
  '/api/admin/foods/:id/availability',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const food = await Food.findById(req.params.id);
    if (!food) return res.status(404).json({ success: false, message: 'Food not found.' });
    food.available = !!req.body.available;
    await food.save();
    res.json({ success: true, food });
  })
);

router.delete(
  '/api/admin/foods/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await Food.findByIdAndDelete(req.params.id);
    await Review.deleteMany({ food: req.params.id });
    res.json({ success: true });
  })
);

// ---------- Order management ----------
router.get(
  '/admin/orders',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const statusFilter = req.query.status;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const perPage = 20;
    const query = statusFilter ? { status: statusFilter } : {};

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('user', 'username phone email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * perPage)
        .limit(perPage),
      Order.countDocuments(query),
    ]);

    res.render('admin/orders', {
      title: 'Orders',
      orders,
      statusFilter: statusFilter || '',
      page,
      totalPages: Math.ceil(total / perPage),
    });
  })
);

const VALID_STATUSES = [
  'PENDING_PAYMENT',
  'PAYMENT_VERIFICATION_PENDING',
  'PLACED',
  'PAID',
  'ACCEPTED',
  'REJECTED',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
];

router.patch(
  '/api/admin/orders/:id/status',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { status } = req.body;
    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status.' });
    }
    const order = await Order.findById(req.params.id).populate('user');
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

    order.status = status;
    await order.save();

    // Trigger customer email notification asynchronously
    if (order.user) {
      const notifType = status === 'CANCELLED' ? 'ORDER_CANCELLED' : 'STATUS_UPDATED';
      sendOrderNotificationEmail({ order, user: order.user, type: notifType }).catch(() => {});
    }

    res.json({ success: true, order });
  })
);

router.patch(
  '/api/admin/orders/:id/verify-payment',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const order = await Order.findById(req.params.id).populate('user');
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

    order.payment.status = 'paid';
    order.payment.paidAt = new Date();
    if (['PENDING_PAYMENT', 'PAYMENT_VERIFICATION_PENDING', 'PLACED'].includes(order.status)) {
      order.status = 'PAID';
    }
    await order.save();

    // Trigger payment confirmation email asynchronously
    if (order.user) {
      sendOrderNotificationEmail({ order, user: order.user, type: 'PAYMENT_CONFIRMED' }).catch(() => {});
    }

    res.json({ success: true, order });
  })
);

// ---------- Feature 2: Review Moderation ----------
router.get(
  '/admin/reviews',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const statusFilter = req.query.status;
    const query = statusFilter ? { status: statusFilter } : {};

    const reviews = await Review.find(query)
      .populate('user', 'username email phone')
      .populate('food', 'name image price')
      .sort({ createdAt: -1 });

    res.render('admin/reviews', {
      title: 'Review Moderation',
      reviews,
      statusFilter: statusFilter || 'all',
    });
  })
);

router.patch(
  '/api/admin/reviews/:id/status',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { status } = req.body;
    if (!['approved', 'hidden'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status. Must be approved or hidden.' });
    }

    const review = await Review.findById(req.params.id);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found.' });

    review.status = status;
    await review.save();

    // Recalculate average rating & review count for the food item
    const stats = await Review.aggregate([
      { $match: { food: review.food, status: 'approved' } },
      { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);

    const food = await Food.findById(review.food);
    if (food) {
      food.rating = stats[0] ? Math.round(stats[0].avgRating * 10) / 10 : 0;
      food.totalReviews = stats[0] ? stats[0].count : 0;
      await food.save();
    }

    res.json({ success: true, review, updatedRating: food?.rating, updatedTotalReviews: food?.totalReviews });
  })
);

router.delete(
  '/api/admin/reviews/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const review = await Review.findById(req.params.id);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found.' });

    const foodId = review.food;
    await Review.findByIdAndDelete(req.params.id);

    // Recalculate average rating & review count
    const stats = await Review.aggregate([
      { $match: { food: foodId, status: 'approved' } },
      { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);

    const food = await Food.findById(foodId);
    if (food) {
      food.rating = stats[0] ? Math.round(stats[0].avgRating * 10) / 10 : 0;
      food.totalReviews = stats[0] ? stats[0].count : 0;
      await food.save();
    }

    res.json({ success: true });
  })
);

// ---------- Delivery zone settings ----------
router.get(
  '/admin/settings/delivery-zones',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const zones = await DeliveryZone.find().sort({ minAmount: 1 });
    res.render('admin/delivery-zones', { title: 'Delivery Zones', zones });
  })
);

router.post(
  '/api/admin/delivery-zones',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { label, minAmount, maxDistanceKm, districtRestriction } = req.body;
    const zone = await DeliveryZone.create({
      label,
      minAmount: Number(minAmount),
      maxDistanceKm: Number(maxDistanceKm),
      districtRestriction: districtRestriction || '',
    });
    res.json({ success: true, zone });
  })
);

router.put(
  '/api/admin/delivery-zones/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const zone = await DeliveryZone.findById(req.params.id);
    if (!zone) return res.status(404).json({ success: false, message: 'Zone not found.' });
    const { label, minAmount, maxDistanceKm, districtRestriction, active } = req.body;
    if (label !== undefined) zone.label = label;
    if (minAmount !== undefined) zone.minAmount = Number(minAmount);
    if (maxDistanceKm !== undefined) zone.maxDistanceKm = Number(maxDistanceKm);
    if (districtRestriction !== undefined) zone.districtRestriction = districtRestriction;
    if (active !== undefined) zone.active = active === 'true' || active === true;
    await zone.save();
    res.json({ success: true, zone });
  })
);

router.delete(
  '/api/admin/delivery-zones/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await DeliveryZone.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  })
);

// ---------- Kitchen Dashboard ----------
router.get(
  '/admin/kitchen',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const activeStatuses = ['PLACED', 'PAID', 'PAYMENT_VERIFICATION_PENDING', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY'];
    const [activeOrders, newCount] = await Promise.all([
      Order.find({ status: { $in: activeStatuses } })
        .populate('user', 'username phone email')
        .sort({ createdAt: -1 })
        .limit(100),
      Order.countDocuments({ status: { $in: ['PLACED', 'PAID', 'PAYMENT_VERIFICATION_PENDING'] } }),
    ]);
    res.render('admin/kitchen', { title: 'Kitchen Dashboard', activeOrders, newCount });
  })
);

// GET new orders for polling (returns JSON)
router.get(
  '/api/admin/kitchen/new-orders',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const since = req.query.since ? new Date(req.query.since) : new Date(Date.now() - 5 * 60 * 1000);
    const orders = await Order.find({
      status: { $in: ['PLACED', 'PAID', 'PAYMENT_VERIFICATION_PENDING'] },
      createdAt: { $gte: since },
    })
      .populate('user', 'username phone')
      .sort({ createdAt: -1 });
    res.json({ success: true, orders, count: orders.length, serverTime: new Date().toISOString() });
  })
);

// Accept order
router.patch(
  '/api/admin/orders/:id/accept',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const order = await Order.findById(req.params.id).populate('user');
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
    if (!['PLACED', 'PAID', 'PAYMENT_VERIFICATION_PENDING'].includes(order.status)) {
      return res.status(409).json({ success: false, message: 'Order cannot be accepted in its current state.' });
    }
    order.status = 'ACCEPTED';
    await order.save();
    if (order.user) {
      sendOrderNotificationEmail({ order, user: order.user, type: 'STATUS_UPDATED' }).catch(() => {});
    }
    res.json({ success: true, order });
  })
);

// Reject order (supports PATCH and POST)
async function handleRejectOrder(req, res) {
  const order = await Order.findById(req.params.id).populate('user');
  if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
  if (!['PLACED', 'PAID', 'PAYMENT_VERIFICATION_PENDING', 'ACCEPTED'].includes(order.status)) {
    return res.status(409).json({ success: false, message: 'Order cannot be rejected in its current state.' });
  }
  const reason = (req.body.reason || '').trim();
  order.status = 'REJECTED';
  order.rejectionReason = reason || 'Rejected by kitchen.';
  await order.save();
  if (order.user) {
    sendOrderNotificationEmail({ order, user: order.user, type: 'ORDER_CANCELLED' }).catch(() => {});
  }
  res.json({ success: true, order });
}
router.patch('/api/admin/orders/:id/reject', requireAdmin, asyncHandler(handleRejectOrder));
router.post('/api/admin/orders/:id/reject', requireAdmin, asyncHandler(handleRejectOrder));

// ---------- Order Receipt (printable) ----------
router.get(
  '/admin/orders/:id/receipt',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const order = await Order.findById(req.params.id).populate('user', 'username phone email');
    if (!order) return res.status(404).render('error', { title: 'Not Found', message: 'Order not found.' });
    res.render('admin/receipt', { title: `Receipt #${String(order._id).slice(-6).toUpperCase()}`, order });
  })
);

// ============================================================
// FEATURE 2: SECURE READ-ONLY MONGODB DATABASE VIEWER
// ============================================================

const SENSITIVE_KEY_REGEX = /(password|passwordhash|otp|token|secret|credential|serviceaccount|refreshtoken|apikey|salt|hash|private)/i;

function maskSensitiveData(obj) {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(maskSensitiveData);
  if (obj instanceof Date) return obj.toISOString();
  if (obj instanceof mongoose.Types.ObjectId) return String(obj);
  if (typeof obj !== 'object') return obj;

  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEY_REGEX.test(key)) {
      result[key] = '•••••••• [MASKED]';
    } else if (value && typeof value === 'object') {
      result[key] = maskSensitiveData(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

async function getAllowedCollections() {
  if (mongoose.connection.readyState !== 1) {
    const connectDB = require('../config/db');
    await connectDB();
  }
  const db = mongoose.connection.db;
  const list = await db.listCollections().toArray();
  return list
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.'))
    .sort();
}

// 1. Database Viewer Dashboard Page
router.get(
  '/admin/database',
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (mongoose.connection.readyState !== 1) {
      const connectDB = require('../config/db');
      await connectDB();
    }
    const db = mongoose.connection.db;
    const colNames = await getAllowedCollections();

    const collectionsWithCounts = await Promise.all(
      colNames.map(async (name) => {
        try {
          const count = await db.collection(name).countDocuments();
          return { name, count };
        } catch (_) {
          return { name, count: 0 };
        }
      })
    );

    const totalDocs = collectionsWithCounts.reduce((sum, c) => sum + c.count, 0);

    console.log(
      `[audit][db-viewer] Admin ${req.admin.username} (${req.admin._id}) accessed Database Viewer at ${new Date().toISOString()}`
    );

    res.render('admin/database', {
      title: 'Database Viewer',
      hotelName: process.env.HOTEL_NAME || 'Hotel Little Jappan',
      dbName: db.databaseName || mongoose.connection.name || 'hotel_little_jappan',
      status: mongoose.connection.readyState === 1 ? 'Connected (Active)' : 'Disconnected',
      collections: collectionsWithCounts,
      totalCollections: colNames.length,
      totalDocs,
    });
  })
);

// 2. API: List Collections with counts
router.get(
  '/api/admin/database/collections',
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (mongoose.connection.readyState !== 1) {
      const connectDB = require('../config/db');
      await connectDB();
    }
    const db = mongoose.connection.db;
    const colNames = await getAllowedCollections();

    const collectionsWithCounts = await Promise.all(
      colNames.map(async (name) => {
        try {
          const count = await db.collection(name).countDocuments();
          return { name, count };
        } catch (_) {
          return { name, count: 0 };
        }
      })
    );

    console.log(
      `[audit][db-viewer] Admin ${req.admin.username} (${req.admin._id}) listed collections at ${new Date().toISOString()}`
    );

    res.json({
      success: true,
      dbName: db.databaseName || mongoose.connection.name,
      status: 'Connected',
      collections: collectionsWithCounts,
    });
  })
);

// 3. API: Paginated Collection Records with search
router.get(
  '/api/admin/database/collections/:name',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const colName = req.params.name;
    const allowed = await getAllowedCollections();

    if (!allowed.includes(colName)) {
      return res.status(400).json({ success: false, message: 'Invalid or restricted collection name.' });
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 15));
    const search = (req.query.search || '').trim();

    const db = mongoose.connection.db;
    const col = db.collection(colName);

    let filter = {};
    if (search) {
      if (mongoose.isValidObjectId(search)) {
        filter = { _id: new mongoose.Types.ObjectId(search) };
      } else {
        const sample = await col.findOne();
        if (sample) {
          const stringFields = Object.keys(sample).filter(
            (k) => typeof sample[k] === 'string' && !SENSITIVE_KEY_REGEX.test(k)
          );
          if (stringFields.length > 0) {
            const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            filter = {
              $or: stringFields.map((f) => ({
                [f]: { $regex: escaped, $options: 'i' },
              })),
            };
          } else {
            filter = { _id: null };
          }
        }
      }
    }

    const total = await col.countDocuments(filter);
    const docs = await col
      .find(filter)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    const sanitizedDocs = docs.map((doc) => maskSensitiveData(doc));

    const fieldSet = new Set(['_id']);
    sanitizedDocs.forEach((d) => {
      Object.keys(d).forEach((k) => {
        if (!SENSITIVE_KEY_REGEX.test(k)) fieldSet.add(k);
      });
    });
    const fields = Array.from(fieldSet).slice(0, 6);

    console.log(
      `[audit][db-viewer] Admin ${req.admin.username} (${req.admin._id}) queried collection '${colName}' (page ${page}) at ${new Date().toISOString()}`
    );

    res.json({
      success: true,
      collection: colName,
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1,
      limit,
      fields,
      records: sanitizedDocs,
    });
  })
);

// 4. API: View Single Document Details (Masked)
router.get(
  '/api/admin/database/collections/:name/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const colName = req.params.name;
    const docId = req.params.id;
    const allowed = await getAllowedCollections();

    if (!allowed.includes(colName)) {
      return res.status(400).json({ success: false, message: 'Invalid or restricted collection name.' });
    }

    if (!mongoose.isValidObjectId(docId)) {
      return res.status(400).json({ success: false, message: 'Invalid MongoDB ObjectId format.' });
    }

    const db = mongoose.connection.db;
    const doc = await db.collection(colName).findOne({ _id: new mongoose.Types.ObjectId(docId) });

    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    const sanitized = maskSensitiveData(doc);

    console.log(
      `[audit][db-viewer] Admin ${req.admin.username} (${req.admin._id}) viewed document ${docId} in '${colName}' at ${new Date().toISOString()}`
    );

    res.json({
      success: true,
      collection: colName,
      document: sanitized,
    });
  })
);

// ============================================================
// DELIVERY APPROVAL REQUESTS (ADMIN-ONLY)
// ============================================================

// 1. Render Delivery Approval Requests Page
router.get(
  '/admin/delivery-requests',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const statusFilter = ['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status)
      ? req.query.status
      : '';
    const search = String(req.query.search || '').trim();

    const query = {};
    if (statusFilter) query.status = statusFilter;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { requestCode: { $regex: escaped, $options: 'i' } },
        { 'customerSnapshot.username': { $regex: escaped, $options: 'i' } },
        { 'customerSnapshot.phone': { $regex: escaped, $options: 'i' } },
        { 'customerSnapshot.email': { $regex: escaped, $options: 'i' } },
        { 'deliveryAddress.address': { $regex: escaped, $options: 'i' } },
        { 'deliveryAddress.village': { $regex: escaped, $options: 'i' } },
        { 'deliveryAddress.district': { $regex: escaped, $options: 'i' } },
        { 'deliveryAddress.pincode': { $regex: escaped, $options: 'i' } },
      ];
    }

    const [requests, pendingCount, approvedCount, rejectedCount] = await Promise.all([
      DeliveryRequest.find(query)
        .populate('orderId', 'status payment totalAmount')
        .sort({ createdAt: -1 })
        .limit(100),
      DeliveryRequest.countDocuments({ status: 'PENDING' }),
      DeliveryRequest.countDocuments({ status: 'APPROVED' }),
      DeliveryRequest.countDocuments({ status: 'REJECTED' }),
    ]);

    res.render('admin/delivery-requests', {
      title: 'Delivery Approval Requests',
      requests,
      statusFilter,
      search,
      counts: {
        all: pendingCount + approvedCount + rejectedCount,
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
      },
    });
  })
);

// 2. API: Pending Summary for Live Admin Notifications
router.get(
  '/api/admin/delivery-requests/pending-summary',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [pendingCount, requests] = await Promise.all([
      DeliveryRequest.countDocuments({ status: 'PENDING' }),
      DeliveryRequest.find({ status: 'PENDING' }).sort({ createdAt: -1 }).limit(10),
    ]);

    res.json({
      success: true,
      pendingCount,
      requests: requests.map((r) => ({
        id: String(r._id),
        requestCode: r.requestCode,
        customer: r.customerSnapshot,
        deliveryAddress: r.deliveryAddress,
        items: r.items,
        subtotal: r.subtotal,
        deliveryCharge: r.deliveryCharge,
        discount: r.discount,
        totalAmount: r.totalAmount,
        preferredPaymentMethod: r.preferredPaymentMethod,
        createdAt: r.createdAt,
      })),
    });
  })
);

// 3. API: Accept Delivery Request
router.patch(
  '/api/admin/delivery-requests/:id/approve',
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid delivery request ID.' });
    }

    const existing = await DeliveryRequest.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Delivery request not found.' });
    }
    if (existing.status !== 'PENDING') {
      return res.status(409).json({
        success: false,
        message: `This request has already been ${existing.status.toLowerCase()}.`,
      });
    }

    const updated = await DeliveryRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'PENDING' },
      {
        $set: {
          status: 'APPROVED',
          adminDecision: {
            decidedBy: req.admin._id,
            decidedByUsername: req.admin.username,
            decidedAt: new Date(),
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({ success: false, message: 'Request was already processed.' });
    }

    res.json({
      success: true,
      message: `Delivery request #${updated.requestCode} approved.`,
      request: updated,
    });
  })
);

// 4. API: Reject Delivery Request (Reason Required)
router.patch(
  '/api/admin/delivery-requests/:id/reject',
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid delivery request ID.' });
    }

    const reason = String(req.body?.reason || '').trim();
    if (!reason || reason.length < 3) {
      return res.status(400).json({
        success: false,
        message: 'A valid rejection reason is required (minimum 3 characters).',
      });
    }

    const existing = await DeliveryRequest.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Delivery request not found.' });
    }
    if (existing.status !== 'PENDING') {
      return res.status(409).json({
        success: false,
        message: `This request has already been ${existing.status.toLowerCase()}.`,
      });
    }

    const updated = await DeliveryRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'PENDING' },
      {
        $set: {
          status: 'REJECTED',
          rejectionReason: reason.slice(0, 300),
          adminDecision: {
            decidedBy: req.admin._id,
            decidedByUsername: req.admin.username,
            decidedAt: new Date(),
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({ success: false, message: 'Request was already processed.' });
    }

    res.json({
      success: true,
      message: `Delivery request #${updated.requestCode} rejected.`,
      request: updated,
    });
  })
);

module.exports = router;
