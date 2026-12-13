const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, as, pool, resetDb, createStaff, createUser, createDrug } = require('./helpers');

let staff;
before(async () => { await resetDb(); staff = await createStaff(); });
after(() => pool.end());

describe('authentication', () => {
  it('logs in and never returns the password hash', async () => {
    const res = await api.post('/api/auth/login').send({ username: staff.manager.username, password: 'password123' });
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.user.role, 'manager');
    assert.equal(res.body.user.password_hash, undefined);
  });

  it('treats usernames case-insensitively', async () => {
    const res = await api.post('/api/auth/login').send({ username: staff.manager.username.toUpperCase(), password: 'password123' });
    assert.equal(res.status, 200);
  });

  it('gives the same error for a wrong password and an unknown user', async () => {
    const wrong = await api.post('/api/auth/login').send({ username: staff.manager.username, password: 'nope' });
    const unknown = await api.post('/api/auth/login').send({ username: 'ghost-user', password: 'nope' });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');
    assert.deepEqual(wrong.body.error, unknown.body.error);
  });

  it('rejects login for a disabled account', async () => {
    const off = await createUser('cashier', { active: false });
    const res = await api.post('/api/auth/login').send({ username: off.username, password: 'password123' });
    assert.equal(res.status, 401);
  });

  it('rejects missing, malformed and forged tokens', async () => {
    assert.equal((await api.get('/api/drugs')).status, 401);
    assert.equal((await api.get('/api/drugs').set('Authorization', 'Bearer garbage')).status, 401);
    assert.equal((await api.get('/api/drugs').set('Authorization', 'Basic abc')).status, 401);
  });

  it('stops honouring a token as soon as the account is disabled', async () => {
    const u = await createUser('cashier');
    assert.equal((await as(u).get('/api/drugs')).status, 200);
    await pool.query('UPDATE users SET active = false WHERE id = $1', [u.id]);
    assert.equal((await as(u).get('/api/drugs')).status, 401);
  });

  it('changes a password only with the correct current one', async () => {
    const u = await createUser('pharmacist');
    assert.equal((await as(u).post('/api/auth/change-password', { current_password: 'wrong', new_password: 'newpassword1' })).status, 400);
    assert.equal((await as(u).post('/api/auth/change-password', { current_password: 'password123', new_password: 'short' })).status, 400);
    assert.equal((await as(u).post('/api/auth/change-password', { current_password: 'password123', new_password: 'newpassword1' })).status, 204);
    assert.equal((await api.post('/api/auth/login').send({ username: u.username, password: 'newpassword1' })).status, 200);
    assert.equal((await api.post('/api/auth/login').send({ username: u.username, password: 'password123' })).status, 401);
  });
});

describe('role-based access', () => {
  it('lets only managers manage users', async () => {
    assert.equal((await as(staff.cashier).get('/api/users')).status, 403);
    assert.equal((await as(staff.pharmacist).get('/api/users')).status, 403);
    assert.equal((await as(staff.manager).get('/api/users')).status, 200);
  });

  it('lets only managers create drugs, but everyone read them', async () => {
    const body = { name: 'Panadol', active_ingredient: 'Paracetamol', form: 'Tablet', strength: '500mg', unit_price: '25.50' };
    assert.equal((await as(staff.cashier).post('/api/drugs', body)).status, 403);
    assert.equal((await as(staff.pharmacist).post('/api/drugs', body)).status, 403);
    assert.equal((await as(staff.manager).post('/api/drugs', body)).status, 201);
    assert.equal((await as(staff.cashier).get('/api/drugs')).status, 200);
  });

  it('keeps financial and AI reports away from cashiers and pharmacists', async () => {
    for (const path of ['/api/reports/sales', '/api/reports/inventory', '/api/reports/top-selling', '/api/ai/forecast', '/api/ai/anomalies', '/api/purchase-orders']) {
      assert.equal((await as(staff.cashier).get(path)).status, 403, `cashier ${path}`);
      assert.equal((await as(staff.pharmacist).get(path)).status, 403, `pharmacist ${path}`);
      assert.equal((await as(staff.manager).get(path)).status, 200, `manager ${path}`);
    }
  });

  it('gives pharmacists the controlled-drug register but not cashiers', async () => {
    assert.equal((await as(staff.cashier).get('/api/reports/controlled-register')).status, 403);
    assert.equal((await as(staff.pharmacist).get('/api/reports/controlled-register')).status, 200);
  });
});

describe('user administration', () => {
  it('creates users with validation and hides password hashes', async () => {
    const m = as(staff.manager);
    assert.equal((await m.post('/api/users', { username: 'ab', full_name: 'X', password: 'password123', role: 'cashier' })).status, 400);
    assert.equal((await m.post('/api/users', { username: 'newcashier', full_name: 'X', password: 'short', role: 'cashier' })).status, 400);
    assert.equal((await m.post('/api/users', { username: 'new cashier', full_name: 'X', password: 'password123', role: 'cashier' })).status, 400);
    assert.equal((await m.post('/api/users', { username: 'newcashier', full_name: 'X', password: 'password123', role: 'boss' })).status, 400);
    const ok = await m.post('/api/users', { username: 'NewCashier', full_name: 'New Cashier', password: 'password123', role: 'cashier' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.username, 'newcashier');
    assert.equal(ok.body.password_hash, undefined);
    assert.equal((await m.post('/api/users', { username: 'newcashier', full_name: 'Dup', password: 'password123', role: 'cashier' })).status, 409);
  });

  it('prevents a manager from disabling or demoting themselves', async () => {
    const m = as(staff.manager);
    const a = await m.patch(`/api/users/${staff.manager.id}`, { active: false });
    const b = await m.patch(`/api/users/${staff.manager.id}`, { role: 'cashier' });
    assert.equal(a.status, 409);
    assert.equal(b.status, 409);
    assert.equal(a.body.error.code, 'SELF_LOCKOUT');
  });

  it('disables another user and resets their password', async () => {
    const m = as(staff.manager);
    const u = await createUser('cashier');
    assert.equal((await m.patch(`/api/users/${u.id}`, { password: 'resetpass123' })).status, 200);
    assert.equal((await api.post('/api/auth/login').send({ username: u.username, password: 'resetpass123' })).status, 200);
    assert.equal((await m.patch(`/api/users/${u.id}`, { active: false })).status, 200);
    assert.equal((await api.post('/api/auth/login').send({ username: u.username, password: 'resetpass123' })).status, 401);
    assert.equal((await m.patch(`/api/users/${u.id}`, {})).status, 400);
    assert.equal((await m.patch('/api/users/999999', { active: true })).status, 404);
    assert.equal((await m.patch('/api/users/abc', { active: true })).status, 400);
  });
});

describe('API hygiene', () => {
  it('reports health', async () => {
    const res = await api.get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });

  it('returns JSON errors for unknown routes and malformed JSON', async () => {
    const nf = await as(staff.manager).get('/api/nope');
    assert.equal(nf.status, 404);
    assert.equal(nf.body.error.code, 'NOT_FOUND');
    const bad = await api.post('/api/auth/login').set('Content-Type', 'application/json').send('{broken');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'INVALID_JSON');
  });

  it('returns field-level validation details', async () => {
    const res = await as(staff.manager).post('/api/drugs', { name: '', unit_price: '1.234' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.ok(res.body.error.details.some((d) => d.path === 'unit_price'));
    assert.ok(res.body.error.details.some((d) => d.path === 'name'));
  });

  it('never leaks SQL errors', async () => {
    await createDrug({ name: 'Dup', form: 'Tablet', strength: '1mg' });
    const res = await as(staff.manager).post('/api/drugs', { name: 'Dup', active_ingredient: 'x', form: 'Tablet', strength: '1mg', unit_price: '1' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DUPLICATE');
    assert.ok(!JSON.stringify(res.body).includes('violates'));
  });
});
