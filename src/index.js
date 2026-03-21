import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import authRoutes from "./routes/auth.js";
import dashboardRoutes from "./routes/dashboard.js";
import { testDatabaseConnection } from "./db.js";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({ ok: true, name: "qlychitieu-api" });
});

app.use("/auth", authRoutes);
app.use("/dashboard", dashboardRoutes);

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";

process.on("unhandledRejection", (error) => {
  console.error("[BOOT] Unhandled rejection detected.");
  console.error(error);
});

process.on("uncaughtException", (error) => {
  console.error("[BOOT] Uncaught exception detected.");
  console.error(error);
});

async function bootstrap() {
  await testDatabaseConnection();

  app.listen(port, host, () => {
    console.log(`[API] Listening on http://${host}:${port}`);
    console.log(`[API] Local test URL: http://127.0.0.1:${port}`);
  });
}

bootstrap();
