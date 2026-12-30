import "dotenv/config";
import mongoose from "mongoose";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import connectDB from "../config/database.js";
import User from "../models/User.model.js";
import Class from "../models/Class.model.js";
import ClassMember from "../models/ClassMember.model.js";
import JoinRequest from "../models/JoinRequest.model.js";
import Post from "../models/Post.model.js";
import Comment from "../models/Comment.model.js";
import Material from "../models/Material.model.js";

const DEMO_ACCOUNTS = {
  teacher: {
    name: "Dr. Anisha Koirala",
    email: "demo.teacher@himvidhya.app",
    password: "DemoTeacher123!",
    role: "teacher",
  },
  student: {
    name: "Sagar Thapa",
    email: "demo.student@himvidhya.app",
    password: "DemoStudent123!",
    role: "student",
  },
  applicant: {
    name: "Nima Gurung",
    email: "demo.applicant@himvidhya.app",
    password: "DemoApplicant123!",
    role: "student",
  },
};

const ACTIVE_CLASS_NAME = "Data Structures and Algorithms";
const ARCHIVED_CLASS_NAME = "Web Technology Fundamentals";

function dateDaysAgo(days, hour = 10) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, 0, 0, 0);
  return date;
}

function escapePdfText(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

// Build a small, dependency-free one-page PDF so every seeded material has
// real private bytes behind its download action.
function createSimplePdf(title, lines) {
  const textCommands = [
    "BT",
    "/F1 18 Tf",
    "72 748 Td",
    `(${escapePdfText(title)}) Tj`,
    "/F1 11 Tf",
    "0 -34 Td",
    ...lines.flatMap((line, index) => [
      index === 0 ? "" : "0 -22 Td",
      `(${escapePdfText(line)}) Tj`,
    ]),
    "ET",
  ]
    .filter(Boolean)
    .join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(textCommands)} >>\nstream\n${textCommands}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf);
}

function assertSeedEnvironment() {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_DEMO_SEED !== "true"
  ) {
    throw new Error(
      "Demo seeding is disabled in production. Set ALLOW_DEMO_SEED=true for the demo deployment.",
    );
  }

  const requiredStorage = [
    "S3_ENDPOINT",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_BUCKET",
    "S3_REGION",
  ];
  const missing = requiredStorage.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing storage variables: ${missing.join(", ")}`);
  }
}

async function upsertDemoUser(account) {
  let user = await User.findOne({ email: account.email });
  if (!user) user = new User();

  user.name = account.name;
  user.email = account.email;
  user.passwordHash = account.password;
  user.role = account.role;
  user.isActive = true;
  user.isVerified = true;
  user.refreshToken = null;
  user.resetPasswordOTP = undefined;
  user.resetPasswordOTPExpires = undefined;
  await user.save();
  return user;
}

async function upsertDemoClass({ ownerId, name, values }) {
  let classDoc = await Class.findOne({ owner: ownerId, name });
  if (!classDoc) classDoc = new Class({ owner: ownerId, name });

  Object.assign(classDoc, values);
  await classDoc.save();
  return classDoc;
}

function buildStorageClient() {
  return new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    },
  });
}

async function uploadMaterial(storageClient, classId, definition) {
  const body = createSimplePdf(definition.title, definition.lines);
  const storageKey = `classes/${classId}/demo/${definition.fileName}`;

  await storageClient.send(
    new PutObjectCommand({
      Bucket: process.env.S3_BUCKET,
      Key: storageKey,
      Body: body,
      ContentType: "application/pdf",
    }),
  );

  return {
    title: definition.title,
    description: definition.description,
    fileName: definition.fileName,
    mimeType: "application/pdf",
    size: body.length,
    storageKey,
  };
}

async function clearDemoClassContent(classIds) {
  const posts = await Post.find({ classId: { $in: classIds } })
    .select("_id")
    .lean();
  const postIds = posts.map((post) => post._id);

  await Promise.all([
    Comment.deleteMany({ postId: { $in: postIds } }),
    Post.deleteMany({ classId: { $in: classIds } }),
    Material.deleteMany({ classId: { $in: classIds } }),
    ClassMember.deleteMany({ classId: { $in: classIds } }),
    JoinRequest.deleteMany({ class: { $in: classIds } }),
  ]);
}

async function seedDemo() {
  assertSeedEnvironment();
  await connectDB();

  const [teacher, student, applicant] = await Promise.all([
    upsertDemoUser(DEMO_ACCOUNTS.teacher),
    upsertDemoUser(DEMO_ACCOUNTS.student),
    upsertDemoUser(DEMO_ACCOUNTS.applicant),
  ]);

  const activeClass = await upsertDemoClass({
    ownerId: teacher._id,
    name: ACTIVE_CLASS_NAME,
    values: {
      subject: "BSc CSIT - Third Semester",
      description:
        "Core data structures, algorithm analysis, and practical problem solving.",
      college: "HimVidhya College",
      semester: "3",
      joinCode: "DEMO2026",
      status: "active",
    },
  });
  const archivedClass = await upsertDemoClass({
    ownerId: teacher._id,
    name: ARCHIVED_CLASS_NAME,
    values: {
      subject: "BSc CSIT - Second Semester",
      description:
        "An archived class preserving last semester's resources and discussions.",
      college: "HimVidhya College",
      semester: "2",
      joinCode: "ARCH2026",
      status: "archived",
    },
  });

  await clearDemoClassContent([activeClass._id, archivedClass._id]);

  await ClassMember.insertMany([
    {
      classId: activeClass._id,
      userId: student._id,
      status: "active",
      joinedAt: dateDaysAgo(24),
      createdAt: dateDaysAgo(24),
      updatedAt: dateDaysAgo(24),
    },
    {
      classId: archivedClass._id,
      userId: student._id,
      status: "active",
      joinedAt: dateDaysAgo(120),
      createdAt: dateDaysAgo(120),
      updatedAt: dateDaysAgo(18),
    },
  ]);

  await JoinRequest.insertMany([
    {
      class: activeClass._id,
      user: student._id,
      type: "request",
      status: "approved",
      resolvedAt: dateDaysAgo(24, 11),
      resolvedBy: teacher._id,
      createdAt: dateDaysAgo(25),
      updatedAt: dateDaysAgo(24, 11),
    },
    {
      class: activeClass._id,
      user: applicant._id,
      type: "request",
      status: "pending",
      createdAt: dateDaysAgo(1, 15),
      updatedAt: dateDaysAgo(1, 15),
    },
    {
      class: archivedClass._id,
      user: student._id,
      type: "request",
      status: "approved",
      resolvedAt: dateDaysAgo(120, 11),
      resolvedBy: teacher._id,
      createdAt: dateDaysAgo(121),
      updatedAt: dateDaysAgo(120, 11),
    },
  ]);

  const posts = await Post.insertMany([
    {
      title: "Welcome to Data Structures and Algorithms",
      content:
        "Welcome everyone. Use the Stream for announcements and discussion, and Materials for notes you will need throughout the semester.",
      classId: activeClass._id,
      authorId: teacher._id,
      isPinned: true,
      createdAt: dateDaysAgo(23, 9),
      updatedAt: dateDaysAgo(23, 9),
    },
    {
      title: "Week 1 reading: complexity and arrays",
      content:
        "Please review the Week 1 notes before our next class. Focus on Big O notation and the array operation comparison table.",
      classId: activeClass._id,
      authorId: teacher._id,
      attachments: [
        {
          type: "link",
          url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array",
        },
      ],
      createdAt: dateDaysAgo(8, 13),
      updatedAt: dateDaysAgo(8, 13),
    },
    {
      title: "Stack and queue lab reminder",
      content:
        "Bring your completed pseudocode to Thursday's lab. We will implement both structures and compare their use cases.",
      classId: activeClass._id,
      authorId: teacher._id,
      createdAt: dateDaysAgo(4, 16),
      updatedAt: dateDaysAgo(4, 16),
    },
    {
      title: "Mid-semester assessment schedule",
      content:
        "The assessment will be held next Wednesday during the regular class period. Arrays, linked lists, stacks, and queues are included.",
      classId: activeClass._id,
      authorId: teacher._id,
      createdAt: dateDaysAgo(2, 10),
      updatedAt: dateDaysAgo(2, 10),
    },
    {
      title: "Class archived - resources remain available",
      content:
        "This class is now read-only. You can continue to review and download all materials from the semester.",
      classId: archivedClass._id,
      authorId: teacher._id,
      isPinned: true,
      createdAt: dateDaysAgo(18, 12),
      updatedAt: dateDaysAgo(18, 12),
    },
  ]);

  await Comment.insertMany([
    {
      postId: posts[0]._id,
      authorId: student._id,
      content: "Thank you, ma'am. The course outline is clear.",
      createdAt: dateDaysAgo(23, 12),
      updatedAt: dateDaysAgo(23, 12),
    },
    {
      postId: posts[1]._id,
      authorId: student._id,
      content: "Should we also revise amortized analysis for the next class?",
      createdAt: dateDaysAgo(7, 9),
      updatedAt: dateDaysAgo(7, 9),
    },
    {
      postId: posts[1]._id,
      authorId: teacher._id,
      content:
        "Only the basic idea for now. We will cover it properly with dynamic arrays.",
      createdAt: dateDaysAgo(7, 11),
      updatedAt: dateDaysAgo(7, 11),
    },
    {
      postId: posts[2]._id,
      authorId: student._id,
      content: "Can we implement the lab in JavaScript?",
      createdAt: dateDaysAgo(3, 8),
      updatedAt: dateDaysAgo(3, 8),
    },
    {
      postId: posts[2]._id,
      authorId: teacher._id,
      content: "Yes. JavaScript, Java, or C++ are all acceptable for this lab.",
      createdAt: dateDaysAgo(3, 10),
      updatedAt: dateDaysAgo(3, 10),
    },
  ]);

  const materialDefinitions = [
    {
      classId: activeClass._id,
      title: "Course Outline and Assessment Plan",
      description:
        "Weekly topics, learning outcomes, and assessment breakdown for the semester.",
      fileName: "dsa-course-outline.pdf",
      lines: [
        "BSc CSIT - Semester 3",
        "Topics: complexity, arrays, linked lists, stacks, queues, trees, and graphs.",
        "Assessment: labs 20%, mid-semester 30%, final examination 50%.",
      ],
      createdAt: dateDaysAgo(22, 10),
    },
    {
      classId: activeClass._id,
      title: "Week 1: Complexity and Arrays",
      description:
        "Lecture notes covering Big O notation and common array operations.",
      fileName: "week-01-complexity-and-arrays.pdf",
      lines: [
        "Big O describes how resource use grows as the input grows.",
        "Array access is O(1); searching an unsorted array is O(n).",
        "Insertion may require shifting elements or resizing the backing storage.",
      ],
      createdAt: dateDaysAgo(8, 12),
    },
    {
      classId: activeClass._id,
      title: "Lab Guide: Stacks and Queues",
      description:
        "Practical exercises and submission checklist for the stack and queue lab.",
      fileName: "lab-guide-stacks-and-queues.pdf",
      lines: [
        "Implement stack push, pop, and peek operations.",
        "Implement queue enqueue, dequeue, and front operations.",
        "Include complexity analysis and two real-world use cases for each structure.",
      ],
      createdAt: dateDaysAgo(4, 15),
    },
    {
      classId: archivedClass._id,
      title: "Web Technology Revision Notes",
      description: "Final revision sheet retained from the archived class.",
      fileName: "web-technology-revision.pdf",
      lines: [
        "Review semantic HTML, responsive CSS, HTTP, and browser fundamentals.",
        "The archived class remains available as a read-only reference.",
      ],
      createdAt: dateDaysAgo(30, 10),
    },
  ];

  const storageClient = buildStorageClient();
  const uploadedMaterials = await Promise.all(
    materialDefinitions.map(async (definition) => ({
      ...(await uploadMaterial(storageClient, definition.classId, definition)),
      classId: definition.classId,
      uploadedBy: teacher._id,
      createdAt: definition.createdAt,
      updatedAt: definition.createdAt,
    })),
  );
  await Material.insertMany(uploadedMaterials);

  await Promise.all([
    Class.updateOne(
      { _id: activeClass._id },
      { $set: { createdAt: dateDaysAgo(26), updatedAt: dateDaysAgo(1, 15) } },
    ),
    Class.updateOne(
      { _id: archivedClass._id },
      { $set: { createdAt: dateDaysAgo(130), updatedAt: dateDaysAgo(18, 12) } },
    ),
  ]);

  console.log("\nDemo data is ready.\n");
  console.log(`Teacher: ${DEMO_ACCOUNTS.teacher.email}`);
  console.log(`Password: ${DEMO_ACCOUNTS.teacher.password}\n`);
  console.log(`Student: ${DEMO_ACCOUNTS.student.email}`);
  console.log(`Password: ${DEMO_ACCOUNTS.student.password}\n`);
  console.log(
    "Seeded 2 classes, 5 posts, 5 comments, 4 downloadable materials, and 1 pending request.",
  );
}

try {
  await seedDemo();
} catch (error) {
  console.error("Demo seed failed:", error.message);
  process.exitCode = 1;
} finally {
  await mongoose.connection.close();
}
