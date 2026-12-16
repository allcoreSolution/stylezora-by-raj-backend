import nodemailer from 'nodemailer';

let cachedTransporter = null;
let cachedKey = '';

function getSmtpConfig() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const from = String(process.env.EMAIL_FROM || user).trim();
  return { host, port, user, pass, from };
}

export function getTransporter() {
  const { host, port, user, pass } = getSmtpConfig();
  if (!host || !user || !pass) {
    const err = new Error('SMTP is not configured in backend/.env (set SMTP_HOST, SMTP_USER, SMTP_PASS).');
    err.code = 'SMTP_NOT_CONFIGURED';
    throw err;
  }
  const key = `${host}:${port}:${user}:${pass.length}`;
  if (!cachedTransporter || cachedKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port === 587,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    cachedKey = key;
  }
  return cachedTransporter;
}

export async function verifySmtpConnection() {
  try {
    const transporter = getTransporter();
    await transporter.verify();
    return { ok: true, host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587) };
  } catch (err) {
    const classified = classifySmtpError(err);
    return { ok: false, status: classified.status, code: classified.code, message: classified.message };
  }
}

export function classifySmtpError(err) {
  const msg = String(err?.message || '');
  const code = String(err?.code || '');
  const respCode = Number(err?.responseCode || 0);

  if (code === 'SMTP_NOT_CONFIGURED' || msg.includes('SMTP is not configured')) {
    return {
      status: 503,
      code: 'SMTP_NOT_CONFIGURED',
      message: 'Email OTP disabled: set SMTP_HOST, SMTP_USER and SMTP_PASS in backend/.env.',
    };
  }
  if (code === 'EAUTH' || respCode === 535 || msg.includes('Invalid login') || msg.includes('BadCredentials')) {
    return {
      status: 502,
      code: 'SMTP_AUTH_FAILED',
      message: 'Gmail rejected SMTP_USER / SMTP_PASS (535 BadCredentials). Use a valid 16-digit Gmail App Password in backend/.env.',
    };
  }
  if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ENOTFOUND', 'ECONNREFUSED'].includes(code) || msg.toLowerCase().includes('timeout')) {
    return {
      status: 504,
      code: 'SMTP_TIMEOUT',
      message: 'SMTP server connection timed out or is unavailable. Please try again in a moment.',
    };
  }
  return {
    status: 500,
    code: 'SMTP_ERROR',
    message: 'Unable to deliver verification email right now. Please try again later.',
  };
}

export function buildEmailHtml({
  eyebrow = 'STYLEZORA PRIVÉ',
  title,
  subtitle,
  code,
  codeLabel = 'VERIFICATION CODE',
  expiresText = '',
  securityNotice = 'Never share this code with anyone. StyleZora staff will never ask for your OTP or password.',
  bodyText,
}) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#faf8f4;font-family:'Helvetica Neue',Arial,sans-serif;color:#171513;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#faf8f4;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background:#ffffff;border:1px solid #e5dccb;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:linear-gradient(135deg,#171513,#2b231b);padding:24px 26px;color:#f5deb3;">
              <div style="font-size:10px;letter-spacing:2.2px;font-weight:700;color:#e5c48e;text-transform:uppercase;">✦ STYLEZORA · ${eyebrow}</div>
              <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;color:#ffffff;font-weight:600;">${title}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:26px;font-size:14px;line-height:1.65;color:#2c251d;">
              ${subtitle ? `<p style="margin:0 0 12px;font-weight:600;color:#171513;font-size:15px;">${subtitle}</p>` : ''}
              ${bodyText ? `<p style="margin:0 0 18px;color:#5c5043;">${bodyText}</p>` : ''}
              ${
                code
                  ? `<div style="background:#faf6ee;border:1.5px dashed #b18a51;border-radius:12px;padding:18px 14px;text-align:center;margin:18px 0;">
                      <div style="font-size:10px;letter-spacing:1.6px;color:#8a6529;font-weight:700;margin-bottom:8px;text-transform:uppercase;">${codeLabel}</div>
                      <div style="font-size:32px;font-weight:800;letter-spacing:7px;color:#171513;font-family:monospace,Arial;">${code}</div>
                      ${expiresText ? `<div style="margin-top:8px;font-size:12px;color:#7a6a58;font-weight:600;">${expiresText}</div>` : ''}
                    </div>`
                  : ''
              }
              <div style="margin:18px 0 0;padding:12px 14px;background:#f8f6f2;border-left:3px solid #c6a16a;border-radius:6px;font-size:12px;color:#6e6050;">
                <strong style="color:#171513;">Security Notice:</strong> ${securityNotice}
              </div>
            </td>
          </tr>
          <tr>
            <td style="background:#faf8f4;border-top:1px solid #efe9de;padding:14px 26px;font-size:11px;color:#8c7e6e;">
              <table role="presentation" width="100%">
                <tr>
                  <td>STYLEZORA Luxury Rentals</td>
                  <td align="right">hello@stylezora.com</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildSignupOtpEmail({ name, code, expiresMinutes = 10 }) {
  return buildEmailHtml({
    eyebrow: 'SIGNUP VERIFICATION',
    title: 'Verify Your StyleZora Account',
    subtitle: `Welcome ${name},`,
    code,
    codeLabel: 'ACCOUNT VERIFICATION OTP',
    expiresText: `Expires in ${expiresMinutes} minutes`,
    bodyText: 'Enter this 6-digit verification code on the Create Account screen to verify your email and set your password.',
  });
}

export function buildLoginOtpEmail({ email, code, expiresMinutes = 10 }) {
  return buildEmailHtml({
    eyebrow: 'EMAIL VERIFICATION LOGIN',
    title: 'Your One-Time Sign-In Code',
    subtitle: `Sign-in requested for ${email}`,
    code,
    codeLabel: 'ONE-TIME LOGIN OTP',
    expiresText: `Valid for ${expiresMinutes} minutes`,
    bodyText: 'Use this 6-digit OTP to sign in securely to your StyleZora Privé account without a password.',
  });
}

export function buildPasswordResetEmail({ email, code, expiresMinutes = 15 }) {
  return buildEmailHtml({
    eyebrow: 'PASSWORD RESET',
    title: 'Reset Your StyleZora Password',
    subtitle: `Password reset request for ${email}`,
    code,
    codeLabel: 'PASSWORD RESET CODE',
    expiresText: `Expires in ${expiresMinutes} minutes`,
    securityNotice: 'If you did not request a password reset, ignore this email—your current password remains unchanged.',
    bodyText: 'Enter this 6-digit reset code along with your new password on the StyleZora Reset Password page.',
  });
}

export function buildPartnerVerificationEmail({ name, role, businessName, code, expiresMinutes = 10 }) {
  const roleLabel = role === 'delivery' ? 'Delivery Partner' : 'Boutique / Vendor Partner';
  const label = businessName ? `${name} (${businessName})` : name;
  return buildEmailHtml({
    eyebrow: `${roleLabel.toUpperCase()} ONBOARDING`,
    title: `Verify Your ${roleLabel} Email`,
    subtitle: `Hello ${label},`,
    code,
    codeLabel: 'PARTNER VERIFICATION OTP',
    expiresText: `Expires in ${expiresMinutes} minutes`,
    bodyText: `Enter this 6-digit OTP to verify your ${roleLabel.toLowerCase()} email address and activate your StyleZora Control Panel access.`,
  });
}

export async function sendEmail({ to, subject, text, html }) {
  const transporter = getTransporter();
  const { from } = getSmtpConfig();
  const info = await transporter.sendMail({
    from,
    to,
    subject,
    text,
    html,
  });
  return { sent: true, mode: 'smtp', messageId: info.messageId };
}
