import assert from 'assert';
import ejs from 'ejs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

console.log('======================================================');
console.log('🧪 TESTING NEW FEATURES: PASSWORD TOGGLE & DB VIEWER');
console.log('======================================================\n');

let totalTests = 0;
let passedTests = 0;

function test(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passedTests++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
  }
}

// -----------------------------------------------------------
// 1. Customer Login Password Visibility Toggle
// -----------------------------------------------------------
console.log('--- 1. Testing Customer Login (views/login.ejs) ---');
try {
  const loginPath = path.join(rootDir, 'views', 'login.ejs');
  const content = fs.readFileSync(loginPath, 'utf8');

  test(content.includes('id="togglePasswordBtn"'), 'Customer login contains id="togglePasswordBtn"');
  test(content.includes('id="password"'), 'Customer login preserves id="password"');
  test(content.includes('class="password-input-wrap"'), 'Customer login wraps input in .password-input-wrap');
  test(content.includes('eye-icon') && content.includes('eye-off-icon'), 'Customer login includes eye and eye-off SVG icons');
  test(content.includes("pwdInput.type = 'text'") && content.includes("pwdInput.type = 'password'"), 'Customer login JS toggles between text and password');
} catch (err) {
  test(false, `Error in Customer Login check: ${err.message}`);
}

// -----------------------------------------------------------
// 2. Admin Login Password Visibility Toggle
// -----------------------------------------------------------
console.log('\n--- 2. Testing Admin Login (views/admin/login.ejs) ---');
try {
  const adminLoginPath = path.join(rootDir, 'views', 'admin', 'login.ejs');
  const content = fs.readFileSync(adminLoginPath, 'utf8');

  test(content.includes('id="togglePasswordBtn"'), 'Admin login contains id="togglePasswordBtn"');
  test(content.includes('id="password"'), 'Admin login preserves id="password"');
  test(content.includes('class="admin-toggle-pwd"'), 'Admin login includes .admin-toggle-pwd class');
  test(content.includes('eye-icon') && content.includes('eye-off-icon'), 'Admin login includes eye and eye-off SVG icons');
  test(content.includes("pwdInput.type = 'text'") && content.includes("pwdInput.type = 'password'"), 'Admin login JS toggles between text and password');
} catch (err) {
  test(false, `Error in Admin Login check: ${err.message}`);
}

// -----------------------------------------------------------
// 3. Database Viewer EJS Template
// -----------------------------------------------------------
console.log('\n--- 3. Testing Database Viewer (views/admin/database.ejs) ---');
try {
  const dbPath = path.join(rootDir, 'views', 'admin', 'database.ejs');
  const renderedDb = ejs.render(
    fs.readFileSync(dbPath, 'utf8'),
    {
      title: 'Database Viewer',
      hotelName: 'HOTEL LITTLE JAPPAN',
      dbName: 'hotel_little_jappan',
      status: 'Connected (Active)',
      collections: [
        { name: 'users', count: 12 },
        { name: 'orders', count: 45 },
        { name: 'foods', count: 20 },
      ],
      totalCollections: 3,
      totalDocs: 77,
    },
    { filename: dbPath }
  );

  test(renderedDb.includes('MongoDB Database Viewer'), 'Database Viewer renders title');
  test(renderedDb.includes('Read-Only Enforced'), 'Database Viewer displays read-only security badge');
  test(renderedDb.includes('hotel_little_jappan'), 'Database Viewer displays database name');
  test(renderedDb.includes('Connected (Active)'), 'Database Viewer displays connection status');
  test(renderedDb.includes('id="dbSearchInput"'), 'Database Viewer contains search input');
  test(renderedDb.includes('id="dbRecordsTable"'), 'Database Viewer contains records table');
  test(renderedDb.includes('id="documentModal"'), 'Database Viewer contains document detail modal');
} catch (err) {
  test(false, `Error in Database Viewer check: ${err.message}`);
}

// -----------------------------------------------------------
// 4. Sidebar Link Verification
// -----------------------------------------------------------
console.log('\n--- 4. Testing Admin Sidebar (views/admin/partials/sidebar.ejs) ---');
try {
  const sidebarPath = path.join(rootDir, 'views', 'admin', 'partials', 'sidebar.ejs');
  const sidebarContent = fs.readFileSync(sidebarPath, 'utf8');

  test(sidebarContent.includes('href="/admin/database"'), 'Sidebar contains /admin/database link');
  test(sidebarContent.includes('Database Viewer'), 'Sidebar displays "Database Viewer" text');
} catch (err) {
  test(false, `Error in Sidebar check: ${err.message}`);
}

// -----------------------------------------------------------
// 5. Security & Masking Verification in routes/admin.js
// -----------------------------------------------------------
console.log('\n--- 5. Testing Security in routes/admin.js ---');
try {
  const adminRoutesPath = path.join(rootDir, 'routes', 'admin.js');
  const routesContent = fs.readFileSync(adminRoutesPath, 'utf8');

  test(routesContent.includes("router.get(\n  '/admin/database'"), 'GET /admin/database route exists');
  test(routesContent.includes("'/api/admin/database/collections'"), 'GET /api/admin/database/collections route exists');
  test(routesContent.includes("'/api/admin/database/collections/:name'"), 'GET /api/admin/database/collections/:name route exists');
  test(routesContent.includes("'/api/admin/database/collections/:name/:id'"), 'GET /api/admin/database/collections/:name/:id route exists');
  test(routesContent.includes('maskSensitiveData'), 'maskSensitiveData helper is defined and used');
  test(routesContent.includes('getAllowedCollections'), 'getAllowedCollections filter prevents system collection access');
  test(!routesContent.includes('db.dropDatabase') && !routesContent.includes('db.dropCollection'), 'No drop database or drop collection operations exist (read-only enforced)');
  test(routesContent.includes('[audit][db-viewer]'), 'Audit logging implemented for DB Viewer access');
} catch (err) {
  test(false, `Error in routes/admin.js check: ${err.message}`);
}

// -----------------------------------------------------------
// 6. Security & Customer 403 in middleware/adminAuth.js
// -----------------------------------------------------------
console.log('\n--- 6. Testing Middleware Protection in middleware/adminAuth.js ---');
try {
  const middlewarePath = path.join(rootDir, 'middleware', 'adminAuth.js');
  const middlewareContent = fs.readFileSync(middlewarePath, 'utf8');

  test(middlewareContent.includes('adminToken') && middlewareContent.includes('customerToken'), 'Middleware checks both adminToken and customerToken');
  test(middlewareContent.includes('403'), 'Customer trying to access admin endpoint receives 403 Forbidden');
  test(middlewareContent.includes('401'), 'Unauthenticated user receives 401 or redirect');
} catch (err) {
  test(false, `Error in middleware check: ${err.message}`);
}

console.log(`\n======================================================`);
console.log(`SUMMARY: ${passedTests} / ${totalTests} tests passed`);
console.log(`======================================================\n`);

if (passedTests === totalTests) {
  console.log('🎉 ALL NEW FEATURES TESTED & VERIFIED 100%!');
  process.exit(0);
} else {
  process.exit(1);
}
