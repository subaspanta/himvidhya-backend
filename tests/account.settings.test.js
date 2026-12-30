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

async function registerAgent(email) {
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

const login = (email, password, agent = request(app)) =>
  agent.post("/api/v1/auth/login").send({ email, password });

const changePassword = (agent, currentPassword, newPassword) =>
  agent
    .post("/api/v1/auth/change-password")
    .send({ currentPassword, newPassword });

describe("PATCH /users/me", () => {
  it("requires a session", async () => {
    const res = await request(app)
      .patch("/api/v1/users/me")
      .send({ name: "New Name" });
    expect(res.status).toBe(401);
  });

  it("saves the trimmed name and hides private fields", async () => {
    const agent = await registerAgent("rename@example.com");

    const res = await agent
      .patch("/api/v1/users/me")
      .send({ name: "  New Name  " });

    expect(res.status).toBe(200);
    expect(res.body.data.user.name).toBe("New Name");
    expect(res.body.data.user).not.toHaveProperty("passwordHash");
    expect(res.body.data.user).not.toHaveProperty("refreshToken");
    const me = await agent.get("/api/v1/auth/me");
    expect(me.body.data.name).toBe("New Name");
  });

  it("ignores email, role and other fields", async () => {
    const email = "only-name@example.com";
    const agent = await registerAgent(email);

    const res = await agent.patch("/api/v1/users/me").send({
      name: "Still Student",
      email: "other@example.com",
      role: "teacher",
      isVerified: true,
    });

    expect(res.status).toBe(200);
    const user = await User.findOne({ email });
    expect(user).toMatchObject({
      name: "Still Student",
      role: "student",
      isVerified: false,
    });
  });

  it.each([
    ["missing", undefined],
    ["too short after trimming", "  a  "],
    ["too long", "a".repeat(51)],
  ])("rejects a name that is %s", async (label, name) => {
    const agent = await registerAgent(`bad-${label.replaceAll(" ", "-")}@example.com`);
    const res = await agent.patch("/api/v1/users/me").send({ name });
    expect(res.status).toBe(422);
  });
});

describe("POST /auth/change-password", () => {
  it("requires a session", async () => {
    const res = await changePassword(request(app), OLD_PASSWORD, NEW_PASSWORD);
    expect(res.status).toBe(401);
  });

  // 401 would make the client refresh its session and retry.
  it("answers 400 for a wrong current password and keeps the old one", async () => {
    const email = "wrong-current@example.com";
    const agent = await registerAgent(email);

    const res = await changePassword(agent, "Wr0ngPass!", NEW_PASSWORD);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Current password is incorrect");
    expect((await login(email, OLD_PASSWORD)).status).toBe(200);
  });

  it("rejects a weak new password", async () => {
    const agent = await registerAgent("weak@example.com");
    const res = await changePassword(agent, OLD_PASSWORD, "weak");
    expect(res.status).toBe(422);
  });

  it("replaces the password", async () => {
    const email = "replace@example.com";
    const agent = await registerAgent(email);

    const res = await changePassword(agent, OLD_PASSWORD, NEW_PASSWORD);

    expect(res.status).toBe(200);
    expect((await login(email, OLD_PASSWORD)).status).toBe(401);
    expect((await login(email, NEW_PASSWORD)).status).toBe(200);
  });

  it("cancels a reset code requested earlier", async () => {
    const email = "old-code@example.com";
    const agent = await registerAgent(email);
    const otp = await forgetPasswordService(email);

    await changePassword(agent, OLD_PASSWORD, NEW_PASSWORD);

    const res = await request(app)
      .post("/api/v1/auth/reset-password")
      .send({ email, otp, password: "An0therPass!" });
    expect(res.status).toBe(401);
  });

  it("keeps this session and ends the others", async () => {
    const email = "devices@example.com";
    const thisDevice = await registerAgent(email);
    const otherDevice = request.agent(app);
    expect((await login(email, OLD_PASSWORD, otherDevice)).status).toBe(200);

    // JWT issue times have one-second precision.
    await new Promise((done) => setTimeout(done, 1100));
    expect(
      (await changePassword(thisDevice, OLD_PASSWORD, NEW_PASSWORD)).status,
    ).toBe(200);

    expect((await otherDevice.get("/api/v1/auth/me")).status).toBe(401);
    expect(
      (await otherDevice.post("/api/v1/auth/refresh-token")).status,
    ).toBe(401);
    expect((await thisDevice.get("/api/v1/auth/me")).status).toBe(200);
    expect((await thisDevice.post("/api/v1/auth/refresh-token")).status).toBe(
      200,
    );
  });
});
