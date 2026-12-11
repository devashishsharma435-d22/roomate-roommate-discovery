import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { getStore } from '@netlify/blobs';
import states from '../../data/states.json' with { type: 'json' };
import projectSamples from '../../data/seed-profiles.json' with { type: 'json' };

const scrypt = promisify(scryptCallback);
const profilesStore = getStore({ name: 'roomate-profiles', region: 'ap-southeast-1' });
const settingsStore = getStore({ name: 'roomate-settings', region: 'ap-southeast-1' });
const usersStore = getStore({ name: 'roomate-users', region: 'ap-southeast-1' });
const sessionsStore = getStore({ name: 'roomate-sessions', region: 'ap-southeast-1' });
const limitsStore = getStore({ name: 'roomate-rate-limits', region: 'ap-southeast-1' });
const bookingsStore = getStore({ name: 'roomate-bookings', region: 'ap-southeast-1' });
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const adminSetupToken = process.env.ADMIN_SETUP_TOKEN || '';
const hasSecureAdminSetupToken = adminSetupToken.length >= 32;
const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayCurrency = 'INR';
const razorpayConfigured = /^rzp_(test|live)_[A-Za-z0-9]+$/.test(razorpayKeyId) && Boolean(razorpayKeySecret);

function hash(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function sameSecret(candidate, expected) {
  if (typeof candidate !== 'string' || !expected || candidate.length > 512) return false;
  return timingSafeEqual(createHash('sha256').update(candidate).digest(), createHash('sha256').update(expected).digest());
}

function loopbackRequest(request, context) {
  const hostname = new URL(request.url).hostname.toLowerCase();
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  const ip = String(context.ip || '');
  return localHost && (!ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1');
}

function getCookie(request, name) {
  const cookies = request.headers.get('cookie') || '';
  const match = cookies.match(new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]+)`));
  return match?.[1] || '';
}

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role, favorites: user.favorites || [] } : null;
}

async function loadUser(email) {
  if (!email) return null;
  const user = await usersStore.get(`email-${email}`, { type: 'json', consistency: 'strong' });
  if (!user) return null;
  const admin = await usersStore.get('first-admin', { type: 'json', consistency: 'strong' });
  return { ...user, role: admin?.id === user.id ? 'admin' : 'user' };
}

async function getSessionUser(request) {
  const token = getCookie(request, 'roommate_sid');
  if (!token) return null;
  const key = `session-${hash(token)}`;
  const session = await sessionsStore.get(key, { type: 'json', consistency: 'strong' });
  if (!session || session.expiresAt <= Date.now()) {
    if (session) await sessionsStore.delete(key);
    return null;
  }
  return loadUser(session.email);
}

function sessionCookie(token, request, maxAge = sessionLifetimeMs / 1000) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `roommate_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

async function setSession(request, user) {
  const oldToken = getCookie(request, 'roommate_sid');
  if (oldToken) await sessionsStore.delete(`session-${hash(oldToken)}`);
  const token = randomBytes(32).toString('base64url');
  await sessionsStore.set(`session-${hash(token)}`, JSON.stringify({ email: user.email, expiresAt: Date.now() + sessionLifetimeMs }));
  return sessionCookie(token, request);
}

async function clearSession(request) {
  const token = getCookie(request, 'roommate_sid');
  if (token) await sessionsStore.delete(`session-${hash(token)}`);
  return sessionCookie('', request, 0);
}

function jsonResponse(data, status = 200, cookie = '') {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Vary': 'Cookie'
  });
  if (cookie) headers.set('Set-Cookie', cookie);
  return new Response(JSON.stringify(data), { status, headers });
}

async function readJson(request) {
  const body = await request.text();
  if (body.length > 1_000_000) throw Object.assign(new Error('Request body too large.'), { statusCode: 413 });
  try { return JSON.parse(body || '{}'); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 }); }
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

async function createAccount({ name, email, password }, role = 'user') {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedName = String(name || '').trim();
  if (!normalizedName || normalizedName.length > 80) return { error: 'Enter a name under 80 characters.' };
  if (!validEmail(normalizedEmail)) return { error: 'Enter a valid email address.' };
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) return { error: 'Use a password with at least 12 characters.' };
  if (await usersStore.get(`email-${normalizedEmail}`, { consistency: 'strong' })) return { error: 'An account with that email already exists.' };
  if (role === 'admin' && await usersStore.get('first-admin', { consistency: 'strong' })) return { error: 'Admin setup has already been completed.' };

  const salt = randomBytes(16).toString('hex');
  const passwordHash = await scrypt(password, salt, 64);
  if (await usersStore.get(`email-${normalizedEmail}`, { consistency: 'strong' })) return { error: 'An account with that email already exists.' };
  if (role === 'admin' && await usersStore.get('first-admin', { consistency: 'strong' })) return { error: 'Admin setup has already been completed.' };

  const user = { id: randomBytes(16).toString('hex'), name: normalizedName, email: normalizedEmail, salt, passwordHash: passwordHash.toString('hex'), favorites: [], createdAt: new Date().toISOString() };
  await usersStore.set(`email-${normalizedEmail}`, JSON.stringify(user));
  if (role === 'admin') await usersStore.set('first-admin', JSON.stringify({ id: user.id, email: user.email }));
  return { user: { ...user, role } };
}

async function passwordMatches(user, password) {
  if (!user || typeof password !== 'string' || password.length > 200) return false;
  const actual = await scrypt(password, user.salt, 64);
  const expected = Buffer.from(user.passwordHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function rateLimited(context, action, limit, windowMs) {
  const key = `limit-${action}-${hash(context.ip || 'unknown').slice(0, 32)}`;
  const now = Date.now();
  const prior = await limitsStore.get(key, { type: 'json', consistency: 'strong' }) || [];
  const recent = prior.filter(time => now - time < windowMs);
  recent.push(now);
  await limitsStore.set(key, JSON.stringify(recent));
  return recent.length > limit;
}

async function getBookings() {
  const stored = await bookingsStore.get('all', { type: 'json', consistency: 'strong' });
  return Array.isArray(stored) ? stored : [];
}

async function saveBookings(bookings) {
  await bookingsStore.set('all', JSON.stringify(bookings));
}

async function getProfiles() {
  const cleanupKey = 'remove-demo-listings-v1';
  const cleanupComplete = await settingsStore.get(cleanupKey, { consistency: 'strong' });
  if (!cleanupComplete) {
    await profilesStore.set('all', JSON.stringify([]));
    await settingsStore.set(cleanupKey, 'complete');
  }
  const existing = await profilesStore.get('all', { type: 'json', consistency: 'strong' });
  const samplesKey = 'project-preview-listings-v1';
  const samplesComplete = await settingsStore.get(samplesKey, { consistency: 'strong' });
  if (!samplesComplete) {
    const current = Array.isArray(existing) ? existing : [];
    if (current.length === 0) {
      await profilesStore.set('all', JSON.stringify(projectSamples));
      await settingsStore.set(samplesKey, 'complete');
      return projectSamples;
    }
    await settingsStore.set(samplesKey, 'complete');
    return current;
  }
  if (Array.isArray(existing)) return existing;
  await profilesStore.set('all', JSON.stringify([]));
  return [];
}

function validateProfile(input) {
  const profile = {
    name: String(input.name || '').trim(), age: Number(input.age), job: String(input.job || '').trim(),
    area: String(input.area || '').trim(), city: String(input.city || '').trim(), state: String(input.state || '').trim(),
    price: Number(input.price), move: String(input.move || ''), style: String(input.style || ''),
    bookingAmount: Number(input.bookingAmount || 0), prebookingAmount: Number(input.prebookingAmount || 0),
    bookingTerms: String(input.bookingTerms || '').trim(),
    tags: Array.isArray(input.tags) ? input.tags.map(tag => String(tag).trim()).filter(Boolean).slice(0, 8) : [],
    bio: String(input.bio || '').trim(), about: String(input.about || '').trim(), sample: input.sample === true,
    color: /^v[1-6]$/.test(String(input.color)) ? String(input.color) : 'v3'
  };
  if (!profile.name || !profile.job || !profile.area || !profile.city || !profile.bio || !profile.about) return { error: 'Name, role, location, bio, and about are required.' };
  if (!states.some(state => state.name === profile.state)) return { error: 'Choose a valid Indian state or union territory.' };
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
  const expected = createHmac('sha256', razorpayKeySecret).update(`${orderId}|${paymentId}`).digest();
  let supplied;
  try { supplied = Buffer.from(signature, 'hex'); } catch { return { error: 'Payment signature is invalid.' }; }
  if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) return { error: 'Payment signature could not be verified.' };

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

async function handleApi(request, context) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const localRequest = loopbackRequest(request, context);
  const setupRequired = !(await usersStore.get('first-admin', { consistency: 'strong' }));
  const authUser = await getSessionUser(request);
  const setupAvailable = setupRequired && (localRequest || hasSecureAdminSetupToken);

  if (request.method !== 'GET' && request.headers.get('origin')) {
    try {
      if (new URL(request.headers.get('origin')).host !== url.host) return jsonResponse({ error: 'Cross-origin request blocked.' }, 403);
    } catch { return jsonResponse({ error: 'Invalid request origin.' }, 403); }
  }

  if (pathname === '/api/health' && request.method === 'GET') return jsonResponse({ ok: true });
  if (pathname === '/api/payments/config' && request.method === 'GET') {
    const enabled = razorpayConfigured;
    return jsonResponse({ enabled, mode: enabled ? (razorpayKeyId.startsWith('rzp_test_') ? 'test' : 'live') : 'disabled', keyId: enabled ? razorpayKeyId : '', currency: razorpayCurrency });
  }
  if (pathname === '/api/auth/status' && request.method === 'GET') {
    return jsonResponse({ setupRequired: setupAvailable, setupBlocked: setupRequired && !setupAvailable, setupKeyRequired: setupAvailable && !localRequest, user: publicUser(authUser) });
  }
  if (pathname === '/api/auth/me' && request.method === 'GET') {
    return authUser ? jsonResponse({ user: publicUser(authUser) }) : jsonResponse({ error: 'Sign in to continue.' }, 401);
  }
  if (pathname === '/api/auth/register' && request.method === 'POST') {
    if (await rateLimited(context, 'register', 8, 15 * 60 * 1000)) return jsonResponse({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
    const result = await createAccount(await readJson(request));
    if (result.error) return jsonResponse({ error: result.error }, 400);
    return jsonResponse({ user: publicUser(result.user) }, 201, await setSession(request, result.user));
  }
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    if (await rateLimited(context, 'login', 10, 15 * 60 * 1000)) return jsonResponse({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, 429);
    const input = await readJson(request);
    const email = String(input.email || '').trim().toLowerCase();
    const user = await loadUser(email);
    if (!await passwordMatches(user, input.password)) return jsonResponse({ error: 'Email or password is incorrect.' }, 401);
    return jsonResponse({ user: publicUser(user) }, 200, await setSession(request, user));
  }
  if (pathname === '/api/auth/setup-admin' && request.method === 'POST') {
    if (!setupRequired) return jsonResponse({ error: 'Admin setup has already been completed.' }, 409);
    if (!localRequest && !hasSecureAdminSetupToken) return jsonResponse({ error: 'Remote admin setup is disabled. Configure an ADMIN_SETUP_TOKEN with at least 32 characters on Netlify first.' }, 403);
    if (await rateLimited(context, 'setup', 5, 15 * 60 * 1000)) return jsonResponse({ error: 'Too many setup attempts. Try again later.' }, 429);
    const input = await readJson(request);
    if (!localRequest && !sameSecret(input.setupKey, adminSetupToken)) return jsonResponse({ error: 'Admin setup key is invalid.' }, 403);
    const result = await createAccount(input, 'admin');
    if (result.error) return jsonResponse({ error: result.error }, 400);
    return jsonResponse({ user: publicUser(result.user) }, 201, await setSession(request, result.user));
  }
  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    return jsonResponse({ ok: true }, 200, await clearSession(request));
  }
  if (pathname === '/api/auth/me/favorites' && request.method === 'PUT') {
    if (!authUser) return jsonResponse({ error: 'Sign in to save roommates to your account.' }, 401);
    const input = await readJson(request);
    if (!Array.isArray(input.favorites) || input.favorites.length > 200) return jsonResponse({ error: 'Favorite list is invalid.' }, 400);
    const profiles = await getProfiles();
    const validIds = new Set(profiles.map(profile => Number(profile.id)));
    const favorites = [...new Set(input.favorites.map(Number).filter(id => Number.isInteger(id) && validIds.has(id)))];
    const { role: _role, ...storedUser } = authUser;
    storedUser.favorites = favorites;
    await usersStore.set(`email-${authUser.email}`, JSON.stringify(storedUser));
    return jsonResponse({ favorites });
  }

  if (pathname === '/api/bookings/order' && request.method === 'POST') {
    if (!authUser) return jsonResponse({ error: 'Sign in before requesting a room booking.' }, 401);
    if (!razorpayConfigured) return jsonResponse({ error: 'Secure online payments are not configured yet.' }, 503);
    if (await rateLimited(context, 'booking', 5, 60 * 1000)) return jsonResponse({ error: 'Too many booking attempts. Try again in a minute.' }, 429);
    const input = await readJson(request);
    const profiles = await getProfiles();
    const profile = profiles.find(item => Number(item.id) === Number(input.profileId));
    if (!profile || profile.active === false) return jsonResponse({ error: 'This listing is not available.' }, 404);
    if (profile.sample) return jsonResponse({ error: 'Fictional project samples cannot accept bookings or payments.' }, 400);
    const type = String(input.type || '');
    if (!['booking', 'prebooking'].includes(type)) return jsonResponse({ error: 'Choose a valid booking option.' }, 400);
    const amount = type === 'booking' ? profile.bookingAmount : profile.prebookingAmount;
    if (!Number.isInteger(amount) || amount < 1 || !profile.bookingTerms) return jsonResponse({ error: 'This listing is not ready to accept bookings.' }, 400);
    const booking = {
      id: randomBytes(16).toString('hex'), userId: authUser.id, userEmail: authUser.email, userName: authUser.name,
      listingId: profile.id, listingName: profile.name, city: profile.city, state: profile.state,
      type, amount, amountPaise: amount * 100, currency: razorpayCurrency, status: 'creating',
      orderId: '', termsSnapshot: profile.bookingTerms, createdAt: new Date().toISOString()
    };
    try {
      const order = await createRazorpayOrder(booking);
      booking.orderId = order.id;
      booking.status = 'pending';
      const bookings = await getBookings();
      bookings.push(booking);
      await saveBookings(bookings);
      return jsonResponse({ bookingId: booking.id, keyId: razorpayKeyId, orderId: order.id, amount: order.amount, currency: order.currency }, 201);
    } catch (error) {
      return jsonResponse({ error: error.name === 'TimeoutError' || error.name === 'AbortError' ? 'The payment provider took too long to respond. Please try again.' : error.message || 'Could not start checkout.' }, 502);
    }
  }
  if (pathname === '/api/bookings/verify' && request.method === 'POST') {
    if (!authUser) return jsonResponse({ error: 'Sign in to verify this booking payment.' }, 401);
    if (!razorpayConfigured) return jsonResponse({ error: 'Secure online payments are not configured yet.' }, 503);
    const input = await readJson(request);
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === String(input.bookingId || '') && item.userId === authUser.id);
    if (!booking || !booking.orderId || !['pending', 'authorized'].includes(booking.status)) return jsonResponse({ error: 'Pending booking not found.' }, 404);
    try {
      const verification = await verifyRazorpayPayment(booking, input);
      if (verification.error) return jsonResponse({ error: verification.error }, 400);
      booking.status = verification.status;
      booking.paymentId = verification.paymentId;
      booking.paidAt = verification.status === 'paid' ? new Date().toISOString() : null;
      await saveBookings(bookings);
      return jsonResponse({ status: booking.status, bookingId: booking.id });
    } catch {
      return jsonResponse({ error: 'Payment verification is temporarily unavailable. The booking remains pending.' }, 502);
    }
  }
  if (pathname === '/api/admin/bookings' && request.method === 'GET') {
    if (!authUser) return jsonResponse({ error: 'Admin sign-in is required.' }, 401);
    if (authUser.role !== 'admin') return jsonResponse({ error: 'Administrator access is required.' }, 403);
    const bookings = await getBookings();
    return jsonResponse(bookings.map(({ amountPaise, termsSnapshot, ...item }) => item));
  }

  if (pathname === '/api/states' && request.method === 'GET') return jsonResponse(states);
  if (pathname === '/api/profiles' && request.method === 'GET') {
    const profiles = await getProfiles();
    return jsonResponse(authUser?.role === 'admin' ? profiles : profiles.filter(profile => profile.active !== false));
  }
  const profileWrite = (pathname === '/api/profiles' && ['PUT', 'POST'].includes(request.method)) || (/^\/api\/profiles\/\d+$/.test(pathname) && ['PUT', 'PATCH'].includes(request.method));
  if (profileWrite && !authUser) return jsonResponse({ error: 'Admin sign-in is required to manage roommate profiles.' }, 401);
  if (profileWrite && authUser.role !== 'admin') return jsonResponse({ error: 'Your account does not have admin access.' }, 403);
  if (pathname === '/api/profiles' && request.method === 'PUT') {
    const input = await readJson(request);
    if (!Array.isArray(input)) return jsonResponse({ error: 'Profile collection must be a JSON array.' }, 400);
    const ids = new Set();
    const updated = [];
    for (const item of input) {
      const id = Number(item.id);
      const { profile, error } = validateProfile(item);
      if (!Number.isInteger(id) || id < 1 || ids.has(id)) return jsonResponse({ error: 'Every profile needs a unique positive ID.' }, 400);
      if (error) return jsonResponse({ error }, 400);
      ids.add(id);
      updated.push({ ...profile, id, active: item.active !== false });
    }
    await profilesStore.set('all', JSON.stringify(updated));
    return jsonResponse(updated);
  }
  if (pathname === '/api/profiles' && request.method === 'POST') {
    const input = await readJson(request);
    const { profile, error } = validateProfile(input);
    if (error) return jsonResponse({ error }, 400);
    const profiles = await getProfiles();
    const created = { ...profile, id: Math.max(0, ...profiles.map(person => Number(person.id) || 0)) + 1, active: true };
    profiles.push(created);
    await profilesStore.set('all', JSON.stringify(profiles));
    return jsonResponse(created, 201);
  }
  const match = pathname.match(/^\/api\/profiles\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    const profiles = await getProfiles();
    const index = profiles.findIndex(person => Number(person.id) === id);
    if (index === -1) return jsonResponse({ error: 'Profile not found.' }, 404);
    if (request.method === 'PUT') {
      const input = await readJson(request);
      const { profile, error } = validateProfile(input);
      if (error) return jsonResponse({ error }, 400);
      profiles[index] = { ...profile, id, active: profiles[index].active !== false };
      await profilesStore.set('all', JSON.stringify(profiles));
      return jsonResponse(profiles[index]);
    }
    if (request.method === 'PATCH') {
      const input = await readJson(request);
      if (typeof input.active !== 'boolean') return jsonResponse({ error: 'Set active to true or false.' }, 400);
      profiles[index].active = input.active;
      await profilesStore.set('all', JSON.stringify(profiles));
      return jsonResponse(profiles[index]);
    }
  }
  return jsonResponse({ error: 'API route not found.' }, 404);
}

export default async function handler(request, context) {
  try {
    return await handleApi(request, context);
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    return jsonResponse({ error: status === 500 ? 'Server error.' : error.message }, status);
  }
}

export const config = { path: '/api/*' };
