'use strict';

/*
 * Site user accounts: storage in a JSON file, password hashing (scrypt)
 * and signed session tokens. No external dependencies.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const USER_LIMITS = {
  name: 100,
  email: 254,
  passwordMin: 8,
  passwordMax: 128
};

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"_]+\.[^\s@<>()[\]\\,;:"_]{2,}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64url');
  const expected = Buffer.from(parts[2], 'base64url');
  const actual = crypto.scryptSync(password, salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// A real hash to compare against when the e-mail is unknown, so the response time stays the same.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

function stripControl(text) {
  return text.replace(/[\u0000-\u001F\u007F]/g, '');
}

function validateRegistration(body) {
  const fields = {};
  const isObject = body !== null && typeof body === 'object' && !Array.isArray(body);
  if (!isObject) return { fields: { form: 'invalid' } };

  const name = typeof body.name === 'string' ? stripControl(body.name).trim() : '';
  if (name.length < 2 || name.length > USER_LIMITS.name) fields.name = 'invalid';

  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
  if (!email || email.length > USER_LIMITS.email || !EMAIL_RE.test(email)) fields.email = 'invalid';

  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < USER_LIMITS.passwordMin || password.length > USER_LIMITS.passwordMax) {
    fields.password = 'too_short';
  } else if (!/[A-Za-zА-Яа-яЁё]/.test(password) || !/\d/.test(password)) {
    fields.password = 'weak';
  }

  if (Object.keys(fields).length > 0) return { fields };
  return { value: { name, email, password } };
}

// ---------------------------------------------------------------------------
// Storage (JSON file, atomic writes, writes queued one after another)
// ---------------------------------------------------------------------------

function publicUser(user) {
  const providers = [];
  if (user.passwordHash) providers.push('password');
  if (user.googleId) providers.push('google');
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    picture: user.picture || null,
    providers,
    createdAt: user.createdAt
  };
}

function createUserStore(file, logger = console) {
  let users = [];
  let queue = Promise.resolve();

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      users = Array.isArray(parsed.users) ? parsed.users.filter((u) => u && u.id && u.email && (u.passwordHash || u.googleId)) : [];
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error(`[users] Could not read ${file}: ${error.message}. Starting with no users.`);
      users = [];
    }
  }

  async function persist() {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify({ version: 1, users }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(tmp, file);
  }

  function findByEmail(email) {
    const wanted = normalizeEmail(email);
    return users.find((u) => u.email === wanted) || null;
  }

  function findById(id) {
    return users.find((u) => u.id === id) || null;
  }

  // Returns the new user, or null when the e-mail is already registered.
  function create({ name, email, password }) {
    const run = queue.then(async () => {
      if (findByEmail(email)) return null;
      const user = {
        id: crypto.randomUUID(),
        name,
        email: normalizeEmail(email),
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString()
      };
      users.push(user);
      try {
        await persist();
      } catch (error) {
        users = users.filter((u) => u.id !== user.id);
        throw error;
      }
      return user;
    });
    queue = run.catch(() => {});
    return run;
  }

  // Returns the user when the password matches, otherwise null.
  // Accounts created with Google have no password and cannot sign in this way.
  function authenticate(email, password) {
    const user = typeof email === 'string' ? findByEmail(email) : null;
    const hash = user && user.passwordHash ? user.passwordHash : DUMMY_HASH;
    const ok = verifyPassword(typeof password === 'string' ? password : '', hash);
    return ok && user && user.passwordHash ? user : null;
  }

  function findByGoogleId(googleId) {
    return users.find((u) => u.googleId === googleId) || null;
  }

  // Sign in with Google: find the user by Google id, otherwise link Google to an account
  // with the same (verified) e-mail, otherwise create a new account without a password.
  // Returns { user, created }.
  function upsertGoogle({ googleId, email, name, picture }) {
    const run = queue.then(async () => {
      let user = findByGoogleId(googleId);
      let created = false;
      let changed = false;
      if (!user) {
        user = findByEmail(email);
        if (user) {
          user.googleId = googleId;
          changed = true;
        }
      }
      if (!user) {
        user = {
          id: crypto.randomUUID(),
          name: (name || email.split('@')[0]).slice(0, USER_LIMITS.name),
          email: normalizeEmail(email),
          passwordHash: null,
          googleId,
          createdAt: new Date().toISOString()
        };
        users.push(user);
        created = true;
        changed = true;
      }
      if (picture && user.picture !== picture) {
        user.picture = picture;
        changed = true;
      }
      if (changed) {
        try {
          await persist();
        } catch (error) {
          if (created) users = users.filter((u) => u.id !== user.id);
          throw error;
        }
      }
      return { user, created };
    });
    queue = run.catch(() => {});
    return run;
  }

  load();
  return { findByEmail, findById, findByGoogleId, create, authenticate, upsertGoogle, count: () => users.length, reload: load };
}

// ---------------------------------------------------------------------------
// Session tokens: "<userId>.<expiresAt>.<signature>", signed with HMAC-SHA256.
// Stateless, so a user stays signed in after a server restart while SESSION_SECRET is unchanged.
// ---------------------------------------------------------------------------

function createTokenSigner(secret) {
  const key = secret && secret.length >= 16 ? secret : crypto.randomBytes(32).toString('hex');

  function sign(payload) {
    return crypto.createHmac('sha256', key).update(payload).digest('base64url');
  }

  return {
    issue(userId, ttlMs) {
      const expiresAt = Date.now() + ttlMs;
      const payload = `${userId}.${expiresAt}`;
      return { token: `${payload}.${sign(payload)}`, expiresAt };
    },
    verify(token) {
      if (typeof token !== 'string') return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = `${parts[0]}.${parts[1]}`;
      const expected = Buffer.from(sign(payload));
      const given = Buffer.from(parts[2]);
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
      const expiresAt = Number(parts[1]);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
      return { userId: parts[0], expiresAt };
    }
  };
}

module.exports = {
  USER_LIMITS,
  hashPassword,
  verifyPassword,
  validateRegistration,
  publicUser,
  createUserStore,
  createTokenSigner
};
