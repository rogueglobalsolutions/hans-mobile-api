import nodemailer from "nodemailer";

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export async function sendOtpEmail(to: string, otp: string): Promise<boolean> {
  // If SMTP is not configured, log to console for development
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== OTP EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`OTP Code: ${otp}`);
    console.log(`===============================\n`);
    return true;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Password Reset OTP",
      text: `Your OTP code is: ${otp}\n\nThis code will expire in 10 minutes.`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 400px; margin: 0 auto;">
          <h2>Password Reset</h2>
          <p>Your OTP code is:</p>
          <h1 style="font-size: 32px; letter-spacing: 8px; text-align: center; background: #f5f5f5; padding: 20px; border-radius: 8px;">${otp}</h1>
          <p style="color: #666;">This code will expire in 10 minutes.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send email:", error);
    return false;
  }
}

/** Admin sign-in code (second step after the password). */
export async function sendLoginCodeEmail(to: string, code: string): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== ADMIN SIGN-IN CODE ==========`);
    console.log(`To: ${to}`);
    console.log(`Code: ${code}`);
    console.log(`========================================\n`);
    return true;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Your Hans Biomed admin sign-in code",
      text: `Your sign-in code is: ${code}\n\nIt expires in 10 minutes. If you did not try to sign in, change your password right away.`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 400px; margin: 0 auto;">
          <h2>Admin sign-in</h2>
          <p>Your sign-in code is:</p>
          <h1 style="font-size: 32px; letter-spacing: 8px; text-align: center; background: #f5f5f5; padding: 20px; border-radius: 8px;">${code}</h1>
          <p style="color: #666;">It expires in 10 minutes.</p>
          <p style="color: #666;">If you did not try to sign in, change your password right away.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send sign-in code email:", error);
    return false;
  }
}

/** Code that confirms one sensitive admin action, e.g. "give admin access to ana@company.com". */
export async function sendAdminActionCodeEmail(to: string, code: string, action: string): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== ADMIN ACTION CODE ==========\nTo: ${to}\nAction: ${action}\nCode: ${code}\n=======================================\n`);
    return true;
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Confirm a change to admin access",
      text: `Your code to ${action} is: ${code}\n\nIt expires in 10 minutes. If you did not ask for this, change your password right away.`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 440px; margin: 0 auto;">
          <h2>Confirm a change to admin access</h2>
          <p>Enter this code to <strong>${escapeEmailHtml(action)}</strong>:</p>
          <h1 style="font-size: 32px; letter-spacing: 8px; text-align: center; background: #f5f5f5; padding: 20px; border-radius: 8px;">${code}</h1>
          <p style="color: #666;">It expires in 10 minutes.</p>
          <p style="color: #666;">If you did not ask for this, change your password right away.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send admin action code email:", error);
    return false;
  }
}

/** The link a new admin uses to set their password. */
export async function sendAdminInviteEmail(data: {
  to: string;
  fullName: string;
  invitedBy: string;
  url: string;
  expiresInHours: number;
}): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== ADMIN INVITE ==========\nTo: ${data.to}\nLink: ${data.url}\n==================================\n`);
    return true;
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: data.to,
      subject: "You are invited to the Hans Biomed admin",
      text: `Hi ${data.fullName},\n\n${data.invitedBy} invited you to the Hans Biomed admin. Set your password here:\n${data.url}\n\nThe link works once and expires in ${data.expiresInHours} hours. If you did not expect this, ignore this email.`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c;">You are invited to the Hans Biomed admin</h2>
          <p>Hi ${escapeEmailHtml(data.fullName)},</p>
          <p>${escapeEmailHtml(data.invitedBy)} invited you as an admin. Set your password to start. Each time you sign in, we send a code to this email address.</p>
          <p style="text-align:center;margin:24px 0"><a href="${escapeEmailHtml(data.url)}" style="background:#16305c;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">Set your password</a></p>
          <p style="color:#5f6b82;font-size:13px">The link works once and expires in ${data.expiresInHours} hours. If you did not expect this, ignore this email.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send admin invite email:", error);
    return false;
  }
}

export async function sendAppointmentApprovalEmail(
  to: string,
  fullName: string,
  date: string,
  time: string,
  timeZone: string,
  zoomLink: string
): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== APPOINTMENT APPROVAL EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`Name: ${fullName}`);
    console.log(`Date: ${date} at ${time} (${timeZone})`);
    console.log(`Zoom Link: ${zoomLink}`);
    console.log(`================================================\n`);
    return false;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Your Appointment Has Been Approved",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
          <h2 style="color: #15355E;">Appointment Confirmed!</h2>
          <p>Hi ${fullName},</p>
          <p>Your appointment request has been approved. Here are your details:</p>
          <div style="background: #f0f4ff; border-radius: 8px; padding: 16px; margin: 20px 0;">
            <p style="margin: 0 0 8px;"><strong>Date:</strong> ${date}</p>
            <p style="margin: 0 0 8px;"><strong>Time:</strong> ${time} (${timeZone})</p>
            ${zoomLink ? `<p style="margin: 0;"><strong>Meeting Link:</strong> <a href="${zoomLink}" style="color: #2563eb;">${zoomLink}</a></p>` : ""}
          </div>
          <p>${zoomLink ? "Please join the meeting using the link above at the scheduled time." : "The team will share joining details with you."}</p>
          <p style="color: #666; font-size: 14px; margin-top: 30px;">Thank you!</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send appointment approval email:", error);
    return false;
  }
}

export async function sendAppointmentRejectionEmail(
  to: string,
  fullName: string,
  date: string,
  time: string,
  timeZone: string,
  reason: string
): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== APPOINTMENT REJECTION EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`Name: ${fullName}`);
    console.log(`Date: ${date} at ${time} (${timeZone})`);
    console.log(`Reason: ${reason}`);
    console.log(`=================================================\n`);
    return true;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Your Appointment Request Was Not Approved",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
          <h2 style="color: #E22A44;">Appointment Request Update</h2>
          <p>Hi ${fullName},</p>
          <p>Unfortunately, your appointment request for <strong>${date} at ${time} (${timeZone})</strong> was not approved.</p>
          <div style="background: #fff5f5; border-left: 4px solid #E22A44; padding: 12px 16px; margin: 20px 0; border-radius: 4px;">
            <p style="margin: 0; color: #374151;"><strong>Reason:</strong> ${reason}</p>
          </div>
          <p>You are welcome to submit a new request for a different date or time.</p>
          <p style="color: #666; font-size: 14px; margin-top: 30px;">Thank you for your understanding.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send appointment rejection email:", error);
    return false;
  }
}

export async function sendTrainingCancellationEmail(
  to: string,
  fullName: string,
  trainingTitle: string,
  refundAmountUsd: number,
): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== TRAINING CANCELLATION EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`Name: ${fullName}`);
    console.log(`Training: ${trainingTitle}`);
    console.log(`Refund: $${refundAmountUsd}`);
    console.log(`=================================================\n`);
    return true;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: "Training Cancelled — Refund Issued",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
          <h2 style="color: #E22A44;">Training Cancelled</h2>
          <p>Hi ${fullName},</p>
          <p>We regret to inform you that the following training has been cancelled:</p>
          <div style="background: #fff5f5; border-left: 4px solid #E22A44; padding: 12px 16px; margin: 20px 0; border-radius: 4px;">
            <p style="margin: 0; color: #374151;"><strong>${trainingTitle}</strong></p>
          </div>
          <p>A full refund of <strong>$${refundAmountUsd.toFixed(2)} USD</strong> has been issued to your original payment method. Please allow 5–10 business days for the funds to appear.</p>
          <p>We apologize for any inconvenience. Please feel free to browse other available training programs.</p>
          <p style="color: #666; font-size: 14px; margin-top: 30px;">Thank you for your understanding.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send training cancellation email:", error);
    return false;
  }
}

export interface EnrollmentEmailData {
  to: string;
  fullName: string;
  training: {
    title: string;
    scheduledAt: string | Date;
    location: string;
    speaker: string;
    level: string;
  };
  enrollmentType: "ENROLLEE" | "OBSERVER";
}

export async function sendEnrollmentConfirmationEmail(data: EnrollmentEmailData): Promise<boolean> {
  const { to, fullName, training, enrollmentType } = data;
  const trainingDate = new Date(training.scheduledAt).toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const levelDisplay = training.level.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== ENROLLMENT CONFIRMATION EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`Name: ${fullName}`);
    console.log(`Training: ${training.title}`);
    console.log(`Date: ${trainingDate}`);
    console.log(`Type: ${enrollmentType}`);
    console.log(`===================================================\n`);
    return true;
  }

  const didacticSection =
    enrollmentType === "ENROLLEE"
      ? `
        <h3 style="color: #15355E;">1. For Hands-on Trainees: Online Didactic and Quiz</h3>
        <p>Check the inbox of the email you listed in the training consent form. As a trainee, you are automatically enrolled in our Hans Academy and should have received 2 email notifications inviting you to reset your password and another to access your Pre-training course materials.</p>
        <p>Please visit the following link to access your Pre-training materials:<br/>
        <a href="https://academy.hansbiomed.us" style="color: #2563eb;">Foundational Course Link</a></p>
        <ul>
          <li>Watch the assigned MINT didactic video(s).</li>
          <li>Complete and pass the assessment quiz (minimum score: 80%).</li>
        </ul>
        <p style="font-size: 13px; color: #666;">Note: If you encounter issues accessing the platform, send an email to info@hansbiomed.us.</p>
      `
      : `
        <h3 style="color: #15355E;">2. For Observers</h3>
        <p>The online didactic steps are optional.</p>
        <p>If you would like access to the didactic materials, please contact your MINT Lift sales representative.</p>
      `;

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: `MINT Training Registration Confirmation — ${training.title}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #333;">
          <h2 style="color: #15355E;">MINT Training Registration Confirmation</h2>
          <p>Dear MINT trainees,</p>
          <p>Thank you for registering for the <strong>${training.title}</strong> session on <strong>${trainingDate}</strong>, in <strong>${training.location}</strong>. We are excited to have you join us and look forward to a valuable and impactful session together.</p>
          <p>This email includes important details to help you prepare for the training. Please read carefully and complete the required steps in advance.</p>

          <hr style="border: none; border-top: 2px solid #E5E7EB; margin: 24px 0;" />

          <h2 style="color: #15355E;">TRAINING SCHEDULE AND LOGISTICS</h2>
          <div style="background: #f0f4ff; border-radius: 8px; padding: 16px; margin: 16px 0;">
            <p style="margin: 0 0 8px;"><strong>Training Date:</strong> ${trainingDate}</p>
            <p style="margin: 0 0 8px;"><strong>Training Level:</strong> ${levelDisplay}</p>
            <p style="margin: 0 0 8px;"><strong>Trainer:</strong> ${training.speaker}</p>
            <p style="margin: 0;"><strong>Location:</strong> ${training.location}</p>
          </div>
          <p>Please arrive 15 minutes early to help ensure a seamless start to the day. We will not wait for any trainees who are late. Model patients are to arrive 20 minutes before your designated hands-on time and are not allowed in the procedure room. All model patients will wait in the lounge until their turn for the procedure. This is to respect the semi-private environment, allow the training to flow swiftly, and due to limited space.</p>

          <hr style="border: none; border-top: 2px solid #E5E7EB; margin: 24px 0;" />

          <h2 style="color: #15355E;">PRE-TRAINING DIDACTIC REQUIREMENTS</h2>
          <p>During training, lecture material will be reviewed very briefly and the trainer will answer any last-minute questions before starting the hands-on segment so please make sure to study the materials in advance. We will assume you have watched the didactic and pace the hands-on training accordingly.</p>
          ${didacticSection}

          <hr style="border: none; border-top: 2px solid #E5E7EB; margin: 24px 0;" />

          <h2 style="color: #15355E;">MARKETING MATERIALS</h2>
          <p>Leverage our marketing resources to prepare your clinic! <em>(Intellectual Property of Hans Biomed USA, Inc. - Confidential - Not to be shared with any 3rd party)</em></p>
          <p>Inform your patients in advance that you will be adding MINT Lift threads to your clinic. The most successful clinics start marketing efforts early to build hype and book patients immediately after the training.</p>
          <p>Explore digital assets for social media &amp; website content, sample patient consent forms, promotional content, clinical articles, and much more via this link:<br/>
          <a href="https://mintpdo.com/digital-assets" style="color: #2563eb;">MINT Lift Digital Assets</a></p>
          <p>Print marketing materials such as patient brochures, are included as a complementary support with every MINT product order.</p>

          <hr style="border: none; border-top: 2px solid #E5E7EB; margin: 24px 0;" />

          <h2 style="color: #15355E;">NEXT STEPS</h2>
          <ul>
            <li>Complete pre-training material.</li>
            <li>Confirm model-patient details and ensure adherence to guidelines.</li>
            <li>After the training, your MINT Lift sales rep will guide you through your first thread order.</li>
          </ul>
          <p><strong>Tip:</strong> Using the product soon after your training will help build your confidence and reinforce the skills you've learned.</p>
          <p>If you haven't done so already, create your clinic account at <a href="https://store.mintpdo.com" style="color: #2563eb;">https://store.mintpdo.com</a> and bookmark this link for future orders.</p>

          <hr style="border: none; border-top: 2px solid #E5E7EB; margin: 24px 0;" />

          <p>Thank you, and we'll see you soon for an exciting day of learning and growth!</p>
          <p style="color: #999; font-size: 12px; margin-top: 30px;">Hans Biomed USA, Inc.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send enrollment confirmation email:", error);
    return false;
  }
}

export async function sendTrainingLifecycleEmail(input: {
  to: string;
  fullName: string;
  subject: string;
  heading: string;
  message: string;
  trainingTitle: string;
}): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log("\n========== TRAINING UPDATE EMAIL ==========");
    console.log(`To: ${input.to}`);
    console.log(`Subject: ${input.subject}`);
    console.log(`Training: ${input.trainingTitle}`);
    console.log(input.message);
    console.log("===========================================\n");
    return true;
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: input.to,
      subject: input.subject,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #27364b;">
          <h2 style="color: #15355E;">${input.heading}</h2>
          <p>Hi ${input.fullName},</p>
          <p>${input.message}</p>
          <div style="background: #f0f4ff; border-radius: 8px; padding: 16px; margin: 20px 0;">
            <strong>${input.trainingTitle}</strong>
          </div>
          <p style="color: #666; font-size: 14px; margin-top: 30px;">Hans Biomed USA, Inc.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send training lifecycle email:", error);
    return false;
  }
}

export async function sendTrainingCreditIssuedEmail(input: {
  to: string;
  fullName: string;
  trainingTitle: string;
  amount: number;
  expiresAt: Date;
}): Promise<boolean> {
  const expiration = input.expiresAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  return sendTrainingLifecycleEmail({
    to: input.to,
    fullName: input.fullName,
    subject: "Your MINT Lift Product Credits Are Available",
    heading: "Training Completed",
    trainingTitle: input.trainingTitle,
    message: `Your course completion has been confirmed. $${input.amount.toLocaleString("en-US")} in MINT Lift product credits is now available and may be used across eligible purchases through ${expiration}.`,
  });
}

export async function sendVerificationStatusEmail(
  to: string,
  status: "approved" | "rejected",
  fullName: string
): Promise<boolean> {
  // If SMTP is not configured, log to console for development
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== VERIFICATION STATUS EMAIL ==========`);
    console.log(`To: ${to}`);
    console.log(`Name: ${fullName}`);
    console.log(`Status: ${status}`);
    console.log(`===========================================\n`);
    return true;
  }

  const isApproved = status === "approved";

  const subject = isApproved
    ? "Account Verification Approved"
    : "Account Verification Update";

  const htmlContent = isApproved
    ? `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
        <h2 style="color: #10b981;">Account Verified!</h2>
        <p>Hi ${fullName},</p>
        <p>Great news! Your medical professional account has been verified and approved.</p>
        <p>You can now log in and access all features.</p>
        <p style="color: #666; font-size: 14px; margin-top: 30px;">Thank you for joining our platform!</p>
      </div>
    `
    : `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
        <h2 style="color: #ef4444;">Account Verification Update</h2>
        <p>Hi ${fullName},</p>
        <p>Unfortunately, we were unable to verify your medical professional account at this time.</p>
        <p>If you believe this is an error or would like to provide additional documentation, please contact our support team.</p>
        <p style="color: #666; font-size: 14px; margin-top: 30px;">Thank you for your understanding.</p>
      </div>
    `;

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject,
      html: htmlContent,
    });
    return true;
  } catch (error) {
    console.error("Failed to send verification status email:", error);
    return false;
  }
}

export async function sendSupportEmail(
  fromEmail: string,
  fromName: string,
  category: string,
  message: string
): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== SUPPORT EMAIL ==========`);
    console.log(`From: ${fromName} <${fromEmail}>`);
    console.log(`Category: ${category}`);
    console.log(`Message: ${message}`);
    console.log(`===================================\n`);
    return true;
  }

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: 'contact.rogueglobalsolutions@gmail.com',
      replyTo: fromEmail,
      subject: `[Help & Support] ${category} — from ${fromName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;">
          <h2 style="color: #15355E;">New Support Request</h2>
          <div style="background: #f0f4ff; border-radius: 8px; padding: 16px; margin: 16px 0;">
            <p style="margin: 0 0 8px;"><strong>From:</strong> ${fromName}</p>
            <p style="margin: 0 0 8px;"><strong>Email:</strong> ${fromEmail}</p>
            <p style="margin: 0;"><strong>Category:</strong> ${category}</p>
          </div>
          <h3 style="color: #15355E;">Message:</h3>
          <div style="background: #f9fafb; border-left: 4px solid #15355E; padding: 12px 16px; border-radius: 4px;">
            <p style="margin: 0; white-space: pre-wrap;">${message}</p>
          </div>
          <p style="color: #999; font-size: 12px; margin-top: 30px;">
            Sent via Hans Mobile App — Help & Support
          </p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error('Failed to send support email:', error);
    return false;
  }
}

export interface InvoiceEmailData {
  to: string;
  customerName: string;
  orderNumber: string;
  items: { name: string; quantity: number; lineTotalUsd: number }[];
  shippingUsd: number;
  totalUsd: number;
  checkoutUrl: string;
  expiresAt: Date | null;
  senderName: string;
}

const usd = (value: number) => `$${value.toFixed(2)}`;

function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

/** Sends a medical professional the payment link for an order prepared by an admin or sales rep. */
export async function sendInvoiceEmail(data: InvoiceEmailData): Promise<boolean> {
  const expires = data.expiresAt
    ? data.expiresAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC"
    : null;

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`
========== INVOICE EMAIL ==========`);
    console.log(`To: ${data.to}`);
    console.log(`Order: ${data.orderNumber}  Total: ${usd(data.totalUsd)}`);
    console.log(`Pay: ${data.checkoutUrl}`);
    console.log(`===================================
`);
    return true;
  }

  const rows = data.items
    .map(
      (item) => `<tr><td style="padding:6px 0">${escapeEmailHtml(item.name)} × ${item.quantity}</td><td style="padding:6px 0;text-align:right">${usd(item.lineTotalUsd)}</td></tr>`,
    )
    .join("");

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: data.to,
      subject: `Your Hans Biomed order ${data.orderNumber} is ready for payment`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c;">Your order is ready</h2>
          <p>Hi ${escapeEmailHtml(data.customerName)},</p>
          <p>${escapeEmailHtml(data.senderName)} prepared order <strong>${escapeEmailHtml(data.orderNumber)}</strong> for you. Review it below and pay securely through Stripe.</p>
          <table style="width:100%;border-collapse:collapse;font-size:14px;margin:16px 0;border-top:1px solid #e1e5ec;border-bottom:1px solid #e1e5ec">
            ${rows}
            <tr><td style="padding:6px 0;color:#5f6b82">Shipping</td><td style="padding:6px 0;text-align:right">${usd(data.shippingUsd)}</td></tr>
            <tr><td style="padding:8px 0;font-weight:bold;border-top:1px solid #e1e5ec">Total</td><td style="padding:8px 0;text-align:right;font-weight:bold;border-top:1px solid #e1e5ec">${usd(data.totalUsd)}</td></tr>
          </table>
          <p style="text-align:center;margin:24px 0">
            <a href="${data.checkoutUrl}" style="background:#c8102e;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">Pay ${usd(data.totalUsd)}</a>
          </p>
          ${expires ? `<p style="color:#5f6b82;font-size:13px">This link expires ${expires}. If it expires, reply to your Hans Biomed contact for a new one.</p>` : ""}
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send invoice email:", error);
    return false;
  }
}

export interface OrderEmailData {
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  items: { name: string; variant: string | null; sku: string | null; quantity: number; lineTotalUsd: number }[];
  subtotalUsd: number;
  /** Taken off the merchandise by a discount code; optional for callers that have none. */
  discountUsd?: number;
  discountCode?: string | null;
  shippingUsd: number;
  taxUsd: number;
  creditUsd: number;
  totalUsd: number;
  shippingMethod: string | null;
  addressLines: string[];
  paidAt: Date;
}

function orderTableHtml(data: OrderEmailData) {
  const rows = data.items
    .map((item) => {
      const name = escapeEmailHtml(item.name) + (item.variant ? ` <span style="color:#5f6b82">(${escapeEmailHtml(item.variant)})</span>` : "");
      return `<tr><td style="padding:6px 0">${name} × ${item.quantity}</td><td style="padding:6px 0;text-align:right">${usd(item.lineTotalUsd)}</td></tr>`;
    })
    .join("");
  const line = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:6px 0;${bold ? "font-weight:bold;border-top:1px solid #e1e5ec" : "color:#5f6b82"}">${label}</td><td style="padding:6px 0;text-align:right;${bold ? "font-weight:bold;border-top:1px solid #e1e5ec" : ""}">${value}</td></tr>`;
  return `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:16px 0;border-top:1px solid #e1e5ec;border-bottom:1px solid #e1e5ec">
    ${rows}
    ${line("Subtotal", usd(data.subtotalUsd))}
    ${data.discountUsd && data.discountUsd > 0 ? line(`Discount${data.discountCode ? ` (${escapeEmailHtml(data.discountCode)})` : ""}`, `−${usd(data.discountUsd)}`) : ""}
    ${line(`Shipping${data.shippingMethod ? ` (${escapeEmailHtml(data.shippingMethod)})` : ""}`, usd(data.shippingUsd))}
    ${data.taxUsd > 0 ? line("Tax", usd(data.taxUsd)) : ""}
    ${data.creditUsd > 0 ? line("Credit applied", `−${usd(data.creditUsd)}`) : ""}
    ${line("Total", usd(data.totalUsd), true)}
  </table>`;
}

function addressHtml(lines: string[]) {
  return lines.length ? lines.map(escapeEmailHtml).join("<br>") : "No shipping address";
}

/** Order alert addresses from ORDER_ALERT_EMAILS (comma separated). */
export function orderAlertRecipients(): string[] {
  return (process.env.ORDER_ALERT_EMAILS || "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

/** Tells the shop staff that an order was paid and needs packing. */
export async function sendNewOrderAlertEmail(data: OrderEmailData): Promise<boolean> {
  const to = orderAlertRecipients();
  if (!to.length) return false;
  const adminUrl = (process.env.ADMIN_URL || "").replace(/\/+$/, "");
  const when = data.paidAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" });

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== NEW ORDER ALERT ==========\nTo: ${to.join(", ")}\nOrder: ${data.orderNumber}  Total: ${usd(data.totalUsd)}\n=====================================\n`);
    return true;
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: `New order ${data.orderNumber} · ${usd(data.totalUsd)} · ${data.customerName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c; margin-bottom: 4px;">New paid order</h2>
          <p style="margin-top: 0; color: #5f6b82;">${escapeEmailHtml(data.orderNumber)} · paid ${escapeEmailHtml(when)} (Pacific)</p>
          <p><strong>${escapeEmailHtml(data.customerName)}</strong><br>
            ${escapeEmailHtml(data.customerEmail)}${data.customerPhone ? `<br>${escapeEmailHtml(data.customerPhone)}` : ""}</p>
          ${orderTableHtml(data)}
          <p style="margin-bottom:4px"><strong>Ship to</strong></p>
          <p style="margin-top:0">${addressHtml(data.addressLines)}</p>
          <p style="background:#f4f6fa;padding:12px 16px;border-radius:6px;font-size:14px">
            Next: open the order in the admin, check it and press <strong>Verify</strong>, then
            <strong>Generate UPS label</strong> and print the packing slip and label for packing.
          </p>
          ${adminUrl ? `<p style="text-align:center;margin:24px 0"><a href="${adminUrl}/orders/${encodeURIComponent(data.orderId)}" style="background:#16305c;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">Open this order</a></p>` : ""}
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send new order alert email:", error);
    return false;
  }
}

export interface CartReminderEmailData {
  customerName: string;
  customerEmail: string;
  items: { name: string; variant: string | null; quantity: number; imageUrl: string | null }[];
  /** Opens the store's cart with these items put back (store route /cart/restore). */
  cartUrl: string;
  /** One-click opt-out from cart reminders. */
  unsubscribeUrl: string;
}

/** "You left items in your cart": one per idle cart, only when ABANDONED_CART_EMAILS=on. */
export async function sendCartReminderEmail(data: CartReminderEmailData): Promise<boolean> {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== CART REMINDER ==========\nTo: ${data.customerEmail}\nItems: ${data.items.length}\nCart: ${data.cartUrl}\n===================================\n`);
    return true;
  }
  const firstName = data.customerName.trim().split(/\s+/)[0] || "there";
  const rows = data.items
    .slice(0, 6)
    .map((item) => {
      const photo = item.imageUrl
        ? `<img src="${escapeEmailHtml(item.imageUrl)}" width="56" height="56" alt="" style="display:block;width:56px;height:56px;object-fit:cover;border-radius:8px;background:#eef1f6">`
        : `<div style="width:56px;height:56px;border-radius:8px;background:#eef1f6"></div>`;
      const variant = item.variant ? `<br><span style="color:#5f6b82;font-size:13px">${escapeEmailHtml(item.variant)}</span>` : "";
      return `<tr><td style="padding:8px 12px 8px 0;width:56px">${photo}</td><td style="padding:8px 0;font-size:14px"><strong>${escapeEmailHtml(item.name)}</strong>${variant}</td><td style="padding:8px 0;text-align:right;font-size:14px;color:#5f6b82;white-space:nowrap">Qty ${item.quantity}</td></tr>`;
    })
    .join("");
  const more = data.items.length > 6 ? `<p style="color:#5f6b82;font-size:13px;margin-top:0">and ${data.items.length - 6} more</p>` : "";

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: data.customerEmail,
      subject: "You left something in your cart",
      headers: {
        "List-Unsubscribe": `<${data.unsubscribeUrl}>`,
      },
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c;">Your cart is waiting</h2>
          <p>Hi ${escapeEmailHtml(firstName)},</p>
          <p>You added these to your Hans Biomed cart but did not check out. They are saved, so you can pick up where you left off.</p>
          <table style="width:100%;border-collapse:collapse;margin:16px 0;border-top:1px solid #e1e5ec;border-bottom:1px solid #e1e5ec">${rows}</table>
          ${more}
          <p style="text-align:center;margin:24px 0"><a href="${escapeEmailHtml(data.cartUrl)}" style="background:#c8102e;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">Go to my cart</a></p>
          <p style="color:#5f6b82;font-size:13px">Prices, stock and shipping are checked again at checkout.</p>
          <p style="color:#8a94a8;font-size:12px;margin-top:24px">You get this email once when a cart sits for a day.
            <a href="${escapeEmailHtml(data.unsubscribeUrl)}" style="color:#8a94a8">Stop cart reminders</a>.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send cart reminder email:", error);
    return false;
  }
}

/** The customer's receipt once the payment went through. */
export async function sendOrderConfirmationEmail(data: OrderEmailData): Promise<boolean> {
  const storeUrl = (process.env.STORE_URL || "").replace(/\/+$/, "");
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== ORDER CONFIRMATION ==========\nTo: ${data.customerEmail}\nOrder: ${data.orderNumber}  Total: ${usd(data.totalUsd)}\n========================================\n`);
    return true;
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: data.customerEmail,
      subject: `Thank you for your order ${data.orderNumber}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c;">Thank you for your order</h2>
          <p>Hi ${escapeEmailHtml(data.customerName)},</p>
          <p>We received your payment for order <strong>${escapeEmailHtml(data.orderNumber)}</strong>. Our team is preparing it now.
            We will let you know when it ships, with a UPS tracking number.</p>
          ${orderTableHtml(data)}
          <p style="margin-bottom:4px"><strong>Shipping to</strong></p>
          <p style="margin-top:0">${addressHtml(data.addressLines)}</p>
          ${storeUrl ? `<p style="text-align:center;margin:24px 0"><a href="${storeUrl}/orders/${encodeURIComponent(data.orderId)}" style="background:#c8102e;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">View your order</a></p>` : ""}
          <p style="color:#5f6b82;font-size:13px">You can also follow your order in the Hans Biomed app under Orders.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send order confirmation email:", error);
    return false;
  }
}

export type ShipmentUpdateKind = "shipped" | "out_for_delivery" | "delivered" | "exception";

export interface ShipmentUpdateEmailData {
  kind: ShipmentUpdateKind;
  to: string;
  customerName: string;
  orderId: string;
  orderNumber: string;
  trackingNumber: string;
  trackingUrl: string | null;
  description: string | null;
  location: string | null;
  occurredAt: Date | null;
  estimatedDelivery: Date | null;
}

const SHIPMENT_COPY: Record<ShipmentUpdateKind, { subject: (n: string) => string; heading: string; lead: string }> = {
  shipped: {
    subject: (n) => `Your order ${n} is on its way`,
    heading: "Your order is on its way",
    lead: "UPS has your parcel. You can follow every step of the trip below.",
  },
  out_for_delivery: {
    subject: (n) => `Your order ${n} is out for delivery`,
    heading: "Out for delivery today",
    lead: "Your parcel is on the UPS truck and should arrive today.",
  },
  delivered: {
    subject: (n) => `Your order ${n} was delivered`,
    heading: "Your order was delivered",
    lead: "UPS reports that your parcel was delivered.",
  },
  exception: {
    subject: (n) => `Delivery update for your order ${n}`,
    heading: "There is an update on your delivery",
    lead: "UPS reported a problem with the delivery. Our team can see it too.",
  },
};

/** Tells the customer where their parcel is at the key moments of the trip. */
export async function sendShipmentUpdateEmail(data: ShipmentUpdateEmailData): Promise<boolean> {
  const copy = SHIPMENT_COPY[data.kind];
  const storeUrl = (process.env.STORE_URL || "").replace(/\/+$/, "");
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    console.log(`\n========== SHIPMENT UPDATE (${data.kind}) ==========\nTo: ${data.to}\nOrder: ${data.orderNumber}\n==================================================\n`);
    return true;
  }
  const when = data.occurredAt
    ? data.occurredAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" }) + " (Pacific)"
    : null;
  const eta =
    data.estimatedDelivery && data.kind !== "delivered"
      ? data.estimatedDelivery.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
      : null;
  const latest = data.description
    ? `<p style="margin:16px 0;padding:12px 16px;background:#f4f6fa;border-radius:6px;font-size:14px">
         <strong>${escapeEmailHtml(data.description)}</strong>${data.location ? ` · ${escapeEmailHtml(data.location)}` : ""}
         ${when ? `<br><span style="color:#5f6b82;font-size:13px">${escapeEmailHtml(when)}</span>` : ""}
       </p>`
    : "";
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: data.to,
      subject: copy.subject(data.orderNumber),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0e1a33;">
          <h2 style="color: #16305c;">${copy.heading}</h2>
          <p>Hi ${escapeEmailHtml(data.customerName)},</p>
          <p>${copy.lead}</p>
          ${latest}
          <p style="font-size:14px">Order <strong>${escapeEmailHtml(data.orderNumber)}</strong><br>
            UPS tracking <strong style="font-family:monospace">${escapeEmailHtml(data.trackingNumber)}</strong>
            ${eta ? `<br>Expected delivery: <strong>${escapeEmailHtml(eta)}</strong>` : ""}</p>
          ${storeUrl ? `<p style="text-align:center;margin:24px 0"><a href="${storeUrl}/orders/${encodeURIComponent(data.orderId)}" style="background:#c8102e;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:bold;display:inline-block">Track your order</a></p>` : ""}
          ${data.trackingUrl ? `<p style="color:#5f6b82;font-size:13px;text-align:center">Or follow it on <a href="${data.trackingUrl}" style="color:#16305c">ups.com</a>.</p>` : ""}
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error("Failed to send shipment update email:", error);
    return false;
  }
}
