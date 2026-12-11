// ROOMATE Node.js backend and static server.
// Run with: node server.js
// API: GET /api/states, GET/POST /api/profiles, PUT/PATCH /api/profiles/:id
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

const root = __dirname;
const sourceDataDir = path.join(root, 'data');
const dataDir = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || sourceDataDir;
const statesFile = path.join(sourceDataDir, 'states.json');
const seedFile = path.join(sourceDataDir, 'seed-profiles.json');
const profilesFile = path.join(dataDir, 'profiles.json');
const usersFile = path.join(dataDir, 'users.json');
const bookingsFile = path.join(dataDir, 'bookings.json');
const port = Number(process.env.PORT) || 8000;
const host = process.env.HOST || (process.env.PORT || process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const adminSetupToken = process.env.ADMIN_SETUP_TOKEN || '';
if (adminSetupToken && adminSetupToken.length < 32) throw new Error('ADMIN_SETUP_TOKEN must be at least 32 characters.');
const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayCurrency = 'INR';
const razorpayConfigured = /^rzp_(test|live)_[A-Za-z0-9]+$/.test(razorpayKeyId) && Boolean(razorpayKeySecret);
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

fs.mkdirSync(dataDir, { recursive: true });
const states = JSON.parse(fs.readFileSync(statesFile, 'utf8'));
const stateNames = new Set(states.map(state => state.name));
const sessions = new Map();
const authAttempts = new Map();

function saveProfiles() {
  const tempFile = `${profilesFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(profiles, null, 2), 'utf8');
  fs.renameSync(tempFile, profilesFile);
}

let profiles;
try {
  const stored = JSON.parse(fs.readFileSync(profilesFile, 'utf8'));
  profiles = Array.isArray(stored) ? stored : [];
} catch {
  profiles = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  saveProfiles();
}

let users;
try {
  const stored = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  users = Array.isArray(stored) ? stored : [];
} catch {
  users = [];
  fs.writeFileSync(usersFile, '[]\n', 'utf8');
}

let bookings;
try {
  const stored = JSON.parse(fs.readFileSync(bookingsFile, 'utf8'));
  bookings = Array.isArray(stored) ? stored : [];
} catch {
  bookings = [];
  fs.writeFileSync(bookingsFile, '[]\n', 'utf8');
}

function saveUsers() {
  const tempFile = `${usersFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(users, null, 2), 'utf8');
  fs.renameSync(tempFile, usersFile);
}

function saveBookings() {
  const tempFile = `${bookingsFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(bookings, null, 2), 'utf8');
  fs.renameSync(tempFile, bookingsFile);
}

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role, favorites: user.favorites || [] } : null;
}

function requestSessionToken(request) {
  const cookie = request.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)roommate_sid=([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

function getSessionUser(request) {
  const token = requestSessionToken(request);
  if (!token) return null;
  const key = crypto.createHash('sha256').update(token).digest('hex');
  const session = sessions.get(key);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(key);
    return null;
  }
  return users.find(user => user.id === session.userId) || null;
}

function setSession(request, response, user) {
  const oldToken = requestSessionToken(request);
  if (oldToken) sessions.delete(crypto.createHash('sha256').update(oldToken).digest('hex'));
  const token = crypto.randomBytes(32).toString('base64url');
  const key = crypto.createHash('sha256').update(token).digest('hex');
  sessions.set(key, { userId: user.id, expiresAt: Date.now() + sessionLifetimeMs });
  const forwardedProtocol = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = request.socket.encrypted || process.env.NODE_ENV === 'production' || forwardedProtocol === 'https' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `roommate_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secure}`);
}

function clearSession(request, response) {
  const token = requestSessionToken(request);
  if (token) sessions.delete(crypto.createHash('sha256').update(token).digest('hex'));
  const forwardedProtocol = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = request.socket.encrypted || process.env.NODE_ENV === 'production' || forwardedProtocol === 'https' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `roommate_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function isLoopback(request) {
  const address = request.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function matchesSetupToken(candidate) {
  if (!adminSetupToken || typeof candidate !== 'string' || candidate.length > 512) return false;
  const expected = crypto.createHash('sha256').update(adminSetupToken).digest();
  const supplied = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(expected, supplied);
}

function isRateLimited(key, limit, windowMs) {
  const now = Date.now();
  const recent = (authAttempts.get(key) || []).filter(time => now - time < windowMs);
  recent.push(now);
  authAttempts.set(key, recent);
  return recent.length > limit;
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

async function createAccount({ name, email, password, role }) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedName = String(name || '').trim();
  if (!normalizedName || normalizedName.length > 80) return { error: 'Enter a name under 80 characters.' };
  if (!validEmail(normalizedEmail)) return { error: 'Enter a valid email address.' };
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) return { error: 'Use a password with at least 12 characters.' };
  if (users.some(user => user.email === normalizedEmail)) return { error: 'An account with that email already exists.' };
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = await scrypt(password, salt, 64);
  // Recheck after the async hash to prevent concurrent first-run setup requests
  // from creating multiple administrators or duplicate email accounts.
  if (users.some(user => user.email === normalizedEmail)) return { error: 'An account with that email already exists.' };
  if (role === 'admin' && users.some(user => user.role === 'admin')) return { error: 'Admin setup has already been completed.' };
  const user = { id: crypto.randomUUID(), name: normalizedName, email: normalizedEmail, role, salt, passwordHash: passwordHash.toString('hex'), favorites: [], createdAt: new Date().toISOString() };
  users.push(user);
  saveUsers();
  return { user };
}

async function passwordMatches(user, password) {
  if (!user || typeof password !== 'string' || password.length > 200) return false;
  const actual = await scrypt(password, user.salt, 64);
  const expected = Buffer.from(user.passwordHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, { 'Content-Type': contentTypes['.json'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Vary': 'Cookie' });
  response.end(JSON.stringify(data));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 })); }
    });
    request.on('error', reject);
  });
}

function validateProfile(input) {
  const profile = {
    name: String(input.name || '').trim(),
    age: Number(input.age),
    job: String(input.job || '').trim(),
    area: String(input.area || '').trim(),
    city: String(input.city || '').trim(),
    state: String(input.state || '').trim(),
    price: Number(input.price),
    bookingAmount: Number(input.bookingAmount || 0),
    prebookingAmount: Number(input.prebookingAmount || 0),
    bookingTerms: String(input.bookingTerms || '').trim(),
    move: String(input.move || ''),
    style: String(input.style || ''),
    sample: input.sample === true,
    tags: Array.isArray(input.tags) ? input.tags.map(tag => String(tag).trim()).filter(Boolean).slice(0, 8) : [],
    bio: String(input.bio || '').trim(),
    about: String(input.about || '').trim(),
    color: /^v[1-6]$/.test(String(input.color)) ? String(input.color) : 'v3'
  };
  if (!profile.name || !profile.job || !profile.area || !profile.city || !profile.bio || !profile.about) return { error: 'Name, role, location, bio, and about are required.' };
  if (!stateNames.has(profile.state)) return { error: 'Choose a valid Indian state or union territory.' };
  if (!Number.isInteger(profile.age) || profile.age < 18 || profile.age > 99) return { error: 'Age must be between 18 and 99.' };
  if (!Number.isFinite(profile.price) || profile.price < 0 || profile.price > 1_000_000) return { error: 'Enter a valid monthly budget.' };
  if (!Number.isInteger(profile.bookingAmount) || profile.bookingAmount < 0 || profile.bookingAmount > 1_000_000) return { error: 'Enter a valid room-booking amount in whole rupees.' };
  if (!Number.isInteger(profile.prebookingAmount) || profile.prebookingAmount < 0 || profile.prebookingAmount > 1_000_000) return { error: 'Enter a valid pre-booking amount in whole rupees.' };
  if ((profile.bookingAmount || profile.prebookingAmount) && (!profile.bookingTerms || profile.bookingTerms.length > 1000)) return { error: 'Add booking and refund terms (up to 1,000 characters) before enabling payment.' };
  if (profile.sample && (profile.bookingAmount || profile.prebookingAmount)) return { error: 'Fictional project samples cannot accept bookings or payments.' };
  if (!['Nov 2026','Dec 2026','Jan 2027'].includes(profile.move)) return { error: 'Choose one of the available move-in dates.' };
  if (!['quiet','social','remote'].includes(profile.style)) return { error: 'Choose a valid lifestyle type.' };
  return { profile };
}

function paymentConfig() {
  const enabled = razorpayConfigured;
  return { enabled, mode: enabled ? (razorpayKeyId.startsWith('rzp_test_') ? 'test' : 'live') : 'disabled', keyId: enabled ? razorpayKeyId : '', currency: razorpayCurrency };
}

async function createRazorpayOrder(booking) {
  const authorization = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${authorization}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: booking.amountPaise,
      currency: booking.currency,
      receipt: `rm-${booking.id.replaceAll('-', '').slice(0, 28)}`,
      notes: { booking_id: booking.id, listing_id: String(booking.listingId), purpose: booking.type }
    }),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.id || result.amount !== booking.amountPaise || result.currency !== booking.currency) throw new Error('The payment provider could not create an order. Please try again later.');
  return result;
}

async function verifyRazorpayPayment(booking, input) {
  const paymentId = String(input.paymentId || '');
  const orderId = String(input.orderId || '');
  const signature = String(input.signature || '');
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId) || orderId !== booking.orderId || signature.length !== 64) return { error: 'Payment verification details are invalid.' };
  const expected = crypto.createHmac('sha256', razorpayKeySecret).update(`${orderId}|${paymentId}`).digest();
  let supplied;
  try { supplied = Buffer.from(signature, 'hex'); } catch { return { error: 'Payment signature is invalid.' }; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) return { error: 'Payment signature could not be verified.' };

  const authorization = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Basic ${authorization}` }, signal: AbortSignal.timeout(15000)
  });
  const payment = await response.json().catch(() => ({}));
  if (!response.ok || payment.order_id !== orderId || payment.amount !== booking.amountPaise || payment.currency !== booking.currency) return { error: 'The payment provider could not confirm this payment.' };
  if (payment.status === 'captured') return { status: 'paid', paymentId };
  if (payment.status === 'authorized') return { status: 'authorized', paymentId };
  return { error: 'The payment has not been captured. No booking has been confirmed.' };
}

async function handleApi(request, response, pathname) {
  const authUser = getSessionUser(request);
  const setupRequired = !users.some(user => user.role === 'admin');
  const localRequest = isLoopback(request);

  if (pathname === '/api/auth/status' && request.method === 'GET') {
    const setupAvailable = setupRequired && (localRequest || Boolean(adminSetupToken));
    return sendJson(response, 200, { setupRequired: setupAvailable, setupBlocked: setupRequired && !setupAvailable, setupKeyRequired: setupAvailable && !localRequest, user: publicUser(authUser) });
  }
  if (pathname === '/api/health' && request.method === 'GET') return sendJson(response, 200, { ok: true });
  if (pathname === '/api/payments/config' && request.method === 'GET') return sendJson(response, 200, paymentConfig());
  if (pathname === '/api/auth/me' && request.method === 'GET') {
    return authUser ? sendJson(response, 200, { user: publicUser(authUser) }) : sendJson(response, 401, { error: 'Sign in to continue.' });
  }
  if (pathname === '/api/auth/register' && request.method === 'POST') {
    if (isRateLimited(`register:${request.socket.remoteAddress}`, 8, 15 * 60 * 1000)) return sendJson(response, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const input = await readJson(request);
    const result = await createAccount({ ...input, role: 'user' });
    if (result.error) return sendJson(response, 400, { error: result.error });
    setSession(request, response, result.user);
    return sendJson(response, 201, { user: publicUser(result.user) });
  }
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    if (isRateLimited(`login:${request.socket.remoteAddress}`, 10, 15 * 60 * 1000)) return sendJson(response, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
    const input = await readJson(request);
    const email = String(input.email || '').trim().toLowerCase();
    const user = users.find(item => item.email === email);
    if (!await passwordMatches(user, input.password)) return sendJson(response, 401, { error: 'Email or password is incorrect.' });
    setSession(request, response, user);
    return sendJson(response, 200, { user: publicUser(user) });
  }
  if (pathname === '/api/auth/setup-admin' && request.method === 'POST') {
    if (!setupRequired) return sendJson(response, 409, { error: 'Admin setup has already been completed.' });
    if (!localRequest && !adminSetupToken) return sendJson(response, 403, { error: 'Remote admin setup is disabled. Configure ADMIN_SETUP_TOKEN on the host first.' });
    if (isRateLimited(`setup:${request.socket.remoteAddress}`, 5, 15 * 60 * 1000)) return sendJson(response, 429, { error: 'Too many setup attempts. Try again later.' });
    const input = await readJson(request);
    if (!localRequest && !matchesSetupToken(input.setupKey)) return sendJson(response, 403, { error: 'Admin setup key is invalid.' });
    const result = await createAccount({ ...input, role: 'admin' });
    if (result.error) return sendJson(response, 400, { error: result.error });
    setSession(request, response, result.user);
    return sendJson(response, 201, { user: publicUser(result.user) });
  }
  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    clearSession(request, response);
    return sendJson(response, 200, { ok: true });
  }
  if (pathname === '/api/auth/me/favorites' && request.method === 'PUT') {
    if (!authUser) return sendJson(response, 401, { error: 'Sign in to save roommates to your account.' });
    const input = await readJson(request);
    if (!Array.isArray(input.favorites) || input.favorites.length > 200) return sendJson(response, 400, { error: 'Favorite list is invalid.' });
    const validIds = new Set(profiles.map(profile => Number(profile.id)));
    authUser.favorites = [...new Set(input.favorites.map(Number).filter(id => Number.isInteger(id) && validIds.has(id)))];
    saveUsers();
    return sendJson(response, 200, { favorites: authUser.favorites });
  }

  if (pathname === '/api/bookings/order' && request.method === 'POST') {
    if (!authUser) return sendJson(response, 401, { error: 'Sign in before requesting a room booking.' });
    if (!razorpayConfigured) return sendJson(response, 503, { error: 'Secure online payments are not configured yet.' });
    if (isRateLimited(`booking:${authUser.id}`, 5, 60 * 1000)) return sendJson(response, 429, { error: 'Too many booking attempts. Try again in a minute.' });
    const input = await readJson(request);
    const profile = profiles.find(item => Number(item.id) === Number(input.profileId));
    if (!profile || profile.active === false) return sendJson(response, 404, { error: 'This listing is not available.' });
    if (profile.sample) return sendJson(response, 400, { error: 'Fictional project samples cannot accept bookings or payments.' });
    const type = String(input.type || '');
    if (!['booking', 'prebooking'].includes(type)) return sendJson(response, 400, { error: 'Choose a valid booking option.' });
    const amount = type === 'booking' ? profile.bookingAmount : profile.prebookingAmount;
    if (!Number.isInteger(amount) || amount < 1 || !profile.bookingTerms) return sendJson(response, 400, { error: 'This listing is not ready to accept bookings.' });
    const booking = {
      id: crypto.randomUUID(), userId: authUser.id, userEmail: authUser.email, userName: authUser.name,
      listingId: profile.id, listingName: profile.name, city: profile.city, state: profile.state,
      type, amount, amountPaise: amount * 100, currency: razorpayCurrency, status: 'creating',
      orderId: '', termsSnapshot: profile.bookingTerms, createdAt: new Date().toISOString()
    };
    try {
      const order = await createRazorpayOrder(booking);
      booking.orderId = order.id;
      booking.status = 'pending';
      bookings.push(booking);
      saveBookings();
      return sendJson(response, 201, { bookingId: booking.id, keyId: razorpayKeyId, orderId: order.id, amount: order.amount, currency: order.currency });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return sendJson(response, 504, { error: 'The payment provider took too long to respond. Please try again.' });
      return sendJson(response, 502, { error: error.message || 'Could not start checkout.' });
    }
  }
  if (pathname === '/api/bookings/verify' && request.method === 'POST') {
    if (!authUser) return sendJson(response, 401, { error: 'Sign in to verify this booking payment.' });
    if (!razorpayConfigured) return sendJson(response, 503, { error: 'Secure online payments are not configured yet.' });
    const input = await readJson(request);
    const booking = bookings.find(item => item.id === String(input.bookingId || '') && item.userId === authUser.id);
    if (!booking || !booking.orderId || !['pending', 'authorized'].includes(booking.status)) return sendJson(response, 404, { error: 'Pending booking not found.' });
    try {
      const verification = await verifyRazorpayPayment(booking, input);
      if (verification.error) return sendJson(response, 400, { error: verification.error });
      booking.status = verification.status;
      booking.paymentId = verification.paymentId;
      booking.paidAt = verification.status === 'paid' ? new Date().toISOString() : null;
      saveBookings();
      return sendJson(response, 200, { status: booking.status, bookingId: booking.id });
    } catch {
      return sendJson(response, 502, { error: 'Payment verification is temporarily unavailable. The booking remains pending.' });
    }
  }
  if (pathname === '/api/admin/bookings' && request.method === 'GET') {
    if (!authUser) return sendJson(response, 401, { error: 'Admin sign-in is required.' });
    if (authUser.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access is required.' });
    return sendJson(response, 200, bookings.map(({ amountPaise, termsSnapshot, ...item }) => item));
  }

  if (pathname === '/api/states' && request.method === 'GET') return sendJson(response, 200, states);
  if (pathname === '/api/profiles' && request.method === 'GET') return sendJson(response, 200, authUser?.role === 'admin' ? profiles : profiles.filter(profile => profile.active !== false));
  const profileWrite = (pathname === '/api/profiles' && ['PUT','POST'].includes(request.method)) || (/^\/api\/profiles\/\d+$/.test(pathname) && ['PUT','PATCH'].includes(request.method));
  if (profileWrite && !authUser) return sendJson(response, 401, { error: 'Admin sign-in is required to manage roommate profiles.' });
  if (profileWrite && authUser.role !== 'admin') return sendJson(response, 403, { error: 'Your account does not have admin access.' });
  if (pathname === '/api/profiles' && request.method === 'PUT') {
    const input = await readJson(request);
    if (!Array.isArray(input)) return sendJson(response, 400, { error: 'Profile collection must be a JSON array.' });
    const ids = new Set();
    const updated = [];
    for (const item of input) {
      const id = Number(item.id);
      const { profile, error } = validateProfile(item);
      if (!Number.isInteger(id) || id < 1 || ids.has(id)) return sendJson(response, 400, { error: 'Every profile needs a unique positive ID.' });
      if (error) return sendJson(response, 400, { error });
      ids.add(id);
      updated.push({ ...profile, id, active: item.active !== false });
    }
    profiles = updated;
    saveProfiles();
    return sendJson(response, 200, profiles);
  }
  if (pathname === '/api/profiles' && request.method === 'POST') {
    const input = await readJson(request);
    const { profile, error } = validateProfile(input);
    if (error) return sendJson(response, 400, { error });
    const created = { ...profile, id: Math.max(0, ...profiles.map(person => Number(person.id) || 0)) + 1, active: true };
    profiles.push(created);
    saveProfiles();
    return sendJson(response, 201, created);
  }
  const match = pathname.match(/^\/api\/profiles\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    const index = profiles.findIndex(person => Number(person.id) === id);
    if (index === -1) return sendJson(response, 404, { error: 'Profile not found.' });
    if (request.method === 'PUT') {
      const input = await readJson(request);
      const { profile, error } = validateProfile(input);
      if (error) return sendJson(response, 400, { error });
      profiles[index] = { ...profile, id, active: profiles[index].active !== false };
      saveProfiles();
      return sendJson(response, 200, profiles[index]);
    }
    if (request.method === 'PATCH') {
      const input = await readJson(request);
      if (typeof input.active !== 'boolean') return sendJson(response, 400, { error: 'Set active to true or false.' });
      profiles[index].active = input.active;
      saveProfiles();
      return sendJson(response, 200, profiles[index]);
    }
  }
  return sendJson(response, 404, { error: 'API route not found.' });
}

const server = http.createServer(async (request, response) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, `http://${host}`).pathname); }
  catch { response.writeHead(400).end('Invalid URL'); return; }
  if (pathname.startsWith('/api/')) {
    if (['POST','PUT','PATCH','DELETE'].includes(request.method) && request.headers.origin) {
      try {
        if (new URL(request.headers.origin).host !== request.headers.host) return sendJson(response, 403, { error: 'Cross-origin request blocked.' });
      } catch { return sendJson(response, 403, { error: 'Invalid request origin.' }); }
    }
    try { await handleApi(request, response, pathname); }
    catch (error) { if (!response.headersSent) sendJson(response, error.statusCode || 500, { error: error.statusCode ? error.message : 'Server error.' }); }
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
    return;
  }
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(root, relative);
  const fromRoot = path.relative(root, file);
  if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) { response.writeHead(403).end('Forbidden'); return; }
  if (fromRoot === 'data' || fromRoot.startsWith(`data${path.sep}`)) { response.writeHead(404).end('Not found'); return; }
  fs.readFile(file, (error, data) => {
    if (error) { response.writeHead(404).end('Not found'); return; }
    response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    response.end(request.method === 'HEAD' ? undefined : data);
  });
});

server.listen(port, host, () => console.log(`ROOMATE Node.js backend: http://${host}:${port}`));
