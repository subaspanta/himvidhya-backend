import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import { signAccessToken, signRefreshToken } from "../config/jwt.js";
import { createLimiters } from "../middleware/rateLimiter.middleware.js";
import { parseTrustProxy } from "../config/trustProxy.js";

// The app skips its limiters in tests, so these run real ones on a small app.
// Every request comes from one address, like students on a school network.
function buildApp() {
  const limiters = createLimiters();
  const app = express();
  const ok = (_req, res) => res.json({ ok: true });
  const signedInAs = (req, _res, next) => {
    req.auth = { userId: req.get("x-user") };
    next();
  };

  app.use(cookieParser());
  app.use(express.json());
  app.get("/api", limiters.apiLimiter, ok);
  app.post("/login", limiters.authLimiter, limiters.loginLimiter, (req, res) =>
    res.status(req.body.password === "right" ? 200 : 401).json({}),
  );
  app.post("/reset", limiters.authLimiter, limiters.resetLimiter, ok);
  app.post("/refresh", limiters.refreshLimiter, ok);
  app.post("/change", signedInAs, limiters.passwordLimiter, (_req, res) =>
    res.status(400).json({}),
  );
  app.post("/write", signedInAs, limiters.writeLimiter, ok);
  app.post("/upload", signedInAs, limiters.uploadLimiter, ok);
  return app;
}

// Sends `count` requests and returns how many were refused with 429.
async function refused(count, send) {
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if ((await send(i)).status === 429) total += 1;
  }
  return total;
}

const accessCookie = (userId) =>
  `accessToken=${signAccessToken({ userId, role: "student" })}`;

describe("apiLimiter", () => {
  it("gives each signed-in user their own allowance on a shared address", async () => {
    const app = buildApp();
    const get = (cookie) => request(app).get("/api").set("Cookie", cookie);
    const first = accessCookie("user-1");

    expect(await refused(601, () => get(first))).toBe(1);
    expect((await get(accessCookie("user-2"))).status).toBe(200);
  });

  it("counts a forged token against the address, not a user", async () => {
    const app = buildApp();
    const send = (i) =>
      request(app).get("/api").set("Cookie", `accessToken=forged-${i}`);
    expect(await refused(1001, send)).toBe(1);
  });
});

describe("loginLimiter", () => {
  const login = (app, email, password) =>
    request(app).post("/login").send({ email, password });

  it("stops guessing one account without blocking others", async () => {
    const app = buildApp();
    const guess = () => login(app, "a@example.com", "wrong");

    expect(await refused(11, guess)).toBe(1);
    expect((await login(app, " A@Example.com ", "right")).status).toBe(429);
    expect((await login(app, "b@example.com", "right")).status).toBe(200);
  });

  it("does not count successful logins", async () => {
    const app = buildApp();
    expect(
      await refused(20, () => login(app, "a@example.com", "right")),
    ).toBe(0);
  });

  it("lets a whole school sign in from one address", async () => {
    const app = buildApp();
    expect(
      await refused(200, (i) => login(app, `s${i}@example.com`, "right")),
    ).toBe(0);
  });

  it("still caps guesses spread over many accounts", async () => {
    const app = buildApp();
    expect(
      await refused(301, (i) => login(app, `s${i}@example.com`, "wrong")),
    ).toBe(1);
  });

  it.each([[undefined], [["a@example.com"]], [{ $ne: null }]])(
    "accepts an email of %p without failing",
    async (email) => {
      const app = buildApp();
      expect((await login(app, email, "wrong")).status).toBe(401);
    },
  );
});

it("resetLimiter counts every request for one email", async () => {
  const app = buildApp();
  const send = (email) => request(app).post("/reset").send({ email });
  expect(await refused(11, () => send("a@example.com"))).toBe(1);
  expect((await send("b@example.com")).status).toBe(200);
});

it("refreshLimiter counts per user", async () => {
  const app = buildApp();
  const send = (userId) =>
    request(app)
      .post("/refresh")
      .set("Cookie", `refreshToken=${signRefreshToken({ userId })}`);
  expect(await refused(31, () => send("user-1"))).toBe(1);
  expect((await send("user-2")).status).toBe(200);
});

it.each([
  ["passwordLimiter", "/change", 10],
  ["writeLimiter", "/write", 30],
  ["uploadLimiter", "/upload", 20],
])("%s counts per user", async (_name, path, max) => {
  const app = buildApp();
  const send = (user) => request(app).post(path).set("x-user", user);
  expect(await refused(max + 1, () => send("user-1"))).toBe(1);
  expect((await send("user-2")).status).not.toBe(429);
});

describe("parseTrustProxy", () => {
  it.each([
    [undefined, 0],
    ["", 0],
    ["1", 1],
    ["2", 2],
  ])("reads %p as %p proxies", (value, expected) => {
    expect(parseTrustProxy(value)).toBe(expected);
  });

  // `true` would let any client choose its own address.
  it.each(["true", "-1", "1.5", "all"])("refuses %p", (value) => {
    expect(() => parseTrustProxy(value)).toThrow("TRUST_PROXY_HOPS");
  });
});
