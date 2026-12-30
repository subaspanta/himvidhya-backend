import request from "supertest";
import mongoose from "mongoose";
import { jest } from "@jest/globals";
import { MongoMemoryServer } from "mongodb-memory-server";
import app from "../server.js";
import ClassMember from "../models/ClassMember.model.js";
import JoinRequest from "../models/JoinRequest.model.js";

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await JoinRequest.init();
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongod.stop();
});

let sequence = 0;

async function registerAndLogin(role) {
  sequence += 1;
  const agent = request.agent(app);
  const res = await agent.post("/api/v1/auth/register").send({
    name: "Test User",
    email: `race-${role}-${sequence}@example.com`,
    password: "Passw0rd!",
    role,
  });
  expect(res.status).toBe(201);
  return agent;
}

async function createClass(teacher) {
  const res = await teacher
    .post("/api/v1/classes")
    .send({ name: "Race Class", subject: "Physics" });
  expect(res.status).toBe(201);
  return res.body.data.class;
}

async function requestToJoin(student, code) {
  const res = await student.post("/api/v1/classes/join").send({ code });
  expect(res.status).toBe(201);
  return res.body.data.joinRequest._id;
}

const resolve = (teacher, requestId, action) =>
  teacher.patch(`/api/v1/classes/requests/${requestId}/${action}`);

describe("join request concurrency", () => {
  it("lets exactly one of a simultaneous approve and reject win", async () => {
    const teacher = await registerAndLogin("teacher");
    const { id: classId, code } = await createClass(teacher);

    for (let round = 0; round < 8; round += 1) {
      const student = await registerAndLogin("student");
      const requestId = await requestToJoin(student, code);

      const [approved, rejected] = await Promise.all([
        resolve(teacher, requestId, "approve"),
        resolve(teacher, requestId, "reject"),
      ]);
      expect([approved.status, rejected.status].sort()).toEqual([200, 409]);

      const saved = await JoinRequest.findById(requestId);
      const membership = await ClassMember.findOne({
        classId,
        userId: saved.user,
      });
      const approveWon = approved.status === 200;
      expect(saved.status).toBe(approveWon ? "approved" : "rejected");
      expect(saved.rejectionCount).toBe(approveWon ? 0 : 1);
      expect(Boolean(membership)).toBe(approveWon);
    }
  });

  it("stores one pending request when a student submits several at once", async () => {
    const teacher = await registerAndLogin("teacher");
    const student = await registerAndLogin("student");
    const { id: classId, code } = await createClass(teacher);

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        student.post("/api/v1/classes/join").send({ code }),
      ),
    );

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    for (const res of responses.filter(({ status }) => status === 409)) {
      expect(res.body.message).toBe(
        "You already have a pending request for this class",
      );
    }
    expect(await JoinRequest.countDocuments({ class: classId })).toBe(1);
  });

  it("allows a new request after an earlier one was rejected", async () => {
    const teacher = await registerAndLogin("teacher");
    const student = await registerAndLogin("student");
    const { id: classId, code } = await createClass(teacher);

    for (let round = 0; round < 2; round += 1) {
      const requestId = await requestToJoin(student, code);
      expect((await resolve(teacher, requestId, "reject")).status).toBe(200);
    }
    await requestToJoin(student, code);

    expect(await JoinRequest.countDocuments({ class: classId })).toBe(3);
  });

  it("returns the request to pending when the membership cannot be saved", async () => {
    const teacher = await registerAndLogin("teacher");
    const student = await registerAndLogin("student");
    const { code } = await createClass(teacher);
    const requestId = await requestToJoin(student, code);

    jest
      .spyOn(ClassMember, "findOneAndUpdate")
      .mockRejectedValueOnce(new Error("write failed"));
    expect((await resolve(teacher, requestId, "approve")).status).toBe(500);

    const reopened = await JoinRequest.findById(requestId);
    expect(reopened.status).toBe("pending");
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.resolvedBy).toBeNull();

    expect((await resolve(teacher, requestId, "approve")).status).toBe(200);
  });
});
