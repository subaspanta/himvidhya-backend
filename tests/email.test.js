import { jest } from "@jest/globals";
import nodemailer from "nodemailer";
import { sendOTPEmail } from "../utils/email.js";

describe("password reset email", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("is branded HimVidhya and contains the code", async () => {
    const sendMail = jest.fn().mockResolvedValue({});
    jest.spyOn(nodemailer, "createTransport").mockReturnValue({ sendMail });

    await sendOTPEmail("student@example.com", "123456");

    expect(sendMail).toHaveBeenCalledTimes(1);
    const { to, subject, html } = sendMail.mock.calls[0][0];
    expect(to).toBe("student@example.com");
    expect(subject).toBe("Password Reset OTP - HimVidhya");
    expect(html).toContain("your HimVidhya account");
    expect(html).toContain(`${new Date().getFullYear()} HimVidhya.`);
    expect(html).toContain("123456");
    expect(`${subject} ${html}`).not.toMatch(/\bolo\b/i);
  });
});
