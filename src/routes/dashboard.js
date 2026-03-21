import { Router } from "express";
import pool from "../db.js";

const router = Router();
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

function monthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function toYm(value) {
  if (!value) return monthKey();
  const raw = String(value);
  if (raw.length >= 7) return raw.slice(0, 7);
  return monthKey();
}

function toDateTime(value) {
  if (!value) return new Date();
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return new Date();
  return d;
}

async function resolveUid({ uid, email }, conn = pool) {
  if (uid) return uid;
  if (!email) return null;
  const [rows] = await conn.query("SELECT uid FROM users WHERE email = ? LIMIT 1", [email]);
  return rows.length ? rows[0].uid : null;
}

async function ensureStarterData(uid, conn = pool) {
  const [[walletCountRow]] = await conn.query(
    "SELECT COUNT(*) AS total FROM wallets WHERE uid = ? AND is_archived = 0",
    [uid]
  );
  if (Number(walletCountRow.total || 0) === 0) {
    await conn.query(
      "INSERT INTO wallets (uid, name, icon, color, balance, currency) VALUES (?, 'Tien mat', '💵', '#10B981', 0, 'VND')",
      [uid]
    );
  }

  const [[categoryCountRow]] = await conn.query(
    "SELECT COUNT(*) AS total FROM categories WHERE uid = ? AND is_archived = 0",
    [uid]
  );
  if (Number(categoryCountRow.total || 0) === 0) {
    for (let i = 0; i < DEFAULT_CATEGORIES.length; i += 1) {
      const c = DEFAULT_CATEGORIES[i];
      await conn.query(
        `INSERT INTO categories (uid, name, cat_type, icon, color, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        [uid, c.name, c.cat_type, c.icon, c.color, i]
      );
    }
  }
}

async function getUserTier(uid, conn = pool) {
  const [rows] = await conn.query(
    `SELECT tier, active, end_at
     FROM subscriptions
     WHERE uid = ?
     LIMIT 1`,
    [uid]
  );
  if (!rows.length) return "free";
  const row = rows[0];
  if (!row.active) return "free";
  if (row.end_at && new Date(row.end_at).getTime() < Date.now()) return "free";
  return String(row.tier || "free").toLowerCase();
}

function tierRank(tier) {
  const t = String(tier || "free").toLowerCase();
  if (t === "family") return 3;
  if (t === "pro") return 2;
  if (t === "basic") return 1;
  return 0;
}

async function ensurePlan(uid, requiredTier, conn = pool) {
  const currentTier = await getUserTier(uid, conn);
  if (tierRank(currentTier) < tierRank(requiredTier)) {
    const err = new Error("Premium required");
    err.code = "PREMIUM_REQUIRED";
    err.requiredTier = requiredTier;
    err.currentTier = currentTier;
    throw err;
  }
}

function premiumError(res, err) {
  return res.status(403).json({
    ok: false,
    code: "PREMIUM_REQUIRED",
    message: `Cần gói ${String(err.requiredTier || "basic").toUpperCase()} trở lên`,
    required_tier: err.requiredTier || "basic",
    current_tier: err.currentTier || "free"
  });
}

async function recomputeBudgetSpent(conn, uid, ym, categoryId) {
  const [[sumRow]] = await conn.query(
    `SELECT COALESCE(SUM(amount), 0) AS spent
     FROM transactions
     WHERE uid = ? AND ym = ? AND tx_type = 'CHI' AND category_id = ?`,
    [uid, ym, categoryId]
  );
  await conn.query(
    `UPDATE budgets
     SET spent_amount = ?,
         alert80 = IF(limit_amount > 0 AND ? / limit_amount >= 0.8, 1, 0),
         alert100 = IF(limit_amount > 0 AND ? / limit_amount >= 1, 1, 0)
     WHERE uid = ? AND ym = ? AND category_id = ?`,
    [sumRow.spent, sumRow.spent, sumRow.spent, uid, ym, categoryId]
  );

  const [[budgetRow]] = await conn.query(
    "SELECT limit_amount, spent_amount, alert80, alert100 FROM budgets WHERE uid = ? AND ym = ? AND category_id = ? LIMIT 1",
    [uid, ym, categoryId]
  );
  if (!budgetRow) return;

  const createAlert = async (level) => {
    const deepLink = `budget:${ym}:${categoryId}:${level}`;
    const [existedRows] = await conn.query(
      "SELECT noti_id FROM notifications WHERE uid = ? AND deep_link = ? LIMIT 1",
      [uid, deepLink]
    );
    if (existedRows.length) return;

    const title = level === "100" ? "Vượt ngân sách" : "Cảnh báo ngân sách";
    const body = level === "100"
      ? `Danh mục đã vượt ngân sách (${Number(budgetRow.spent_amount).toLocaleString()}/${Number(budgetRow.limit_amount).toLocaleString()})`
      : `Danh mục đã dùng 80% ngân sách (${Number(budgetRow.spent_amount).toLocaleString()}/${Number(budgetRow.limit_amount).toLocaleString()})`;

    await conn.query(
      `INSERT INTO notifications (uid, title, body, noti_type, deep_link, is_read)
       VALUES (?, ?, ?, 'budget', ?, 0)`,
      [uid, title, body, deepLink]
    );
  };

  if (Number(budgetRow.alert100) === 1) {
    await createAlert("100");
  } else if (Number(budgetRow.alert80) === 1) {
    await createAlert("80");
  }
}

async function recomputeMonthlySummary(conn, uid, ym) {
  const [[agg]] = await conn.query(
    `SELECT
        COALESCE(SUM(CASE WHEN tx_type = 'THU' THEN amount ELSE 0 END), 0) AS total_income,
        COALESCE(SUM(CASE WHEN tx_type = 'CHI' THEN amount ELSE 0 END), 0) AS total_expense
     FROM transactions
     WHERE uid = ? AND ym = ?`,
    [uid, ym]
  );

  const totalIncome = Number(agg.total_income || 0);
  const totalExpense = Number(agg.total_expense || 0);
  const net = totalIncome - totalExpense;

  await conn.query(
    `INSERT INTO monthly_summaries (uid, ym, total_income, total_expense, net)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       total_income = VALUES(total_income),
       total_expense = VALUES(total_expense),
       net = VALUES(net)`,
    [uid, ym, totalIncome, totalExpense, net]
  );
}

router.get("/", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid or email" });
    }
    await ensureStarterData(uid);

    const currentYm = toYm(req.query?.ym);

    const [
      [userRows],
      [walletRows],
      [categoryRows],
      [budgetRows],
      [goalRows],
      [txRows],
      [summaryRows],
      [subRows]
    ] = await Promise.all([
      pool.query("SELECT uid, full_name, email, phone, avatar_url FROM users WHERE uid = ? LIMIT 1", [uid]),
      pool.query("SELECT wallet_id, name, balance, icon, color FROM wallets WHERE uid = ? AND is_archived = 0 ORDER BY wallet_id DESC", [uid]),
      pool.query("SELECT category_id, name, cat_type, icon, color FROM categories WHERE uid = ? AND is_archived = 0 ORDER BY sort_order ASC, category_id DESC", [uid]),
      pool.query("SELECT budget_id, category_id, limit_amount, spent_amount, alert80, alert100 FROM budgets WHERE uid = ? AND ym = ?", [uid, currentYm]),
      pool.query("SELECT goal_id, name, target_amount, current_amount, due_date FROM goals WHERE uid = ? AND is_completed = 0 ORDER BY created_at DESC LIMIT 10", [uid]),
      pool.query("SELECT tx_id, tx_type, amount, wallet_id, category_id, note, occurred_at, wallet_name, category_name FROM transactions WHERE uid = ? ORDER BY occurred_at DESC LIMIT 30", [uid]),
      pool.query("SELECT total_income, total_expense, net FROM monthly_summaries WHERE uid = ? AND ym = ? LIMIT 1", [uid, currentYm]),
      pool.query("SELECT tier, active, start_at, end_at FROM subscriptions WHERE uid = ? LIMIT 1", [uid])
    ]);

    if (!userRows.length) {
      return res.status(404).json({ ok: false, message: "User not found" });
    }

    return res.json({
      ok: true,
      ym: currentYm,
      user: userRows[0],
      subscription: subRows[0] || { tier: "free", active: 1 },
      wallets: walletRows,
      categories: categoryRows,
      budgets: budgetRows,
      goals: goalRows,
      recent_transactions: txRows,
      monthly_summary: summaryRows[0] || null
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/wallets", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { name, balance = 0, icon = "💵", color = "#10B981" } = req.body || {};
    if (!uid || !name) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or name" });
    }

    const currentTier = await getUserTier(uid);
    if (currentTier === "free") {
      const [[countRow]] = await pool.query(
        "SELECT COUNT(*) AS total FROM wallets WHERE uid = ? AND is_archived = 0",
        [uid]
      );
      if (Number(countRow.total || 0) >= 3) {
        return res.status(403).json({
          ok: false,
          code: "PREMIUM_REQUIRED",
          message: "Gói FREE chỉ tối đa 3 ví",
          required_tier: "basic",
          current_tier: "free"
        });
      }
    }

    const [result] = await pool.query(
      `INSERT INTO wallets (uid, name, balance, icon, color)
       VALUES (?, ?, ?, ?, ?)`,
      [uid, name, Number(balance) || 0, icon, color]
    );

    return res.json({ ok: true, wallet_id: result.insertId });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.put("/wallets/:walletId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const walletId = Number(req.params.walletId);
    const { name, balance, icon, color } = req.body || {};
    if (!uid || !walletId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or walletId" });
    }

    await pool.query(
      `UPDATE wallets
       SET name = COALESCE(?, name),
           balance = COALESCE(?, balance),
           icon = COALESCE(?, icon),
           color = COALESCE(?, color)
       WHERE wallet_id = ? AND uid = ?`,
      [name ?? null, balance ?? null, icon ?? null, color ?? null, walletId, uid]
    );

    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.delete("/wallets/:walletId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const walletId = Number(req.params.walletId);
    if (!uid || !walletId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or walletId" });
    }

    await pool.query(
      "UPDATE wallets SET is_archived = 1 WHERE wallet_id = ? AND uid = ?",
      [walletId, uid]
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/categories", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { name, cat_type = "CHI", icon = "📦", color = "#6B7280" } = req.body || {};
    if (!uid || !name) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or name" });
    }

    const [result] = await pool.query(
      `INSERT INTO categories (uid, name, cat_type, icon, color)
       VALUES (?, ?, ?, ?, ?)`,
      [uid, name, cat_type, icon, color]
    );

    return res.json({ ok: true, category_id: result.insertId });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.put("/categories/:categoryId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const categoryId = Number(req.params.categoryId);
    const { name, cat_type, icon, color } = req.body || {};
    if (!uid || !categoryId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or categoryId" });
    }

    await pool.query(
      `UPDATE categories
       SET name = COALESCE(?, name),
           cat_type = COALESCE(?, cat_type),
           icon = COALESCE(?, icon),
           color = COALESCE(?, color)
       WHERE category_id = ? AND uid = ?`,
      [name ?? null, cat_type ?? null, icon ?? null, color ?? null, categoryId, uid]
    );

    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.delete("/categories/:categoryId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const categoryId = Number(req.params.categoryId);
    if (!uid || !categoryId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or categoryId" });
    }

    await pool.query(
      "UPDATE categories SET is_archived = 1 WHERE category_id = ? AND uid = ?",
      [categoryId, uid]
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/transactions", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || {}, conn);
    const {
      tx_type = "CHI",
      amount,
      wallet_id,
      category_id,
      note = "",
      occurred_at
    } = req.body || {};

    if (!uid || !amount || !wallet_id) {
      return res.status(400).json({ ok: false, message: "Missing uid/email, amount or wallet_id" });
    }

    const txType = String(tx_type).toUpperCase() === "THU" ? "THU" : "CHI";
    const amt = Number(amount) || 0;
    if (amt <= 0) {
      return res.status(400).json({ ok: false, message: "Amount must be > 0" });
    }

    const occurredAt = toDateTime(occurred_at);
    const ym = monthKey(occurredAt);

    await conn.beginTransaction();

    const [[walletRow]] = await conn.query(
      "SELECT wallet_id, name, balance FROM wallets WHERE wallet_id = ? AND uid = ? LIMIT 1",
      [wallet_id, uid]
    );
    if (!walletRow) {
      await conn.rollback();
      return res.status(404).json({ ok: false, message: "Wallet not found" });
    }

    let categoryName = null;
    let categoryIcon = null;
    let categoryColor = null;
    if (category_id) {
      const [[catRow]] = await conn.query(
        "SELECT category_id, name, icon, color FROM categories WHERE category_id = ? AND uid = ? LIMIT 1",
        [category_id, uid]
      );
      if (catRow) {
        categoryName = catRow.name;
        categoryIcon = catRow.icon;
        categoryColor = catRow.color;
      }
    }

    const [insertResult] = await conn.query(
      `INSERT INTO transactions
      (uid, tx_type, amount, wallet_id, category_id, note, occurred_at, ym, wallet_name, category_name, category_icon, category_color)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uid,
        txType,
        amt,
        wallet_id,
        category_id || null,
        note,
        occurredAt,
        ym,
        walletRow.name,
        categoryName,
        categoryIcon,
        categoryColor
      ]
    );

    const delta = txType === "THU" ? amt : -amt;
    await conn.query(
      "UPDATE wallets SET balance = balance + ? WHERE wallet_id = ? AND uid = ?",
      [delta, wallet_id, uid]
    );

    if (txType === "CHI" && category_id) {
      await recomputeBudgetSpent(conn, uid, ym, category_id);
    }

    await recomputeMonthlySummary(conn, uid, ym);

    await conn.commit();
    return res.json({ ok: true, tx_id: insertResult.insertId });
  } catch {
    await conn.rollback();
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.post("/budgets", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || {}, conn);
    const { category_id, limit_amount, ym } = req.body || {};
    if (!uid || !category_id || limit_amount == null) {
      return res.status(400).json({ ok: false, message: "Missing uid/email, category_id or limit_amount" });
    }

    const month = toYm(ym);
    const limit = Number(limit_amount) || 0;

    await conn.beginTransaction();

    await conn.query(
      `INSERT INTO budgets (uid, ym, category_id, limit_amount)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         limit_amount = VALUES(limit_amount)`,
      [uid, month, category_id, limit]
    );

    await recomputeBudgetSpent(conn, uid, month, category_id);
    await conn.commit();

    return res.json({ ok: true });
  } catch {
    await conn.rollback();
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.delete("/budgets/:budgetId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const budgetId = Number(req.params.budgetId);
    if (!uid || !budgetId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or budgetId" });
    }

    await pool.query(
      "DELETE FROM budgets WHERE budget_id = ? AND uid = ?",
      [budgetId, uid]
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/goals", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { name, target_amount, current_amount = 0, due_date = null } = req.body || {};
    if (!uid || !name || target_amount == null) {
      return res.status(400).json({ ok: false, message: "Missing uid/email, name or target_amount" });
    }

    const currentTier = await getUserTier(uid);
    if (currentTier === "free") {
      const [[countRow]] = await pool.query(
        "SELECT COUNT(*) AS total FROM goals WHERE uid = ? AND is_completed = 0",
        [uid]
      );
      if (Number(countRow.total || 0) >= 2) {
        return res.status(403).json({
          ok: false,
          code: "PREMIUM_REQUIRED",
          message: "Gói FREE chỉ tối đa 2 mục tiêu",
          required_tier: "basic",
          current_tier: "free"
        });
      }
    }

    const [result] = await pool.query(
      `INSERT INTO goals (uid, name, target_amount, current_amount, due_date)
       VALUES (?, ?, ?, ?, ?)`,
      [uid, name, Number(target_amount) || 0, Number(current_amount) || 0, due_date]
    );

    return res.json({ ok: true, goal_id: result.insertId });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.put("/goals/:goalId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const goalId = Number(req.params.goalId);
    const { name, target_amount, current_amount, due_date } = req.body || {};
    if (!uid || !goalId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or goalId" });
    }

    await pool.query(
      `UPDATE goals
       SET name = COALESCE(?, name),
           target_amount = COALESCE(?, target_amount),
           current_amount = COALESCE(?, current_amount),
           due_date = COALESCE(?, due_date)
       WHERE goal_id = ? AND uid = ?`,
      [name ?? null, target_amount ?? null, current_amount ?? null, due_date ?? null, goalId, uid]
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.delete("/goals/:goalId", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || req.query || {});
    const goalId = Number(req.params.goalId);
    if (!uid || !goalId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or goalId" });
    }

    await pool.query(
      "DELETE FROM goals WHERE goal_id = ? AND uid = ?",
      [goalId, uid]
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/subscriptions/activate", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { tier = "free", months = 1 } = req.body || {};
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid or email" });
    }

    const normalizedTier = ["free", "basic", "pro", "family"].includes(String(tier).toLowerCase())
      ? String(tier).toLowerCase()
      : "free";

    await pool.query(
      `INSERT INTO subscriptions (uid, tier, active, start_at, end_at)
       VALUES (?, ?, 1, NOW(), DATE_ADD(NOW(), INTERVAL ? MONTH))
       ON DUPLICATE KEY UPDATE
         tier = VALUES(tier),
         active = 1,
         start_at = VALUES(start_at),
         end_at = VALUES(end_at)`,
      [uid, normalizedTier, Number(months) || 1]
    );

    return res.json({ ok: true, tier: normalizedTier });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.put("/transactions/:txId", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || req.query || {}, conn);
    const txId = Number(req.params.txId);
    const { tx_type, amount, wallet_id, category_id, note, occurred_at } = req.body || {};
    if (!uid || !txId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or txId" });
    }

    await conn.beginTransaction();
    const [[oldTx]] = await conn.query(
      "SELECT tx_id, tx_type, amount, wallet_id, category_id, note, occurred_at, ym FROM transactions WHERE tx_id = ? AND uid = ? LIMIT 1",
      [txId, uid]
    );
    if (!oldTx) {
      await conn.rollback();
      return res.status(404).json({ ok: false, message: "Transaction not found" });
    }

    // rollback old wallet balance
    const rollbackDelta = oldTx.tx_type === "THU" ? -Number(oldTx.amount) : Number(oldTx.amount);
    if (oldTx.wallet_id) {
      await conn.query(
        "UPDATE wallets SET balance = balance + ? WHERE wallet_id = ? AND uid = ?",
        [rollbackDelta, oldTx.wallet_id, uid]
      );
    }

    const newType = tx_type ? (String(tx_type).toUpperCase() === "THU" ? "THU" : "CHI") : oldTx.tx_type;
    const newAmount = amount != null ? Number(amount) : Number(oldTx.amount);
    const newWalletId = wallet_id != null ? Number(wallet_id) : oldTx.wallet_id;
    const newCategoryId = category_id != null ? Number(category_id) : oldTx.category_id;
    const newNote = note != null ? note : (oldTx.note || "");
    const newOccurredAt = occurred_at ? toDateTime(occurred_at) : toDateTime(oldTx.occurred_at);
    const newYm = monthKey(newOccurredAt);

    await conn.query(
      `UPDATE transactions
       SET tx_type = ?, amount = ?, wallet_id = ?, category_id = ?, note = ?, occurred_at = ?, ym = ?
       WHERE tx_id = ? AND uid = ?`,
      [newType, newAmount, newWalletId, newCategoryId, newNote, newOccurredAt, newYm, txId, uid]
    );

    const applyDelta = newType === "THU" ? newAmount : -newAmount;
    await conn.query(
      "UPDATE wallets SET balance = balance + ? WHERE wallet_id = ? AND uid = ?",
      [applyDelta, newWalletId, uid]
    );

    if (oldTx.category_id) await recomputeBudgetSpent(conn, uid, oldTx.ym, oldTx.category_id);
    if (newType === "CHI" && newCategoryId) await recomputeBudgetSpent(conn, uid, newYm, newCategoryId);
    await recomputeMonthlySummary(conn, uid, oldTx.ym);
    if (newYm !== oldTx.ym) {
      await recomputeMonthlySummary(conn, uid, newYm);
    }

    await conn.commit();
    return res.json({ ok: true });
  } catch {
    await conn.rollback();
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.delete("/transactions/:txId", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || req.query || {}, conn);
    const txId = Number(req.params.txId);
    if (!uid || !txId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or txId" });
    }

    await conn.beginTransaction();
    const [[tx]] = await conn.query(
      "SELECT tx_type, amount, wallet_id, category_id, ym FROM transactions WHERE tx_id = ? AND uid = ? LIMIT 1",
      [txId, uid]
    );
    if (!tx) {
      await conn.rollback();
      return res.status(404).json({ ok: false, message: "Transaction not found" });
    }

    const rollbackDelta = tx.tx_type === "THU" ? -Number(tx.amount) : Number(tx.amount);
    if (tx.wallet_id) {
      await conn.query(
        "UPDATE wallets SET balance = balance + ? WHERE wallet_id = ? AND uid = ?",
        [rollbackDelta, tx.wallet_id, uid]
      );
    }

    await conn.query("DELETE FROM transactions WHERE tx_id = ? AND uid = ?", [txId, uid]);
    if (tx.category_id) await recomputeBudgetSpent(conn, uid, tx.ym, tx.category_id);
    await recomputeMonthlySummary(conn, uid, tx.ym);
    await conn.commit();

    return res.json({ ok: true });
  } catch {
    await conn.rollback();
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.post("/premium/exports", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { format = "pdf", from_ym, to_ym } = req.body || {};
    if (!uid || !from_ym || !to_ym) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or period" });
    }

    await ensurePlan(uid, "basic");

    await pool.query(
      `INSERT INTO exports (uid, format, from_ym, to_ym, file_url, status)
       VALUES (?, ?, ?, ?, ?, 'success')`,
      [uid, format, from_ym, to_ym, `https://demo.local/export-${Date.now()}.${format}`]
    );
    return res.json({ ok: true });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/premium/backups", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "basic");

    await pool.query(
      "INSERT INTO backups (uid, file_url, size_bytes) VALUES (?, ?, ?)",
      [uid, `https://demo.local/backup-${Date.now()}.zip`, 1024 * 1024]
    );
    return res.json({ ok: true });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/premium/smart-rules", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "pro");

    const [rows] = await pool.query(
      `SELECT rule_id, name, keyword, match_type, apply_category_id, min_amount, max_amount, enabled
       FROM smart_rules
       WHERE uid = ?
       ORDER BY rule_id DESC`,
      [uid]
    );
    return res.json({ ok: true, rules: rows });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/premium/smart-rules", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { name, keyword, apply_category_id, match_type = "contains", min_amount = null, max_amount = null } = req.body || {};
    if (!uid || !name || !keyword || !apply_category_id) {
      return res.status(400).json({ ok: false, message: "Missing required fields" });
    }

    await ensurePlan(uid, "pro");

    const [result] = await pool.query(
      `INSERT INTO smart_rules (uid, name, keyword, match_type, apply_category_id, min_amount, max_amount, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [uid, name, keyword, match_type, apply_category_id, min_amount, max_amount]
    );
    return res.json({ ok: true, rule_id: result.insertId });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/premium/forecast", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    const ym = toYm(req.query?.ym);
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "pro");

    const [rows] = await pool.query(
      "SELECT total_expense FROM monthly_summaries WHERE uid = ? AND ym = ? LIMIT 1",
      [uid, ym]
    );
    const baseExpense = rows.length ? Number(rows[0].total_expense) : 0;
    const predicted = Math.round(baseExpense * 1.05);

    await pool.query(
      `INSERT INTO forecasts (uid, ym, predicted_expense, payload_text)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE predicted_expense = VALUES(predicted_expense), payload_text = VALUES(payload_text), generated_at = CURRENT_TIMESTAMP`,
      [uid, ym, predicted, JSON.stringify({ baseExpense, growth: "5%" })]
    );

    return res.json({ ok: true, ym, predicted_expense: predicted });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/premium/bank-sms/import", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "pro");

    await pool.query(
      `INSERT INTO bank_sms_imports (uid, provider, status, imported_count, payload_text)
       VALUES (?, 'sms_demo', 'success', 3, ?)`,
      [uid, JSON.stringify([{ merchant: "Grab", amount: 60000 }, { merchant: "Circle K", amount: 45000 }])]
    );
    return res.json({ ok: true, imported_count: 3 });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/premium/shared-wallets", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || {}, conn);
    const { name = "Ví gia đình", icon = "👨‍👩‍👧‍👦", color = "#3B82F6" } = req.body || {};
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "family", conn);

    await conn.beginTransaction();
    const [result] = await conn.query(
      `INSERT INTO shared_wallets (name, icon, color, created_by) VALUES (?, ?, ?, ?)`,
      [name, icon, color, uid]
    );
    const sharedWalletId = result.insertId;
    await conn.query(
      `INSERT INTO shared_wallet_members (shared_wallet_id, uid, role) VALUES (?, ?, 'owner')`,
      [sharedWalletId, uid]
    );
    await conn.commit();
    return res.json({ ok: true, shared_wallet_id: sharedWalletId });
  } catch (err) {
    await conn.rollback();
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.get("/premium/shared-wallets", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await ensurePlan(uid, "family");

    const [rows] = await pool.query(
      `SELECT sw.shared_wallet_id, sw.name, sw.icon, sw.color, sw.created_at
       FROM shared_wallets sw
       JOIN shared_wallet_members m ON m.shared_wallet_id = sw.shared_wallet_id
       WHERE m.uid = ?
       ORDER BY sw.shared_wallet_id DESC`,
      [uid]
    );
    return res.json({ ok: true, wallets: rows });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/premium/shared-wallets/:sharedWalletId", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    const sharedWalletId = Number(req.params.sharedWalletId);
    if (!uid || !sharedWalletId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or sharedWalletId" });
    }

    await ensurePlan(uid, "family");

    const [walletRows] = await pool.query(
      `SELECT sw.shared_wallet_id, sw.name, sw.icon, sw.color
       FROM shared_wallets sw
       JOIN shared_wallet_members m ON m.shared_wallet_id = sw.shared_wallet_id
       WHERE sw.shared_wallet_id = ? AND m.uid = ?
       LIMIT 1`,
      [sharedWalletId, uid]
    );
    if (!walletRows.length) {
      return res.status(404).json({ ok: false, message: "Shared wallet not found" });
    }

    const [txRows] = await pool.query(
      `SELECT sw_tx_id, sw_tx_type, amount, category_name, note, created_by, occurred_at
       FROM shared_wallet_transactions
       WHERE shared_wallet_id = ?
       ORDER BY occurred_at DESC
       LIMIT 30`,
      [sharedWalletId]
    );

    const [memberRows] = await pool.query(
      `SELECT uid, role, joined_at
       FROM shared_wallet_members
       WHERE shared_wallet_id = ?
       ORDER BY role DESC, joined_at ASC`,
      [sharedWalletId]
    );

    return res.json({ ok: true, wallet: walletRows[0], members: memberRows, transactions: txRows });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/premium/split-bills", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || {}, conn);
    const { shared_wallet_id, title, total_amount, split_type = "equal", items = [] } = req.body || {};
    if (!uid || !shared_wallet_id || !title || !total_amount) {
      return res.status(400).json({ ok: false, message: "Missing required fields" });
    }

    await ensurePlan(uid, "family", conn);

    await conn.beginTransaction();
    const [result] = await conn.query(
      `INSERT INTO split_bills (shared_wallet_id, title, total_amount, split_type, status, created_by)
       VALUES (?, ?, ?, ?, 'open', ?)`,
      [shared_wallet_id, title, total_amount, split_type, uid]
    );
    const splitBillId = result.insertId;
    for (const item of items) {
      await conn.query(
        `INSERT INTO split_bill_items (split_bill_id, uid, amount, percent) VALUES (?, ?, ?, ?)`,
        [splitBillId, item.uid, item.amount || 0, item.percent || null]
      );
    }
    await conn.commit();
    return res.json({ ok: true, split_bill_id: splitBillId });
  } catch (err) {
    await conn.rollback();
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.get("/premium/split-bills", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    const sharedWalletId = Number(req.query?.shared_wallet_id);
    if (!uid || !sharedWalletId) {
      return res.status(400).json({ ok: false, message: "Missing uid/email or shared_wallet_id" });
    }

    await ensurePlan(uid, "family");

    const [rows] = await pool.query(
      `SELECT split_bill_id, title, total_amount, split_type, status, created_at
       FROM split_bills
       WHERE shared_wallet_id = ?
       ORDER BY split_bill_id DESC`,
      [sharedWalletId]
    );
    return res.json({ ok: true, bills: rows });
  } catch (err) {
    if (err?.code === "PREMIUM_REQUIRED") return premiumError(res, err);
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/notifications", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    const [rows] = await pool.query(
      `SELECT noti_id, title, body, noti_type, deep_link, is_read, created_at
       FROM notifications
       WHERE uid = ?
       ORDER BY created_at DESC
       LIMIT 50`,
      [uid]
    );

    return res.json({ ok: true, notifications: rows });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/notifications/read-all", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await pool.query("UPDATE notifications SET is_read = 1 WHERE uid = ? AND is_read = 0", [uid]);
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/reminders", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    const [rows] = await pool.query(
      `SELECT reminder_id, rem_type, title, time_hhmm, rrule, enabled
       FROM reminders
       WHERE uid = ?
       ORDER BY reminder_id DESC`,
      [uid]
    );
    return res.json({ ok: true, reminders: rows });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/reminders/upsert", async (req, res) => {
  try {
    const uid = await resolveUid(req.body || {});
    const { reminder_id, rem_type = "daily_log", title = "Nhắc ghi chi tiêu", time_hhmm = "20:00", rrule = null, enabled = 1 } = req.body || {};
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    if (reminder_id) {
      await pool.query(
        `UPDATE reminders
         SET rem_type = ?, title = ?, time_hhmm = ?, rrule = ?, enabled = ?
         WHERE reminder_id = ? AND uid = ?`,
        [rem_type, title, time_hhmm, rrule, enabled ? 1 : 0, reminder_id, uid]
      );
      return res.json({ ok: true, reminder_id });
    }

    const [result] = await pool.query(
      `INSERT INTO reminders (uid, rem_type, title, time_hhmm, rrule, enabled)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uid, rem_type, title, time_hhmm, rrule, enabled ? 1 : 0]
    );
    return res.json({ ok: true, reminder_id: result.insertId });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/settings", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    const [[userRow]] = await pool.query(
      "SELECT privacy_mode, locale, timezone FROM users WHERE uid = ? LIMIT 1",
      [uid]
    );
    const [[settingRow]] = await pool.query(
      "SELECT pin_enabled, biometric_enabled, notification_enabled, theme FROM user_settings WHERE uid = ? LIMIT 1",
      [uid]
    );

    return res.json({
      ok: true,
      settings: {
        privacy_mode: Number(userRow?.privacy_mode || 0),
        locale: userRow?.locale || "vi-VN",
        timezone: userRow?.timezone || "Asia/Bangkok",
        pin_enabled: Number(settingRow?.pin_enabled || 0),
        biometric_enabled: Number(settingRow?.biometric_enabled || 0),
        notification_enabled: Number(settingRow?.notification_enabled ?? 1),
        theme: settingRow?.theme || "light"
      }
    });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.post("/settings/upsert", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const uid = await resolveUid(req.body || {}, conn);
    const {
      privacy_mode = 0,
      locale = "vi-VN",
      timezone = "Asia/Bangkok",
      pin_enabled = 0,
      biometric_enabled = 0,
      notification_enabled = 1,
      theme = "light"
    } = req.body || {};
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }

    await conn.beginTransaction();
    await conn.query(
      `UPDATE users
       SET privacy_mode = ?, locale = ?, timezone = ?
       WHERE uid = ?`,
      [privacy_mode ? 1 : 0, locale, timezone, uid]
    );
    await conn.query(
      `INSERT INTO user_settings (uid, pin_enabled, biometric_enabled, notification_enabled, theme)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         pin_enabled = VALUES(pin_enabled),
         biometric_enabled = VALUES(biometric_enabled),
         notification_enabled = VALUES(notification_enabled),
         theme = VALUES(theme)`,
      [uid, pin_enabled ? 1 : 0, biometric_enabled ? 1 : 0, notification_enabled ? 1 : 0, theme]
    );
    await conn.commit();
    return res.json({ ok: true });
  } catch {
    await conn.rollback();
    return res.status(500).json({ ok: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

router.get("/reports/summary", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }
    const ym = toYm(req.query?.ym);
    const [[row]] = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN tx_type = 'THU' THEN amount ELSE 0 END), 0) AS total_income,
         COALESCE(SUM(CASE WHEN tx_type = 'CHI' THEN amount ELSE 0 END), 0) AS total_expense
       FROM transactions
       WHERE uid = ? AND ym = ?`,
      [uid, ym]
    );
    const income = Number(row?.total_income || 0);
    const expense = Number(row?.total_expense || 0);
    return res.json({
      ok: true,
      ym,
      total_income: income,
      total_expense: expense,
      net: income - expense
    });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/reports/by-category", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }
    const ym = toYm(req.query?.ym);
    const [rows] = await pool.query(
      `SELECT
         COALESCE(category_id, 0) AS category_id,
         COALESCE(category_name, 'Khác') AS category_name,
         COALESCE(SUM(amount), 0) AS total
       FROM transactions
       WHERE uid = ? AND ym = ? AND tx_type = 'CHI'
       GROUP BY COALESCE(category_id, 0), COALESCE(category_name, 'Khác')
       ORDER BY total DESC`,
      [uid, ym]
    );
    return res.json({ ok: true, ym, items: rows });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/reports/trend", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }
    const months = Math.max(1, Math.min(24, Number(req.query?.months) || 6));
    const [rows] = await pool.query(
      `SELECT
         ym,
         COALESCE(SUM(CASE WHEN tx_type = 'THU' THEN amount ELSE 0 END), 0) AS total_income,
         COALESCE(SUM(CASE WHEN tx_type = 'CHI' THEN amount ELSE 0 END), 0) AS total_expense
       FROM transactions
       WHERE uid = ?
       GROUP BY ym
       ORDER BY ym DESC
       LIMIT ?`,
      [uid, months]
    );
    return res.json({ ok: true, items: rows.reverse() });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

router.get("/reports/top-expenses", async (req, res) => {
  try {
    const uid = await resolveUid(req.query || {});
    if (!uid) {
      return res.status(400).json({ ok: false, message: "Missing uid/email" });
    }
    const ym = toYm(req.query?.ym);
    const [rows] = await pool.query(
      `SELECT tx_id, note, amount, category_name, occurred_at
       FROM transactions
       WHERE uid = ? AND ym = ? AND tx_type = 'CHI'
       ORDER BY amount DESC, occurred_at DESC
       LIMIT 5`,
      [uid, ym]
    );
    return res.json({ ok: true, ym, items: rows });
  } catch {
    return res.status(500).json({ ok: false, message: "Server error" });
  }
});

export default router;
