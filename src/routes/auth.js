import { Router } from "express";
import { v4 as uuidv4 } from "uuid";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import pool from "../db.js";

const router = Router();
let passwordColumnReady = false;
const DEFAULT_CATEGORIES = [
  { name: "An uong", cat_type: "CHI", icon: "🍜", color: "#EF4444" },
  { name: "Di chuyen", cat_type: "CHI", icon: "🚕", color: "#F59E0B" },
  { name: "Mua sam", cat_type: "CHI", icon: "🛍️", color: "#EC4899" },
  { name: "Hoa don", cat_type: "CHI", icon: "📄", color: "#8B5CF6" },
  { name: "Giai tri", cat_type: "CHI", icon: "🎬", color: "#6366F1" },
  { name: "Hoc tap", cat_type: "CHI", icon: "📚", color: "#14B8A6" },
  { name: "Suc khoe", cat_type: "CHI", icon: "💊", color: "#10B981" },
  { name: "Chi tieu khac", cat_type: "CHI", icon: "📦", color: "#6B7280" },
  { name: "Luong", cat_type: "THU", icon: "💰", color: "#22C55E" },
  { name: "Thuong", cat_type: "THU", icon: "🎁", color: "#0EA5E9" },
  { name: "Lam them", cat_type: "THU", icon: "💼", color: "#06B6D4" },
  { name: "Dau tu", cat_type: "THU", icon: "📈", color: "#3B82F6" },
  { name: "Thu nhap khac", cat_type: "THU", icon: "✨", color: "#84CC16" }
];

async function ensurePasswordHashColumn() {
  if (passwordColumnReady) return;
  try {
    await pool.query("ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) NULL AFTER email");
  } catch (err) {
    if (err?.code !== "ER_DUP_FIELDNAME") throw err;
  }
  passwordColumnReady = true;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `s2$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  const [version, salt, expectedHex] = stored.split("$");
  if (version !== "s2" || !salt || !expectedHex) return false;

  const derivedHex = scryptSync(password, salt, 64).toString("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const derivedBuf = Buffer.from(derivedHex, "hex");
  if (expectedBuf.length !== derivedBuf.length) return false;
  return timingSafeEqual(expectedBuf, derivedBuf);
}

function isStrongPassword(password) {
  const text = String(password || "");
  return text.length >= 8 && /[A-Z]/.test(text) && /\d/.test(text);
}

function mapUser(row) {
  return {
    uid: row.uid,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone || "",
    avatar_url: row.avatar_url || null
  };
}

router.post("/login", async (req, res) => {
  try {
    await ensurePasswordHashColumn();
    const { email_or_phone, password } = req.body || {};

    if (!email_or_phone || !password) {
      return res.status(400).json({ ok: false, message: "Missing email_or_phone or password" });
    }

    const [rows] = await pool.query(
      "SELECT uid, full_name, email, phone, avatar_url, password_hash FROM users WHERE email = ? OR phone = ? LIMIT 1",
      [email_or_phone, email_or_phone]
    );

    if (!rows.length) {
      return res.status(401).json({ ok: false, message: "User not found" });
    }

    const userRow = rows[0];
    if (userRow.password_hash) {
      if (!verifyPassword(password, userRow.password_hash)) {
        return res.status(401).json({ ok: false, message: "Wrong password" });
      }
    } else {
      // Backward compatibility for old rows without password_hash.
      await pool.query("UPDATE users SET password_hash = ? WHERE uid = ?", [hashPassword(password), userRow.uid]);
    }

    const user = mapUser(userRow);
    return res.json({ ok: true, user, token: `demo-${user.uid}` });
  } catch (_err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/register", async (req, res) => {
  try {
    await ensurePasswordHashColumn();
    const { full_name, email, phone, password } = req.body || {};

    if (!full_name || !email || !password) {
      return res.status(400).json({ ok: false, message: "Missing full_name, email or password" });
    }
    if (!isStrongPassword(password)) {
      return res.status(400).json({ ok: false, message: "Password must be >= 8 chars and include uppercase + number" });
    }

    const [existingEmail] = await pool.query(
      "SELECT uid FROM users WHERE email = ? LIMIT 1",
      [email]
    );
    if (existingEmail.length) {
      return res.status(409).json({ ok: false, message: "Email already exists" });
    }

    if (phone) {
      const [existingPhone] = await pool.query(
        "SELECT uid FROM users WHERE phone = ? LIMIT 1",
        [phone]
      );
      if (existingPhone.length) {
        return res.status(409).json({ ok: false, message: "Phone already exists" });
      }
    }

    const uid = uuidv4();
    await pool.query(
      "INSERT INTO users (uid, full_name, email, phone, avatar_url, password_hash) VALUES (?, ?, ?, ?, NULL, ?)",
      [uid, full_name, email, phone || "", hashPassword(password)]
    );
    await pool.query("INSERT IGNORE INTO user_settings (uid) VALUES (?)", [uid]);
    await pool.query("INSERT IGNORE INTO subscriptions (uid) VALUES (?)", [uid]);
    await pool.query(
      "INSERT INTO wallets (uid, name, icon, color, balance, currency) VALUES (?, 'Tien mat', '💵', '#10B981', 0, 'VND')",
      [uid]
    );
    for (let i = 0; i < DEFAULT_CATEGORIES.length; i += 1) {
      const c = DEFAULT_CATEGORIES[i];
      await pool.query(
        `INSERT INTO categories (uid, name, cat_type, icon, color, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        [uid, c.name, c.cat_type, c.icon, c.color, i]
      );
    }

    const [userRows] = await pool.query(
      "SELECT uid, full_name, email, phone, avatar_url FROM users WHERE uid = ? LIMIT 1",
      [uid]
    );

    const user = mapUser(userRows[0]);
    return res.json({ ok: true, user, token: `demo-${user.uid}` });
  } catch (_err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/reset-password", async (req, res) => {
  try {
    await ensurePasswordHashColumn();
    const { identifier, new_password } = req.body || {};

    if (!identifier || !new_password) {
      return res.status(400).json({ ok: false, message: "Missing identifier or new_password" });
    }
    if (!isStrongPassword(new_password)) {
      return res.status(400).json({ ok: false, message: "Password must be >= 8 chars and include uppercase + number" });
    }

    const [rows] = await pool.query(
      "SELECT uid, full_name, email, phone, avatar_url FROM users WHERE email = ? OR phone = ? LIMIT 1",
      [identifier, identifier]
    );

    if (!rows.length) {
      return res.status(404).json({ ok: false, message: "User not found" });
    }

    await pool.query("UPDATE users SET password_hash = ? WHERE uid = ?", [hashPassword(new_password), rows[0].uid]);
    return res.json({ ok: true, user: mapUser(rows[0]), message: "Password updated" });
  } catch (_err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

async function upsertSocialUser({ provider, provider_uid, email, full_name, avatar_url }) {
  await ensurePasswordHashColumn();
  const [rows] = await pool.query(
    "SELECT uid, full_name, email, phone, avatar_url FROM users WHERE email = ? LIMIT 1",
    [email]
  );

  let uid;
  if (rows.length) {
    uid = rows[0].uid;
  } else {
    uid = uuidv4();
    await pool.query(
      "INSERT INTO users (uid, full_name, email, phone, avatar_url) VALUES (?, ?, ?, '', ?)",
      [uid, full_name, email, avatar_url || null]
    );
    await pool.query("INSERT IGNORE INTO user_settings (uid) VALUES (?)", [uid]);
    await pool.query("INSERT IGNORE INTO subscriptions (uid) VALUES (?)", [uid]);
  }

  await pool.query(
    "INSERT IGNORE INTO auth_providers (uid, provider, provider_uid) VALUES (?, ?, ?)",
    [uid, provider, provider_uid || null]
  );

  const [userRows] = await pool.query(
    "SELECT uid, full_name, email, phone, avatar_url FROM users WHERE uid = ? LIMIT 1",
    [uid]
  );

  return mapUser(userRows[0]);
}

router.post("/google", async (req, res) => {
  try {
    const { provider_uid, email, full_name, avatar_url } = req.body || {};

    if (!email || !full_name) {
      return res.status(400).json({ ok: false, message: "Missing email or full_name" });
    }

    const user = await upsertSocialUser({
      provider: "google",
      provider_uid,
      email,
      full_name,
      avatar_url
    });

    return res.json({ ok: true, user, token: `demo-${user.uid}` });
  } catch (_err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/facebook", async (req, res) => {
  try {
    const { provider_uid, email, full_name, avatar_url } = req.body || {};

    if (!email || !full_name) {
      return res.status(400).json({ ok: false, message: "Missing email or full_name" });
    }

    const user = await upsertSocialUser({
      provider: "facebook",
      provider_uid,
      email,
      full_name,
      avatar_url
    });

    return res.json({ ok: true, user, token: `demo-${user.uid}` });
  } catch (_err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

export default router;
