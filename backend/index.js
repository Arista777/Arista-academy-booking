import express from "express";
import cors from "cors";
import pkg from "pg";

const { Pool } = pkg;
const app = express();

const PORT = Number(process.env.PORT || 3001);
const pool = new Pool({
  host: process.env.DB_HOST || "db",
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "postgres",
  database: process.env.DB_NAME || "academy_booking",
  port: Number(process.env.DB_PORT || 5432),
});

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({ status: "Booking API online" });
});

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", db: "connected" });
  } catch (error) {
    res.status(500).json({ status: "error", db: "disconnected" });
  }
});

app.listen(PORT, () => {
  console.log(`Booking API running on port ${PORT}`);
});
