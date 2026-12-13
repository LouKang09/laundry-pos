import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { db, atomic, audit, fail } from "./db.js";
import { z, text } from "./validation.js";
import { rateLimit } from "express-rate-limit";
const hash = (v) => crypto.createHash("sha256").update(v).digest("hex");
export const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  active: true,
  createdAt: true,
};
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict",
  path: "/",
  maxAge: 12 * 60 * 60 * 1000,
};
export async function authenticate(req, res, next) {
  const token = req.cookies.session;
  if (!token) return res.status(401).json({ error: "Please sign in" });
  const session = await db.session.findUnique({
    where: { id: hash(token) },
    include: { user: { select: userSelect } },
  });
  if (!session || session.expiresAt < new Date() || !session.user.active)
    return res
      .status(401)
      .json({ error: "Session expired. Please sign in again." });
  req.user = session.user;
  req.session = session;
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.get("x-csrf-token") !== session.csrfToken
  )
    return res
      .status(403)
      .json({ code: "CSRF_MISMATCH", error: "Security token changed. Please retry." });
  next();
}
export function admin(req, res, next) {
  if (req.user.role !== "ADMIN")
    return res.status(403).json({ error: "Admin access required" });
  next();
}
export function authRoutes(app) {
  app.get("/api/auth/setup-status", async (req, res) => {
    const available =
      !!(req.tenant ? req.tenant.setup_hash : process.env.ADMIN_SETUP_KEY) &&
      (await db.user.count({ where: { role: "ADMIN" } })) === 0;
    res.json({ available });
  });
  app.post(
    "/api/auth/setup",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      skip: () => process.env.NODE_ENV === "test",
      standardHeaders: "draft-8",
      legacyHeaders: false,
    }),
    async (req, res) => {
      const input = z
        .object({
          name: text,
          email: z.email().transform((v) => v.toLowerCase()),
          password: z.string().min(12).max(128),
          setupKey: z.string().min(1).max(256),
        })
        .strict()
        .parse(req.body);
      const configured = req.tenant ? req.tenant.setup_hash : process.env.ADMIN_SETUP_KEY;
      if (req.tenant && input.email !== req.tenant.owner_email) fail(403, "Invalid owner email or setup key");
      if (
        !configured ||
        !crypto.timingSafeEqual(
          Buffer.from(req.tenant ? configured : hash(configured), "hex"),
          Buffer.from(hash(input.setupKey), "hex"),
        )
      )
        fail(403, "Invalid setup key");
      const passwordHash = await bcrypt.hash(input.password, 12);
      await atomic(async (tx) => {
        if (await tx.user.count({ where: { role: "ADMIN" } }))
          fail(409, "First-admin setup is already complete");
        const user = await tx.user.create({
          data: {
            name: input.name,
            email: input.email,
            passwordHash,
            role: "ADMIN",
          },
        });
        await audit(tx, user.id, "USER_CREATED", "User", user.id, {
          source: "first-admin-web-setup",
        });
      });
      res.status(201).json({ ok: true });
    },
  );
  app.post(
    "/api/auth/login",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      skip: () => process.env.NODE_ENV === "test",
      standardHeaders: "draft-8",
      legacyHeaders: false,
    }),
    async (req, res) => {
      const { email, password } = z
        .object({
          email: z.email().transform((v) => v.toLowerCase()),
          password: z.string().min(1).max(128),
        })
        .strict()
        .parse(req.body);
      const user = await db.user.findUnique({ where: { email } });
      const valid = await bcrypt.compare(
        password,
        user?.passwordHash ||
          "$2b$12$SKRwHdMWrOkETlHoxsxITewpmqkrAbCIuSRLC/5.rsiC7IKKpGC2K",
      );
      if (!user?.active || !valid) fail(401, "Incorrect email or password");
      const token = crypto.randomBytes(32).toString("hex"),
        csrfToken = crypto.randomBytes(32).toString("hex");
      await atomic(async (tx) => {
        await tx.session.create({
          data: {
            id: hash(token),
            userId: user.id,
            csrfToken,
            expiresAt: new Date(Date.now() + cookieOptions.maxAge),
          },
        });
        await audit(tx, user.id, "LOGIN", "User", user.id);
      });
      res.cookie("session", token, {...cookieOptions,path:req.tenantPath || "/"}).json({
        user: Object.fromEntries(
          Object.keys(userSelect).map((k) => [k, user[k]]),
        ),
        csrfToken,
      });
    },
  );
  app.get("/api/auth/me", authenticate, (req, res) =>
    res.json({ user: req.user, csrfToken: req.session.csrfToken }),
  );
  app.post("/api/auth/logout", authenticate, async (req, res) => {
    await atomic(async (tx) => {
      await tx.session.delete({ where: { id: req.session.id } });
      await audit(tx, req.user.id, "LOGOUT", "User", req.user.id);
    });
    res
      .clearCookie("session", { ...cookieOptions, path:req.tenantPath || "/", maxAge: undefined })
      .json({ ok: true });
  });
}
export const userSchema = z
  .object({
    name: text,
    email: z.email().transform((v) => v.toLowerCase()),
    role: z.enum(["ADMIN", "LAUNDRY_STAFF"]),
    active: z.boolean().default(true),
    password: z.string().min(12).max(128).optional(),
  })
  .strict();
