/**
 * End-to-end integration & security test for the Smart Order Approval & UPI QR Upgrade:
 * Tests real Express routes + MongoDB Atlas (and cleans up all test documents afterward).
 */

require('dotenv').config();
const assert = require('assert');
const http = require('http');
const ejs = require('ejs');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

const app = require('../server');
const connectDB = require('../config/db');
const User = require('../models/User');
const Admin = require('../models/Admin');
const Food = require('../models/Food');
const Order = require('../models/Order');
const DeliveryRequest = require('../models/DeliveryRequest');

let server;
let baseUrl;
let passed = 0;
let total = 0;

function check(cond, msg) {
  total += 1;
  if (!cond) {
    console.error(`  ❌ FAIL: ${msg}`);
    throw new Error(msg);
  }
  passed += 1;
  console.log(`  ✅ PASS: ${msg}`);
}

async function reqJson(method, urlPath, { body, cookie, headers = {} } = {}) {
  const res = await fetch(baseUrl + urlPath, {
    method,
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

async function run() {
  console.log('\n======================================================');
  console.log('🧪 SMART ORDER APPROVAL, UPI QR & ANIMATION TEST SUITE');
  console.log('======================================================\n');

  await connectDB();

  // 1. Validate EJS rendering & inline <script> syntax across all new/updated views
  console.log('--- 1. Validating EJS rendering & inline JS syntax ---');
  const rootDir = path.resolve(__dirname, '..');
  const viewFixtures = [
    {
      file: 'views/cart.ejs',
      data: { title: 'Shopping Cart', hotelName: 'HOTEL LITTLE JAPPAN', currentUser: { username: 'Test', savedAddress: {} }, user: { username: 'Test', phone: '+919876543210', savedAddress: {} } },
    },
    {
      file: 'views/order.ejs',
      data: { title: 'Your Order', hotelName: 'HOTEL LITTLE JAPPAN', currentUser: { username: 'Test' }, user: { username: 'Test', phone: '+919876543210', savedAddress: {} }, food: { _id: '670000000000000000000001', name: 'Chicken Biryani', price: 180, image: '/images/food-placeholder.svg' }, quantity: 2 },
    },
    {
      file: 'views/delivery-request.ejs',
      data: {
        title: 'Delivery Eligibility Status',
        hotelName: 'HOTEL LITTLE JAPPAN',
        currentUser: { username: 'Test' },
        user: { username: 'Test', phone: '+919876543210' },
        linkedOrder: null,
        deliveryRequest: {
          _id: '670000000000000000000010',
          requestCode: 'REQ-ABC123',
          status: 'PENDING',
          deliveryAddress: { address: '12 Main St', street: 'Bus Stand', village: 'Alangulam', district: 'Tenkasi', pincode: '627851' },
          items: [{ name: 'Chicken Biryani', quantity: 2, unitPrice: 180, lineTotal: 360 }],
          subtotal: 360,
          deliveryCharge: 30,
          discount: 0,
          totalAmount: 390,
          rejectionReason: '',
        },
      },
    },
    {
      file: 'views/checkout.ejs',
      data: {
        title: 'Complete Your Order',
        hotelName: 'HOTEL LITTLE JAPPAN',
        currentUser: { username: 'Test' },
        user: { username: 'Test', phone: '+919876543210' },
        existingOrderId: '',
        deliveryRequest: {
          _id: '670000000000000000000010',
          requestCode: 'REQ-ABC123',
          status: 'APPROVED',
          preferredPaymentMethod: 'upi',
          zoneLabel: 'Alangulam',
          customerSnapshot: { username: 'Test', phone: '+919876543210' },
          deliveryAddress: { address: '12 Main St', street: 'Bus Stand', village: 'Alangulam', district: 'Tenkasi', pincode: '627851' },
          items: [{ name: 'Chicken Biryani', quantity: 2, unitPrice: 180, lineTotal: 360, image: '/images/food-placeholder.svg' }],
          subtotal: 360,
          deliveryCharge: 30,
          discount: 0,
          totalAmount: 390,
        },
      },
    },
    {
      file: 'views/confirmation.ejs',
      data: {
        title: 'Order Confirmation',
        hotelName: 'HOTEL LITTLE JAPPAN',
        ownerPhone: '+919876543210',
        currentUser: { username: 'Test' },
        user: { username: 'Test', phone: '+919876543210' },
        order: {
          _id: '670000000000000000000020',
          status: 'PREPARING',
          totalAmount: 390,
          subtotal: 360,
          payment: { provider: 'upi', status: 'pending_verification' },
          deliveryAddress: { address: '12 Main St', village: 'Alangulam', district: 'Tenkasi', pincode: '627851', formattedAddress: '12 Main St, Alangulam, Tenkasi, 627851' },
          items: [{ name: 'Chicken Biryani', quantity: 2, lineTotal: 360 }],
        },
      },
    },
    {
      file: 'views/admin/delivery-requests.ejs',
      data: {
        title: 'Delivery Approval Requests',
        hotelName: 'HOTEL LITTLE JAPPAN',
        statusFilter: '',
        search: '',
        counts: { all: 1, pending: 1, approved: 0, rejected: 0 },
        requests: [
          {
            _id: '670000000000000000000010',
            requestCode: 'REQ-ABC123',
            status: 'PENDING',
            createdAt: new Date(),
            customerSnapshot: { username: 'Test', phone: '+919876543210', email: 'test@example.com' },
            deliveryAddress: { address: '12 Main St', street: '', village: 'Alangulam', district: 'Tenkasi', pincode: '627851' },
            items: [{ name: 'Chicken Biryani', quantity: 2, lineTotal: 360 }],
            subtotal: 360,
            deliveryCharge: 30,
            discount: 0,
            totalAmount: 390,
            zoneLabel: 'Alangulam',
            preferredPaymentMethod: 'upi',
          },
        ],
      },
    },
    {
      file: 'views/admin/kitchen.ejs',
      data: {
        title: 'Kitchen Dashboard',
        hotelName: 'HOTEL LITTLE JAPPAN',
        newCount: 1,
        activeOrders: [
          {
            _id: '670000000000000000000020',
            createdAt: new Date(),
            status: 'PREPARING',
            totalAmount: 390,
            payment: { provider: 'upi', status: 'pending_verification' },
            user: { username: 'Test', phone: '+919876543210' },
            deliveryAddress: { address: '12 Main St', village: 'Alangulam', pincode: '627851' },
            items: [{ name: 'Chicken Biryani', quantity: 2, lineTotal: 360 }],
          },
        ],
      },
    },
  ];

  for (const vf of viewFixtures) {
    const fullPath = path.join(rootDir, vf.file);
    const rendered = ejs.render(fs.readFileSync(fullPath, 'utf8'), vf.data, { filename: fullPath });
    check(rendered && rendered.length > 100 && !rendered.toLowerCase().includes('razorpay'), `${vf.file} renders cleanly with zero Razorpay references`);
    const scriptMatches = [...rendered.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    for (const m of scriptMatches) {
      new Function(m[1]);
    }
    check(true, `${vf.file} inline <script> blocks are valid JS`);
  }

  // 2. Start ephemeral HTTP server for real endpoint tests
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Create isolated test user, second test user, test admin, and test food
  const ts = Date.now();
  const user1 = new User({
    username: `u1_${ts}`,
    email: `u1_${ts}@example.com`,
    phone: `+9198${String(ts).slice(-8)}`,
    age: 24,
    emailVerified: true,
    isActive: true,
  });
  await user1.setPassword('TestPass123!');
  await user1.save();

  const user2 = new User({
    username: `u2_${ts}`,
    email: `u2_${ts}@example.com`,
    phone: `+9197${String(ts).slice(-8)}`,
    age: 24,
    emailVerified: true,
    isActive: true,
  });
  await user2.setPassword('TestPass123!');
  await user2.save();

  const adminUser = new Admin({ username: `adm_${ts}`, passwordHash: 'placeholder' });
  await adminUser.setPassword('AdminPass123!');
  await adminUser.save();

  const food = await Food.create({
    name: `Test Chicken Biryani ${ts}`,
    description: 'Fragrant test biryani',
    price: 200,
    category: 'Biryani',
    available: true,
    isVeg: false,
  });

  const user1Token = jwt.sign({ id: user1._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const user2Token = jwt.sign({ id: user2._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const adminToken = jwt.sign(
    { id: String(adminUser._id), username: adminUser.username, role: 'admin' },
    process.env.JWT_SECRET,
    { expiresIn: '1h', audience: 'admin' }
  );

  const user1Cookie = `token=${user1Token}`;
  const user2Cookie = `token=${user2Token}`;
  const adminCookie = `admin_token=${adminToken}`;

  const createdReqIds = [];
  const createdOrderIds = [];

  try {
    console.log('\n--- 2. Testing Security & Authorization ---');

    // Unauthenticated & Customer access to admin delivery request APIs
    const unauthSummary = await reqJson('GET', '/api/admin/delivery-requests/pending-summary');
    check(unauthSummary.status === 401, `Unauthenticated admin API access returns 401 (got ${unauthSummary.status})`);

    const custSummary = await reqJson('GET', '/api/admin/delivery-requests/pending-summary', { cookie: user1Cookie });
    check(custSummary.status === 403, `Customer accessing admin API receives 403 Forbidden (got ${custSummary.status})`);

    const custPage = await reqJson('GET', '/admin/delivery-requests', { cookie: user1Cookie });
    check(custPage.status === 403, `Customer accessing /admin/delivery-requests receives 403 Forbidden (got ${custPage.status})`);

    // Direct order creation without approval must fail
    const bypassOrder = await reqJson('POST', '/api/orders/create', {
      cookie: user1Cookie,
      body: { items: [{ foodId: String(food._id), quantity: 1 }], address: '12 St', village: 'Town', pincode: '627851' },
    });
    check(bypassOrder.status === 400, `Direct /api/orders/create without approved requestId is blocked (${bypassOrder.status})`);

    console.log('\n--- 3. Testing Delivery Eligibility Submission, Idempotency & Rejection ---');

    // Submit delivery request #1 (to be rejected)
    const idemp1 = `key_reject_${ts}`;
    const req1Res = await reqJson('POST', '/api/delivery-requests', {
      cookie: user1Cookie,
      body: {
        items: [{ foodId: String(food._id), quantity: 2 }],
        address: '44/A Far Road',
        street: 'Near Temple',
        village: 'Surandai',
        district: 'Tenkasi',
        pincode: '627859',
        preferredPaymentMethod: 'upi',
        idempotencyKey: idemp1,
      },
    });
    check(req1Res.status === 201 && req1Res.json?.status === 'PENDING', 'Customer delivery request saved with status PENDING');
    const req1Id = req1Res.json.requestId;
    createdReqIds.push(req1Id);
    check(req1Res.json.subtotal === 400 && req1Res.json.totalAmount > 400, 'Server computed subtotal & delivery total from DB');

    // Duplicate click with same idempotencyKey returns exact same requestId
    const req1Dup = await reqJson('POST', '/api/delivery-requests', {
      cookie: user1Cookie,
      body: {
        items: [{ foodId: String(food._id), quantity: 2 }],
        address: '44/A Far Road',
        village: 'Surandai',
        district: 'Tenkasi',
        pincode: '627859',
        idempotencyKey: idemp1,
      },
    });
    check(req1Dup.status === 200 && req1Dup.json?.requestId === req1Id, 'Duplicate submission with same idempotencyKey returns existing request (no duplicate)');

    // Another customer cannot view user1's delivery request
    const crossUserStatus = await reqJson('GET', `/api/delivery-requests/${req1Id}/status`, { cookie: user2Cookie });
    check(crossUserStatus.status === 404, `Other customer cannot read user1 request (${crossUserStatus.status})`);

    // Customer cannot approve their own request
    const selfApprove = await reqJson('PATCH', `/api/admin/delivery-requests/${req1Id}/approve`, { cookie: user1Cookie });
    check(selfApprove.status === 403, `Customer cannot approve own request (${selfApprove.status})`);

    // Cannot create order while request is PENDING
    const prematureOrder = await reqJson('POST', '/api/orders/create-from-request', {
      cookie: user1Cookie,
      body: { requestId: req1Id },
    });
    check(prematureOrder.status === 403, `Cannot create order while request is PENDING (${prematureOrder.status})`);

    // Reject without reason fails (400)
    const emptyReject = await reqJson('PATCH', `/api/admin/delivery-requests/${req1Id}/reject`, {
      cookie: adminCookie,
      body: { reason: '' },
    });
    check(emptyReject.status === 400, `Admin rejection without reason is rejected with 400`);

    // Reject with valid reason succeeds
    const rejectRes = await reqJson('PATCH', `/api/admin/delivery-requests/${req1Id}/reject`, {
      cookie: adminCookie,
      body: { reason: 'Road closed due to festival' },
    });
    check(rejectRes.status === 200 && rejectRes.json?.request?.status === 'REJECTED', 'Admin rejects delivery request with reason');

    // Re-approving an already rejected request fails (409)
    const reApprove = await reqJson('PATCH', `/api/admin/delivery-requests/${req1Id}/approve`, { cookie: adminCookie });
    check(reApprove.status === 409, `Already-rejected request cannot be re-approved (${reApprove.status})`);

    // Customer sees exact rejection reason without internal admin metadata
    const custStatusRejected = await reqJson('GET', `/api/delivery-requests/${req1Id}/status`, { cookie: user1Cookie });
    check(
      custStatusRejected.status === 200 &&
        custStatusRejected.json.status === 'REJECTED' &&
        custStatusRejected.json.rejectionReason === 'Road closed due to festival' &&
        !custStatusRejected.json.adminDecision,
      'Customer status poll receives exact rejection reason without leaking admin identity'
    );

    console.log('\n--- 4. Testing Approval -> Checkout -> UPI QR & COD -> Kitchen Flow ---');

    // Request #2 (to be approved & paid via UPI)
    const req2Res = await reqJson('POST', '/api/delivery-requests', {
      cookie: user1Cookie,
      body: {
        items: [{ foodId: String(food._id), quantity: 1 }],
        address: '14 Main Bazaar',
        village: 'Alangulam',
        district: 'Tenkasi',
        pincode: '627851',
        preferredPaymentMethod: 'upi',
        idempotencyKey: `key_upi_${ts}`,
      },
    });
    const req2Id = req2Res.json.requestId;
    createdReqIds.push(req2Id);

    // Admin sees it in pending summary
    const adminPending = await reqJson('GET', '/api/admin/delivery-requests/pending-summary', { cookie: adminCookie });
    check(
      adminPending.status === 200 && adminPending.json.requests.some((r) => r.id === req2Id),
      'Admin pending-summary notification endpoint includes new request'
    );

    // Admin approves request #2
    const approveRes = await reqJson('PATCH', `/api/admin/delivery-requests/${req2Id}/approve`, { cookie: adminCookie });
    check(approveRes.status === 200 && approveRes.json?.request?.status === 'APPROVED', 'Admin approves delivery request #2');

    // Refresh waiting screen as customer still shows APPROVED
    const waitingPage = await reqJson('GET', `/delivery-request/${req2Id}`, { cookie: user1Cookie });
    check(waitingPage.status === 200 && waitingPage.text.includes('DELIVERY APPROVED'), 'Waiting page survives refresh and renders DELIVERY APPROVED');

    // Checkout page renders
    const checkoutPage = await reqJson('GET', `/checkout/${req2Id}`, { cookie: user1Cookie });
    check(checkoutPage.status === 200 && checkoutPage.text.includes('UPI / Google Pay') && !checkoutPage.text.toLowerCase().includes('razorpay'), 'Checkout page renders UPI & COD without Razorpay');

    // Create order from approved request (and test duplicate clicks!)
    const [orderCall1, orderCall2] = await Promise.all([
      reqJson('POST', '/api/orders/create-from-request', { cookie: user1Cookie, body: { requestId: req2Id } }),
      reqJson('POST', '/api/orders/create-from-request', { cookie: user1Cookie, body: { requestId: req2Id } }),
    ]);
    check(orderCall1.status === 200 && orderCall2.status === 200 && orderCall1.json.orderId === orderCall2.json.orderId, 'Concurrent create-from-request calls return single Order ID without duplication');
    const orderId = orderCall1.json.orderId;
    createdOrderIds.push(orderId);

    // Test UPI QR generation edge cases: missing UPI_ID & invalid UPI_ID & valid UPI_ID
    const origUpiId = process.env.UPI_ID;
    try {
      process.env.UPI_ID = '';
      const missingUpiRes = await reqJson('GET', `/api/payment/upi/details?orderId=${orderId}`, { cookie: user1Cookie });
      check(missingUpiRes.status === 503 && missingUpiRes.json?.code === 'UPI_NOT_CONFIGURED' && missingUpiRes.json?.message !== 'Something went wrong.', 'Missing UPI_ID returns helpful configuration message (never generic error)');

      process.env.UPI_ID = 'invalid-upi-no-at';
      const invalidUpiRes = await reqJson('GET', `/api/payment/upi/details?orderId=${orderId}`, { cookie: user1Cookie });
      check(invalidUpiRes.status === 503 && invalidUpiRes.json?.code === 'UPI_INVALID_CONFIG', 'Invalid UPI_ID format returns helpful invalid config message');

      process.env.UPI_ID = origUpiId || 'restaurant@okaxis';
      const validUpiGet = await reqJson('GET', `/api/payment/upi/details?orderId=${orderId}`, { cookie: user1Cookie });
      check(
        validUpiGet.status === 200 &&
          validUpiGet.json?.upiAvailable === true &&
          validUpiGet.json?.qrCodeDataUrl?.startsWith('data:image/png;base64,') &&
          validUpiGet.json?.upiUri?.includes('&tn=HLJ-') &&
          validUpiGet.json?.upiUri?.includes(`am=${Number(validUpiGet.json.amount).toFixed(2)}`),
        'GET /api/payment/upi/details generates valid dynamic QR code & UPI URI with order reference'
      );

      const validUpiPost = await reqJson('POST', '/api/payment/upi/details', { cookie: user1Cookie, body: { orderId } });
      check(validUpiPost.status === 200 && validUpiPost.json?.qrCodeDataUrl?.startsWith('data:image/png;base64,'), 'POST /api/payment/upi/details also succeeds');
    } finally {
      process.env.UPI_ID = origUpiId;
    }

    // Confirm UPI payment -> MUST stay pending_verification (NOT paid)
    const upiConfirm = await reqJson('POST', '/api/payment/upi/confirm', {
      cookie: user1Cookie,
      body: { orderId, transactionRef: 'UTR123456789' },
    });
    check(upiConfirm.status === 200 && upiConfirm.json?.status === 'PAYMENT_VERIFICATION_PENDING', 'UPI confirm sets status PAYMENT_VERIFICATION_PENDING (never auto-marked PAID)');

    // Kitchen Dashboard includes this order
    const kitchenRes = await reqJson('GET', '/admin/kitchen', { cookie: adminCookie });
    check(kitchenRes.status === 200 && kitchenRes.text.includes(orderId.slice(-6).toUpperCase()), 'Order appears in Admin Kitchen Dashboard after confirmation');

    // Kitchen updates status: ACCEPT -> PREPARING -> READY -> OUT_FOR_DELIVERY -> DELIVERED
    const acceptOrder = await reqJson('PATCH', `/api/admin/orders/${orderId}/accept`, { cookie: adminCookie });
    check(acceptOrder.status === 200 && acceptOrder.json?.order?.status === 'ACCEPTED', 'Admin accepts order in Kitchen');

    for (const nextStatus of ['PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      const upd = await reqJson('PATCH', `/api/admin/orders/${orderId}/status`, {
        cookie: adminCookie,
        body: { status: nextStatus },
      });
      check(upd.status === 200 && upd.json?.order?.status === nextStatus, `Admin updates kitchen status to ${nextStatus}`);
    }

    const custTrack = await reqJson('GET', `/api/orders/${orderId}/status`, { cookie: user1Cookie });
    check(custTrack.status === 200 && custTrack.json?.status === 'DELIVERED', 'Customer live tracker API reflects DELIVERED status');

    // Test COD flow cleanly with Request #3
    const req3Res = await reqJson('POST', '/api/delivery-requests', {
      cookie: user1Cookie,
      body: {
        items: [{ foodId: String(food._id), quantity: 1 }],
        address: '15 Bazaar St',
        village: 'Narikulam',
        district: 'Tenkasi',
        pincode: '627851',
        preferredPaymentMethod: 'cod',
        idempotencyKey: `key_cod_${ts}`,
      },
    });
    const req3Id = req3Res.json.requestId;
    createdReqIds.push(req3Id);
    await reqJson('PATCH', `/api/admin/delivery-requests/${req3Id}/approve`, { cookie: adminCookie });
    const codOrderRes = await reqJson('POST', '/api/orders/create-from-request', { cookie: user1Cookie, body: { requestId: req3Id } });
    const codOrderId = codOrderRes.json.orderId;
    createdOrderIds.push(codOrderId);
    const codConfirm = await reqJson('POST', '/api/payment/cod', { cookie: user1Cookie, body: { orderId: codOrderId } });
    check(codConfirm.status === 200 && codConfirm.json?.status === 'PLACED', 'COD checkout places order cleanly with status PLACED');

    console.log('\n======================================================');
    console.log(`🎉 ALL TESTS PASSED: ${passed} / ${total}`);
    console.log('======================================================\n');
  } finally {
    // Clean up all test documents
    await Order.deleteMany({ _id: { $in: createdOrderIds } }).catch(() => {});
    await DeliveryRequest.deleteMany({ _id: { $in: createdReqIds } }).catch(() => {});
    await Food.deleteOne({ _id: food._id }).catch(() => {});
    await User.deleteMany({ _id: { $in: [user1._id, user2._id] } }).catch(() => {});
    await Admin.deleteOne({ _id: adminUser._id }).catch(() => {});
    if (server) server.close();
  }

  process.exit(0);
}

run().catch((err) => {
  console.error('\n💥 TEST SUITE FAILED:', err);
  process.exit(1);
});
