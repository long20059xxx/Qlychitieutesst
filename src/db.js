import mysql from "mysql2/promise";
import dotenv from "dotenv";

dotenv.config();

const dbConfig = {
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || process.env.DB_PASS || "",
  database: process.env.DB_NAME || "qly_chi_tieu",
  connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT || 10000),
  waitForConnections: true,
  connectionLimit: 10
};

const pool = mysql.createPool(dbConfig);

function describeConnectionError(error) {
  switch (error?.code) {
    case "ER_ACCESS_DENIED_ERROR":
      return "Sai DB_USER hoặc DB_PASSWORD / DB_PASS.";
    case "ER_BAD_DB_ERROR":
      return "Tên database không tồn tại trên MySQL server.";
    case "ETIMEDOUT":
      return "Kết nối bị timeout. Có thể host/port chưa mở hoặc Remote MySQL chưa thông.";
    case "ECONNREFUSED":
      return "MySQL từ chối kết nối. Kiểm tra host, port hoặc firewall.";
    case "ENOTFOUND":
      return "Không phân giải được DB_HOST.";
    case "EHOSTUNREACH":
    case "EACCES":
      return "Không chạm được MySQL host từ máy hiện tại.";
    default:
      return "Không xác định được nguyên nhân từ mã lỗi.";
  }
}

export async function testDatabaseConnection() {
  let connection;
  try {
    console.log("[DB] Testing MySQL connection...", {
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.user,
      database: dbConfig.database
    });

    connection = await pool.getConnection();
    const [rows] = await connection.query(
      "SELECT DATABASE() AS database_name, USER() AS db_user, NOW() AS server_time"
    );

    console.log("[DB] Connected to MySQL successfully.", rows[0]);
    return true;
  } catch (error) {
    console.error("[DB] MySQL connection failed.");
    console.error("[DB] Reason:", describeConnectionError(error));
    console.error("[DB] Error details:", {
      code: error?.code,
      errno: error?.errno,
      syscall: error?.syscall,
      address: error?.address,
      port: error?.port,
      message: error?.message
    });
    console.error(error);
    return false;
  } finally {
    connection?.release();
  }
}

export default pool;
