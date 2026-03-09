import express from "express";
import cors from "cors";
import pkg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const { Pool } = pkg;
const app = express();

const PORT = Number(process.env.PORT || 3001);
const JWT_SECRET = process.env.JWT_SECRET || "booking-dev-secret";
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "12h";

const pool = new Pool({
  host: process.env.DB_HOST || "db",
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "postgres",
  database: process.env.DB_NAME || "academy_booking",
  port: Number(process.env.DB_PORT || 5432),
});

app.use(cors());
app.use(express.json());

function createToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      role: user.role,
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function authRequired(req, res, next) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing authentication token" });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = {
      id: Number(payload.sub),
      username: payload.username,
      role: payload.role,
    };
    next();
  } catch (error) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    next();
  };
}

function toInt(value, fallback = 0) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'coach', 'student')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS class_sessions (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      class_date DATE NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME NOT NULL,
      capacity INTEGER NOT NULL CHECK (capacity > 0),
      location TEXT NOT NULL,
      coach_id INTEGER REFERENCES users(id),
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      class_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('booked', 'waitlisted', 'cancelled', 'attended', 'no_show')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (class_id, student_id)
    );
  `);

  await pool.query(
    "CREATE INDEX IF NOT EXISTS idx_bookings_class_status ON bookings(class_id, status);"
  );
  await pool.query(
    "CREATE INDEX IF NOT EXISTS idx_classes_date ON class_sessions(class_date);"
  );

  const adminUsername = process.env.SEED_ADMIN_USER || "admin";
  const adminPassword = process.env.SEED_ADMIN_PASS || "admin123";

  const existingAdmin = await pool.query(
    "SELECT id FROM users WHERE username = $1",
    [adminUsername]
  );

  if (existingAdmin.rowCount === 0) {
    const hash = await bcrypt.hash(adminPassword, 10);
    await pool.query(
      "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin')",
      [adminUsername, hash]
    );
    console.log(`Seeded admin user: ${adminUsername}`);
  }
}

async function getClassWithCounts(userId = null, dateFilter = null) {
  const params = [];
  let where = "";

  if (dateFilter) {
    params.push(dateFilter);
    where = "WHERE c.class_date = $1";
  }

  const rows = await pool.query(
    `
    SELECT
      c.id,
      c.title,
      c.description,
      c.class_date,
      c.start_time,
      c.end_time,
      c.capacity,
      c.location,
      c.coach_id,
      u.username AS coach_username,
      COUNT(*) FILTER (WHERE b.status IN ('booked', 'attended'))::int AS booked_count,
      COUNT(*) FILTER (WHERE b.status = 'waitlisted')::int AS waitlist_count
    FROM class_sessions c
    LEFT JOIN users u ON u.id = c.coach_id
    LEFT JOIN bookings b ON b.class_id = c.id
    ${where}
    GROUP BY c.id, u.username
    ORDER BY c.class_date ASC, c.start_time ASC
    `,
    params
  );

  let userBookingMap = new Map();
  if (userId) {
    const bookingRows = await pool.query(
      "SELECT class_id, status FROM bookings WHERE student_id = $1",
      [userId]
    );
    userBookingMap = new Map(
      bookingRows.rows.map((row) => [Number(row.class_id), row.status])
    );
  }

  return rows.rows.map((row) => ({
    ...row,
    booked_count: toInt(row.booked_count),
    waitlist_count: toInt(row.waitlist_count),
    available_spots: Math.max(0, toInt(row.capacity) - toInt(row.booked_count)),
    user_booking_status: userBookingMap.get(Number(row.id)) || null,
  }));
}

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

app.post("/auth/register", async (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  if (password.length < 6) {
    return res.status(400).json({ error: "Password must be at least 6 characters" });
  }

  try {
    const exists = await pool.query("SELECT id FROM users WHERE username = $1", [username]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ error: "Username already exists" });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, 'student')
       RETURNING id, username, role`,
      [username, hash]
    );

    const user = result.rows[0];
    const token = createToken(user);
    res.status(201).json({ token, user });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to register" });
  }
});

app.post("/auth/login", async (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  try {
    const result = await pool.query(
      "SELECT id, username, role, password_hash FROM users WHERE username = $1",
      [username]
    );

    if (result.rowCount === 0) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const token = createToken(user);
    res.json({ token, user: { id: user.id, username: user.username, role: user.role } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to login" });
  }
});

app.get("/auth/me", authRequired, (req, res) => {
  res.json({ user: req.user });
});

app.get("/users", authRequired, allowRoles("admin"), async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, username, role, created_at FROM users ORDER BY created_at ASC"
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

app.post("/users", authRequired, allowRoles("admin"), async (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const role = String(req.body?.role || "student").trim().toLowerCase();

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  if (!["admin", "coach", "student"].includes(role)) {
    return res.status(400).json({ error: "Invalid role" });
  }

  try {
    const exists = await pool.query("SELECT id FROM users WHERE username = $1", [username]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ error: "Username already exists" });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id, username, role",
      [username, hash, role]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to create user" });
  }
});

app.get("/classes", authRequired, async (req, res) => {
  try {
    const list = await getClassWithCounts(req.user.id, req.query.date || null);
    res.json(list);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch classes" });
  }
});

app.post("/classes", authRequired, allowRoles("admin", "coach"), async (req, res) => {
  const {
    title,
    description = "",
    class_date,
    start_time,
    end_time,
    capacity,
    location,
    coach_id = null,
  } = req.body || {};

  if (!title || !class_date || !start_time || !end_time || !capacity || !location) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  try {
    let coachIdToUse = coach_id;

    if (req.user.role === "coach") {
      coachIdToUse = req.user.id;
    }

    const result = await pool.query(
      `INSERT INTO class_sessions
      (title, description, class_date, start_time, end_time, capacity, location, coach_id, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *`,
      [
        title,
        description,
        class_date,
        start_time,
        end_time,
        toInt(capacity),
        location,
        coachIdToUse,
        req.user.id,
      ]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to create class" });
  }
});

app.patch("/classes/:id", authRequired, allowRoles("admin", "coach"), async (req, res) => {
  const classId = toInt(req.params.id);
  const fields = [];
  const values = [];
  let idx = 1;

  const allowed = [
    "title",
    "description",
    "class_date",
    "start_time",
    "end_time",
    "capacity",
    "location",
    "coach_id",
  ];

  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      fields.push(`${key} = $${idx}`);
      values.push(key === "capacity" ? toInt(req.body[key]) : req.body[key]);
      idx += 1;
    }
  }

  if (fields.length === 0) {
    return res.status(400).json({ error: "No fields to update" });
  }

  values.push(classId);

  try {
    const existing = await pool.query("SELECT * FROM class_sessions WHERE id = $1", [classId]);
    if (existing.rowCount === 0) {
      return res.status(404).json({ error: "Class not found" });
    }

    if (req.user.role === "coach" && Number(existing.rows[0].coach_id) !== req.user.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const result = await pool.query(
      `UPDATE class_sessions
       SET ${fields.join(", ")}, updated_at = NOW()
       WHERE id = $${idx}
       RETURNING *`,
      values
    );

    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to update class" });
  }
});

app.delete("/classes/:id", authRequired, allowRoles("admin"), async (req, res) => {
  const classId = toInt(req.params.id);

  try {
    const result = await pool.query("DELETE FROM class_sessions WHERE id = $1", [classId]);
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Class not found" });
    }
    res.json({ message: "Class deleted" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to delete class" });
  }
});

app.post("/classes/:id/book", authRequired, async (req, res) => {
  const classId = toInt(req.params.id);
  const studentId = req.user.id;

  if (req.user.role === "coach") {
    return res.status(403).json({ error: "Coaches cannot book classes" });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const classRow = await client.query(
      "SELECT id, capacity FROM class_sessions WHERE id = $1 FOR UPDATE",
      [classId]
    );

    if (classRow.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Class not found" });
    }

    const existing = await client.query(
      "SELECT id, status FROM bookings WHERE class_id = $1 AND student_id = $2",
      [classId, studentId]
    );

    if (existing.rowCount > 0 && ["booked", "waitlisted", "attended"].includes(existing.rows[0].status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Already booked or waitlisted" });
    }

    const bookedCount = await client.query(
      "SELECT COUNT(*)::int AS count FROM bookings WHERE class_id = $1 AND status IN ('booked', 'attended')",
      [classId]
    );

    const capacity = toInt(classRow.rows[0].capacity);
    const currentBooked = toInt(bookedCount.rows[0].count);
    const bookingStatus = currentBooked < capacity ? "booked" : "waitlisted";

    if (existing.rowCount > 0) {
      await client.query(
        "UPDATE bookings SET status = $1, updated_at = NOW() WHERE class_id = $2 AND student_id = $3",
        [bookingStatus, classId, studentId]
      );
    } else {
      await client.query(
        "INSERT INTO bookings (class_id, student_id, status) VALUES ($1, $2, $3)",
        [classId, studentId, bookingStatus]
      );
    }

    await client.query("COMMIT");

    res.status(201).json({
      message: bookingStatus === "booked" ? "Booking confirmed" : "Added to waitlist",
      status: bookingStatus,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "Failed to create booking" });
  } finally {
    client.release();
  }
});

app.delete("/classes/:id/book", authRequired, async (req, res) => {
  const classId = toInt(req.params.id);
  const studentId = req.user.id;

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const booking = await client.query(
      "SELECT id, status FROM bookings WHERE class_id = $1 AND student_id = $2 FOR UPDATE",
      [classId, studentId]
    );

    if (booking.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Booking not found" });
    }

    const previousStatus = booking.rows[0].status;

    await client.query(
      "UPDATE bookings SET status = 'cancelled', updated_at = NOW() WHERE class_id = $1 AND student_id = $2",
      [classId, studentId]
    );

    if (previousStatus === "booked" || previousStatus === "attended") {
      const nextWaitlisted = await client.query(
        `SELECT id, student_id
         FROM bookings
         WHERE class_id = $1 AND status = 'waitlisted'
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE`,
        [classId]
      );

      if (nextWaitlisted.rowCount > 0) {
        await client.query(
          "UPDATE bookings SET status = 'booked', updated_at = NOW() WHERE id = $1",
          [nextWaitlisted.rows[0].id]
        );
      }
    }

    await client.query("COMMIT");
    res.json({ message: "Booking cancelled" });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "Failed to cancel booking" });
  } finally {
    client.release();
  }
});

app.get("/classes/:id/bookings", authRequired, allowRoles("admin", "coach"), async (req, res) => {
  const classId = toInt(req.params.id);

  try {
    if (req.user.role === "coach") {
      const ownClass = await pool.query(
        "SELECT id FROM class_sessions WHERE id = $1 AND coach_id = $2",
        [classId, req.user.id]
      );
      if (ownClass.rowCount === 0) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    const result = await pool.query(
      `SELECT b.id, b.student_id, u.username, b.status, b.created_at
       FROM bookings b
       JOIN users u ON u.id = b.student_id
       WHERE b.class_id = $1
       ORDER BY b.created_at ASC`,
      [classId]
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch class bookings" });
  }
});

app.patch("/classes/:id/attendance", authRequired, allowRoles("admin", "coach"), async (req, res) => {
  const classId = toInt(req.params.id);
  const studentId = toInt(req.body?.student_id);
  const status = String(req.body?.status || "");

  if (!["attended", "no_show", "booked"].includes(status)) {
    return res.status(400).json({ error: "Invalid attendance status" });
  }

  try {
    if (req.user.role === "coach") {
      const ownClass = await pool.query(
        "SELECT id FROM class_sessions WHERE id = $1 AND coach_id = $2",
        [classId, req.user.id]
      );
      if (ownClass.rowCount === 0) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    const result = await pool.query(
      `UPDATE bookings
       SET status = $1, updated_at = NOW()
       WHERE class_id = $2 AND student_id = $3 AND status IN ('booked', 'attended', 'no_show')
       RETURNING *`,
      [status, classId, studentId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Active booking not found" });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to update attendance" });
  }
});

app.get("/my-bookings", authRequired, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         b.id,
         b.status,
         b.created_at,
         c.id AS class_id,
         c.title,
         c.class_date,
         c.start_time,
         c.end_time,
         c.location
       FROM bookings b
       JOIN class_sessions c ON c.id = b.class_id
       WHERE b.student_id = $1
       ORDER BY c.class_date ASC, c.start_time ASC`,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch my bookings" });
  }
});

app.get("/dashboard/summary", authRequired, allowRoles("admin", "coach"), async (req, res) => {
  const from = String(req.query.from || "").trim();
  const to = String(req.query.to || "").trim();

  const hasRange = from && to;
  const whereRange = hasRange ? "WHERE c.class_date BETWEEN $1 AND $2" : "";
  const params = hasRange ? [from, to] : [];

  try {
    const totals = await pool.query(
      `SELECT
         COUNT(DISTINCT c.id)::int AS total_classes,
         COUNT(b.id) FILTER (WHERE b.status IN ('booked', 'attended'))::int AS active_bookings,
         COUNT(b.id) FILTER (WHERE b.status = 'waitlisted')::int AS waitlisted,
         COUNT(b.id) FILTER (WHERE b.status = 'attended')::int AS attended,
         COUNT(b.id) FILTER (WHERE b.status = 'no_show')::int AS no_show,
         COALESCE(ROUND(
           (COUNT(b.id) FILTER (WHERE b.status IN ('booked', 'attended'))::numeric /
           NULLIF(SUM(c.capacity), 0)) * 100, 2
         ), 0) AS occupancy_rate
       FROM class_sessions c
       LEFT JOIN bookings b ON b.class_id = c.id
       ${whereRange}`,
      params
    );

    res.json(totals.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch dashboard summary" });
  }
});

async function start() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`Booking API running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to initialize database", error);
    process.exit(1);
  }
}

start();
