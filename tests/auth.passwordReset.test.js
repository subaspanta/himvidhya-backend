import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import app from "../server.js";
import User from "../models/User.model.js";
import { forgetPasswordService } from "../services/auth.service.js";

const OLD_PASSWORD = "Passw0rd!";
const NEW_PASSWORD = "N3wPassw0rd!";

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongod.stop();
});

async function registerAndLogin(email) {
  const agent = request.agent(app);
  const res = await agent.post("/api/v1/auth/register").send({
    name: "Test User",
    email,
    password: OLD_PASSWORD,
    role: "student",
  });
  expect(res.status).toBe(201);
  return agent;
}

const verify = (email, otp) =>
  request(app).post("/api/v1/auth/verify-otp").send({ email, otp });

const reset = (email, otp, password = NEW_PASSWORD, agent = request(app)) =>
  agent.post("/api/v1/auth/reset-password").send({ email, otp, password });

// A different six-digit code that is never equal to the real one.
const wrongCodeFor = (otp) => (otp === "111111" ? "222222" : "111111");

describe("password reset code attempts", () => {
  it("rejects the correct code after five wrong tries", async () => {
    const email = "attempts@example.com";
    await registerAndLogin(email);
    const otp = await forgetPasswordService(email);
    const wrong = wrongCodeFor(otp);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const send = attempt % 2 ? verify : reset;
      expect((await send(email, wrong)).status).toBe(401);
    }

    expect((await verify(email, otp)).status).toBe(401);
    expect((await reset(email, otp)).status).toBe(401);
  });

  it("counts simultaneous wrong tries", async () => {
    const email = "attempts-parallel@example.com";
    await registerAndLogin(email);
    const otp = await forgetPasswordService(email);

    await Promise.all(
      Array.from({ length: 12 }, () => verify(email, wrongCodeFor(otp))),
    );

    const user = await User.findOne({ email });
    expect(user.resetPasswordOTPAttempts).toBe(5);
    expect((await reset(email, otp)).status).toBe(401);
  });

  it("still allows verify then reset when the fifth try is correct", async () => {
    const email = "attempts-last@example.com";
    await registerAndLogin(email);
    const otp = await forgetPasswordService(email);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await verify(email, wrongCodeFor(otp))).status).toBe(401);
    }
    expect((await verify(email, otp)).status).toBe(200);
    expect((await reset(email, otp)).status).toBe(200);
  });

  it("starts a fresh count for a new code", async () => {
    const email = "attempts-new@example.com";
    await registerAndLogin(email);
    const first = await forgetPasswordService(email);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await verify(email, wrongCodeFor(first));
    }

    const second = await forgetPasswordService(email);
    expect((await reset(email, second)).status).toBe(200);
  });

  it("accepts a code only once, even for simultaneous resets", async () => {
    const email = "single-use@example.com";
    await registerAndLogin(email);
    const otp = await forgetPasswordService(email);

    const responses = await Promise.all([
      reset(email, otp, "FirstPassw0rd!"),
      reset(email, otp, "SecondPassw0rd!"),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 401]);
    expect((await reset(email, otp)).status).toBe(401);
  });
});

describe("sessions after a password change", () => {
  it("ends every older session and keeps the one that reset the password", async () => {
    const email = "sessions@example.com";
    const oldDevice = await registerAndLogin(email);
    expect((await oldDevice.get("/api/v1/auth/me")).status).toBe(200);

    // JWT issue times have one-second precision.
    await new Promise((done) => setTimeout(done, 1100));

    const newDevice = request.agent(app);
    const otp = await forgetPasswordService(email);
    expect((await reset(email, otp, NEW_PASSWORD, newDevice)).status).toBe(200);

    expect((await oldDevice.get("/api/v1/auth/me")).status).toBe(401);
    const refreshed = await oldDevice.post("/api/v1/auth/refresh-token");
    expect(refreshed.status).toBe(401);

    expect((await newDevice.get("/api/v1/auth/me")).status).toBe(200);
    expect((await newDevice.post("/api/v1/auth/refresh-token")).status).toBe(
      200,
    );

    const login = (password) =>
      request(app).post("/api/v1/auth/login").send({ email, password });
    expect((await login(OLD_PASSWORD)).status).toBe(401);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
  });
});
