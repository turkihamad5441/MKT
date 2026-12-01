const functions = require("firebase-functions");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");

admin.initializeApp();

const SENDER_EMAIL = "turkihamad15243@gmail.com";
const SENDER_NAME = "DLX";

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: SENDER_EMAIL,
    pass: functions.config().gmail.password
  }
});

const OTP_EXPIRY_MS = 10 * 60 * 1000;
const RATE_LIMIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

exports.sendOtp = functions.https.onCall(async (data, context) => {
  const email = (data.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new functions.https.HttpsError("invalid-argument", "بريد غير صحيح");
  }

  const db = admin.firestore();
  const docRef = db.collection("otp_codes").doc(email);

  const existing = await docRef.get();
  if (existing.exists) {
    const last = existing.data().createdAt?.toMillis?.() || 0;
    if (Date.now() - last < RATE_LIMIT_MS) {
      throw new functions.https.HttpsError("resource-exhausted", "انتظر دقيقة قبل طلب رمز جديد");
    }
  }

  const code = Math.floor(100000 + Math.random() * 900000).toString();
  const expiresAt = Date.now() + OTP_EXPIRY_MS;

  await docRef.set({
    code, email,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    expiresAt, attempts: 0
  });

  try {
    await transporter.sendMail({
      from: `"${SENDER_NAME}" <${SENDER_EMAIL}>`,
      to: email,
      subject: `رمز التحقق من ${SENDER_NAME}`,
      html: `
        <div style="font-family:Tahoma,Arial;max-width:500px;margin:auto;padding:20px;background:#f9f9f9;border-radius:12px;">
          <div style="text-align:center;padding:20px 0;">
            <h1 style="color:#00d4ff;letter-spacing:4px;margin:0;font-size:32px;">DLX</h1>
          </div>
          <h2 style="color:#333;text-align:center;">رمز التحقق</h2>
          <p style="color:#666;text-align:center;font-size:14px;">استخدم الرمز التالي لإكمال إنشاء حسابك</p>
          <div style="font-size:36px;font-weight:bold;letter-spacing:12px;background:#fff;padding:24px;text-align:center;border-radius:10px;margin:24px 0;border:2px dashed #00d4ff;color:#0f0c29;">
            ${code}
          </div>
          <p style="color:#999;font-size:12px;text-align:center;">
            ⏱️ الرمز صالح لمدة 10 دقائق فقط<br>
            🔒 لا تشارك هذا الرمز مع أي شخص
          </p>
        </div>`
    });
    return { success: true, message: "تم إرسال الرمز إلى بريدك" };
  } catch (err) {
    console.error("Email error:", err);
    await docRef.delete();
    throw new functions.https.HttpsError("internal", "فشل إرسال البريد");
  }
});

exports.verifyOtp = functions.https.onCall(async (data, context) => {
  const email = (data.email || "").trim().toLowerCase();
  const code = (data.code || "").trim();
  if (!email || !code) {
    throw new functions.https.HttpsError("invalid-argument", "بيانات ناقصة");
  }

  const db = admin.firestore();
  const docRef = db.collection("otp_codes").doc(email);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError("not-found", "لم يُطلب رمز لهذا البريد");
  }

  const d = snap.data();
  if (Date.now() > d.expiresAt) {
    await docRef.delete();
    throw new functions.https.HttpsError("deadline-exceeded", "انتهت صلاحية الرمز");
  }
  if (d.attempts >= MAX_ATTEMPTS) {
    await docRef.delete();
    throw new functions.https.HttpsError("resource-exhausted", "تجاوزت المحاولات. اطلب رمزًا جديدًا");
  }
  if (d.code !== code) {
    await docRef.update({ attempts: admin.firestore.FieldValue.increment(1) });
    const left = MAX_ATTEMPTS - (d.attempts + 1);
    throw new functions.https.HttpsError("unauthenticated", `الرمز غير صحيح. المتبقي: ${left}`);
  }

  await docRef.delete();
  return { success: true, verified: true };
});

exports.cleanupExpiredOtps = functions.pubsub.schedule("every 60 minutes").onRun(async () => {
  const db = admin.firestore();
  const snap = await db.collection("otp_codes").where("expiresAt", "<", Date.now()).get();
  const batch = db.batch();
  snap.forEach(doc => batch.delete(doc.ref));
  await batch.commit();
  console.log(`تم حذف ${snap.size} رمز منتهي`);
  return null;
});
