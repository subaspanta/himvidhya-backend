import request from "supertest";
import mongoose from "mongoose";
import {MongoMemoryServer} from "mongodb-memory-server";
import app from "../server.js";
import ClassMember from "../models/ClassMember.model.js";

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

describe("GET /api/v1/classes", () => {
  it("includes the populated owner on each class card", async () => {
    const agent = request.agent(app);

    const registerRes = await agent.post("/api/v1/auth/register").send({
      name: "Teacher One",
      email: "teacher-owner@example.com",
      password: "Passw0rd!",
      role: "teacher",
    });
    expect(registerRes.status).toBe(201);

    const createRes = await agent
      .post("/api/v1/classes")
      .send({ name: "Algebra I", subject: "Math" });
    expect(createRes.status).toBe(201);

    const listRes = await agent.get("/api/v1/classes");
    expect(listRes.status).toBe(200);

    const [classCard] = listRes.body.data.classes;
    expect(classCard.owner).toMatchObject({
      name: "Teacher One",
      email: "teacher-owner@example.com",
      role: "teacher",
    });
    expect(classCard.owner._id).toBeDefined();
  });

  // The edit form (client Phase 3, item 10) prefills from this list
  // response. Without description/college/semester in the projection, a
  // prefill-then-save round trip would silently wipe those fields on
  // every class whose card the teacher never explicitly re-entered them
  // into.
  it("includes description, college and semester on each class card", async () => {
    const agent = request.agent(app);

    const registerRes = await agent.post("/api/v1/auth/register").send({
      name: "Teacher Two",
      email: "teacher-owner-2@example.com",
      password: "Passw0rd!",
      role: "teacher",
    });
    expect(registerRes.status).toBe(201);

    const createRes = await agent.post("/api/v1/classes").send({
      name: "Calculus II",
      subject: "Math",
    });
    expect(createRes.status).toBe(201);
    const classId = createRes.body.data.class.id;

    await agent.patch(`/api/v1/classes/${classId}`).send({
      description: "Integration and series",
      college: "MIT",
      semester: "Spring 2027",
    });

    const listRes = await agent.get("/api/v1/classes");
    expect(listRes.status).toBe(200);

    const classCard = listRes.body.data.classes.find(
      (c) => c.id === classId,
    );
    expect(classCard.description).toBe("Integration and series");
    expect(classCard.college).toBe("MIT");
    expect(classCard.semester).toBe("Spring 2027");
  });

  // Regression guard for the bug this DTO unification fixes: every
  // class-mutation endpoint used to return the raw Mongoose document
  // (unpopulated owner, no code/studentCount/lastActivity/status), which
  // fails the client's ClassDtoSchema. A mutation response must now carry
  // the exact same card shape as a GET /classes list row.
  it("returns the same card shape from a mutation response as from the list", async () => {
    const agent = request.agent(app);

    const registerRes = await agent.post("/api/v1/auth/register").send({
      name: "Teacher Three",
      email: "teacher-owner-3@example.com",
      password: "Passw0rd!",
      role: "teacher",
    });
    expect(registerRes.status).toBe(201);

    const createRes = await agent
      .post("/api/v1/classes")
      .send({ name: "Geometry", subject: "Math" });
    expect(createRes.status).toBe(201);

    const mutationCard = createRes.body.data.class;

    expect(mutationCard).toMatchObject({
      name: "Geometry",
      subject: "Math",
      studentCount: 0,
      status: "active",
    });
    expect(mutationCard.id).toBeDefined();
    expect(mutationCard.code).toBeDefined();
    expect(mutationCard.createdAt).toBeDefined();
    expect(mutationCard.owner).toMatchObject({
      name: "Teacher Three",
      email: "teacher-owner-3@example.com",
      role: "teacher",
    });
    expect(mutationCard.owner._id).toBeDefined();
    expect(mutationCard._id).toBeUndefined();
    expect(mutationCard.joinCode).toBeUndefined();

    const listRes = await agent.get("/api/v1/classes");
    expect(listRes.status).toBe(200);
    const listCard = listRes.body.data.classes.find(
      (c) => c.id === mutationCard.id,
    );

    expect(Object.keys(listCard).sort()).toEqual(
      Object.keys(mutationCard).sort(),
    );
    expect(listCard).toMatchObject({
      id: mutationCard.id,
      name: mutationCard.name,
      code: mutationCard.code,
      status: mutationCard.status,
    });
  });
});

describe("GET /api/v1/classes?q=", () => {
  let teacher;
  let student;

  const search = async (agent, query) => {
    const res = await agent.get("/api/v1/classes").query(query);
    expect(res.status).toBe(200);
    return res.body.data.classes.map((c) => c.name).sort();
  };

  const register = async (email, role) => {
    const agent = request.agent(app);
    const res = await agent.post("/api/v1/auth/register").send({
      name: "Search User",
      email,
      password: "Passw0rd!",
      role,
    });
    expect(res.status).toBe(201);
    return { agent, id: res.body.data.user._id };
  };

  const createClass = async (agent, name, subject) => {
    const res = await agent.post("/api/v1/classes").send({ name, subject });
    expect(res.status).toBe(201);
    return res.body.data.class.id;
  };

  beforeAll(async () => {
    ({ agent: teacher } = await register("search-t@example.com", "teacher"));
    const algebraId = await createClass(teacher, "Algebra One", "Maths");
    await createClass(teacher, "Cell Biology", "Science");
    await createClass(teacher, "C++ (Intro)", "Computing");

    const other = await register("search-other@example.com", "teacher");
    await createClass(other.agent, "Algebra Private", "Maths");

    const learner = await register("search-s@example.com", "student");
    student = learner.agent;
    await ClassMember.create({
      classId: algebraId,
      userId: learner.id,
      status: "active",
    });
  });

  it("matches part of the name in any letter case", async () => {
    expect(await search(teacher, { q: "  aLGe " })).toEqual(["Algebra One"]);
  });

  it("matches the subject", async () => {
    expect(await search(teacher, { q: "science" })).toEqual(["Cell Biology"]);
  });

  it("treats special characters as plain text", async () => {
    expect(await search(teacher, { q: ".*" })).toEqual([]);
    expect(await search(teacher, { q: "C++ (" })).toEqual(["C++ (Intro)"]);
  });

  it("searches only classes the user belongs to", async () => {
    expect(await search(student, { q: "maths" })).toEqual(["Algebra One"]);
    expect(await search(student, { q: "biology" })).toEqual([]);
  });

  it.each([
    ["missing", {}],
    ["blank", { q: "   " }],
    ["not text", { "q[$ne]": "x" }],
  ])("returns every class when the search is %s", async (_label, query) => {
    expect(await search(teacher, query)).toEqual([
      "Algebra One",
      "C++ (Intro)",
      "Cell Biology",
    ]);
  });

  it("uses only the first 100 characters", async () => {
    const name = "x".repeat(100);
    await createClass(teacher, name, "Long");
    expect(await search(teacher, { q: `${name}yyy` })).toEqual([name]);
  });
});
