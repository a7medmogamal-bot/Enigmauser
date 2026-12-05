const functions = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
const cors = require("cors")({ origin: true });

admin.initializeApp();
const db = admin.firestore();

/* ============ Helpers ============ */
function hashCode(code) {
    return crypto.createHash("sha256").update(code + "::enigma::v1").digest("hex");
}

function hashCodeAndDevice(code, deviceId) {
    return crypto.createHash("sha256").update(code + "::" + deviceId).digest("hex");
}

/* ============ الدخول برمز الوصول ============ */
exports.loginWithCode = functions.onRequest(
    { region: "us-central1", cors: true },
    async (req, res) => {
        return cors(req, res, async () => {
            if (req.method !== "POST") {
                return res.status(405).json({ ok: false, error: "method_not_allowed" });
            }

            try {
                const { code, deviceId } = req.body || {};

                if (!code || typeof code !== "string" || code.length < 6 || code.length > 64) {
                    return res.status(400).json({ ok: false, error: "invalid_code_format" });
                }
                if (!deviceId || typeof deviceId !== "string" || deviceId.length < 8 || deviceId.length > 128) {
                    return res.status(400).json({ ok: false, error: "invalid_device" });
                }

                const codeHash = hashCode(code.trim());
                const codeRef = db.collection("accessCodes").doc(codeHash);
                const codeSnap = await codeRef.get();

                if (!codeSnap.exists) {
                    return res.status(401).json({ ok: false, error: "invalid_code" });
                }

                const codeData = codeSnap.data();

                if (codeData.revoked === true) {
                    return res.status(403).json({ ok: false, error: "revoked" });
                }
                if (codeData.banned === true) {
                    return res.status(403).json({ ok: false, error: "banned" });
                }

                const boundDeviceHash = codeData.boundDeviceHash || null;
                const thisDeviceHash = hashCodeAndDevice(code.trim(), deviceId);

                if (boundDeviceHash && boundDeviceHash !== thisDeviceHash) {
                    // جهاز مختلف → رفض
                    await db.collection("ownerLogs").add({
                        action: "device_mismatch",
                        codeHash,
                        timestamp: admin.firestore.FieldValue.serverTimestamp(),
                        result: "denied"
                    });
                    return res.status(403).json({ ok: false, error: "device_mismatch" });
                }

                // ربط الجهاز إن لم يكن مربوطاً
                if (!boundDeviceHash) {
                    await codeRef.update({
                        boundDeviceHash: thisDeviceHash,
                        boundAt: admin.firestore.FieldValue.serverTimestamp()
                    });
                }

                // إنشاء/تحديث مستخدم
                const uid = "u_" + codeHash.substring(0, 24);
                const userRef = db.collection("users").doc(uid);
                const userSnap = await userRef.get();

                if (!userSnap.exists) {
                    await userRef.set({
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        banned: false,
                        codeHash
                    });
                }

                // تحديث الجلسة
                await db.collection("sessions").doc(uid).set({
                    deviceId,
                    deviceHash: thisDeviceHash,
                    lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
                    active: true
                });

                // Custom Token
                const customToken = await admin.auth().createCustomToken(uid);

                await db.collection("ownerLogs").add({
                    action: "login_success",
                    uid,
                    deviceHash: thisDeviceHash.substring(0, 16),
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    result: "ok"
                });

                return res.status(200).json({ ok: true, token: customToken, uid });
            } catch (err) {
                logger.error("loginWithCode error", err);
                return res.status(500).json({ ok: false, error: "server_error" });
            }
        });
    }
);

/* ============ إبطال الجلسة (للمالك لاحقاً) ============ */
exports.resetSession = functions.onRequest(
    { region: "us-central1", cors: true },
    async (req, res) => {
        return cors(req, res, async () => {
            try {
                const authHeader = req.headers.authorization || "";
                const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
                if (!idToken) return res.status(401).json({ ok: false });

                const decoded = await admin.auth().verifyIdToken(idToken);
                const ownerEmail = decoded.email;
                const allowed = ["OWNER_EMAIL_HERE"]; // ← ضع بريد المالك
                if (!ownerEmail || !allowed.includes(ownerEmail)) {
                    return res.status(403).json({ ok: false });
                }

                const { uid } = req.body || {};
                if (!uid) return res.status(400).json({ ok: false });

                await db.collection("sessions").doc(uid).update({ active: false });
                await admin.auth().revokeRefreshTokens(uid);

                await db.collection("ownerLogs").add({
                    action: "session_reset",
                    targetUid: uid,
                    by: ownerEmail,
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    result: "ok"
                });

                return res.json({ ok: true });
            } catch (err) {
                logger.error("resetSession error", err);
                return res.status(500).json({ ok: false });
            }
        });
    }
);

/* ============ إنشاء رمز وصول (للمالك) ============ */
exports.createAccessCode = functions.onRequest(
    { region: "us-central1", cors: true },
    async (req, res) => {
        return cors(req, res, async () => {
            try {
                const authHeader = req.headers.authorization || "";
                const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
                if (!idToken) return res.status(401).json({ ok: false });

                const decoded = await admin.auth().verifyIdToken(idToken);
                const ownerEmail = decoded.email;
                const allowed = ["OWNER_EMAIL_HERE"];
                if (!ownerEmail || !allowed.includes(ownerEmail)) {
                    return res.status(403).json({ ok: false });
                }

                const { code } = req.body || {};
                if (!code || typeof code !== "string" || code.length < 6) {
                    return res.status(400).json({ ok: false, error: "invalid_code" });
                }

                const codeHash = hashCode(code.trim());
                const exists = await db.collection("accessCodes").doc(codeHash).get();
                if (exists.exists) {
                    return res.status(409).json({ ok: false, error: "already_exists" });
                }

                await db.collection("accessCodes").doc(codeHash).set({
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    createdBy: ownerEmail,
                    boundDeviceHash: null,
                    revoked: false,
                    banned: false
                });

                await db.collection("ownerLogs").add({
                    action: "create_code",
                    codeHash,
                    by: ownerEmail,
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    result: "ok"
                });

                return res.json({ ok: true, codeHash });
            } catch (err) {
                logger.error("createAccessCode error", err);
                return res.status(500).json({ ok: false });
            }
        });
    }
);
