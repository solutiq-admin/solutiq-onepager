import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";

type ContactPayload = {
  name: string;
  email: string;
  organisation?: string;
  message: string;
  recaptchaToken: string;
};

const GENERIC_ERROR = "Something didn't send. Try again, or email hello@solutiq.africa.";

const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as Partial<ContactPayload> | null;

    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { success: false, error: "Please complete the required fields." },
        { status: 400 }
      );
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const organisation = typeof body.organisation === "string" ? body.organisation.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const recaptchaToken = typeof body.recaptchaToken === "string" ? body.recaptchaToken : "";

    if (!name) {
      return NextResponse.json(
        { success: false, error: "Please enter your name." },
        { status: 400 }
      );
    }

    if (!email || !isValidEmail(email)) {
      return NextResponse.json(
        { success: false, error: "Please enter a valid email address." },
        { status: 400 }
      );
    }

    if (!message) {
      return NextResponse.json(
        { success: false, error: "Please enter a message." },
        { status: 400 }
      );
    }

    const recaptchaSecret = process.env.RECAPTCHA_SECRET_KEY;
    const resendApiKey = process.env.RESEND_API_KEY;
    const contactToEmail = process.env.CONTACT_TO_EMAIL;

    if (!recaptchaSecret || !resendApiKey || !contactToEmail) {
      // Names only, never values.
      const missing = Object.entries({
        RECAPTCHA_SECRET_KEY: recaptchaSecret,
        RESEND_API_KEY: resendApiKey,
        CONTACT_TO_EMAIL: contactToEmail,
      })
        .filter(([, value]) => !value)
        .map(([key]) => key);
      console.error(`Contact form env configuration missing: ${missing.join(", ")}`);
      return NextResponse.json(
        { success: false, error: GENERIC_ERROR },
        { status: 500 }
      );
    }

    if (!recaptchaToken) {
      return NextResponse.json({ success: false, error: GENERIC_ERROR }, { status: 400 });
    }

    const verifyResponse = await fetch("https://www.google.com/recaptcha/api/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret: recaptchaSecret, response: recaptchaToken }),
    });
    const verdict = (await verifyResponse.json().catch(() => null)) as
      | { success?: boolean; action?: string; score?: number }
      | null;

    if (!verdict?.success || verdict.action !== "contact" || (verdict.score ?? 0) < 0.5) {
      console.warn("Contact reCAPTCHA check failed", { score: verdict?.score ?? null });
      return NextResponse.json({ success: false, error: GENERIC_ERROR }, { status: 400 });
    }

    const resend = new Resend(resendApiKey);

    // Resend reports failures in `error` rather than throwing.
    const { error: sendError } = await resend.emails.send({
      from: "SOLUTIQ <no-reply@solutiq.africa>",
      to: [contactToEmail],
      subject: `New enquiry from solutiq.africa — ${name}`,
      text: `Name: ${name}\nEmail: ${email}\nOrganisation: ${organisation || "Not provided"}\nMessage: ${message}`,
    });

    if (sendError) {
      console.error("Contact email send failed", { name: sendError.name, message: sendError.message });
      return NextResponse.json({ success: false, error: GENERIC_ERROR }, { status: 502 });
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    console.error("Contact submission failed", error);
    return NextResponse.json(
      { success: false, error: GENERIC_ERROR },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json(
    { success: false, error: "Method not allowed." },
    { status: 405 }
  );
}

export const runtime = "nodejs";

