import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
    getAuth,
    signInAnonymously,
    onAuthStateChanged,
    setPersistence,
    browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
    getFirestore,
    collection,
    doc,
    getDoc,
    addDoc,
    onSnapshot,
    query,
    orderBy,
    limit,
    serverTimestamp,
    Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAerZYYs0mbIsrsCKCaspDaHiWTlDVWRMA",
    authDomain: "enigma-442cf.firebaseapp.com",
    projectId: "enigma-442cf",
    storageBucket: "enigma-442cf.firebasestorage.app",
    messagingSenderId: "537067436889",
    appId: "1:537067436889:web:bb3d3ca6ea30cb9d9c2a48"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const MESSAGES_COLLECTION = "conversations/main/messages";
const CONFIG_DOC = "config/chat";
const MESSAGE_LIMIT = 200;
const STORAGE_KEY = "enigma_session";

/* ============ DOM ============ */
const $ = (id) => document.getElementById(id);

const screens = {
    loading: $("loading-screen"),
    access: $("access-screen"),
    chat: $("chat-screen")
};

const accessForm = $("access-form");
const accessInput = $("access-code");
const accessBtn = $("access-btn");
const accessError = $("access-error");

const chatTitle = $("chat-title");
const statusEl = $("connection-status");
const statusText = $("status-text");
const messagesContainer = $("messages-container");
const messagesList = $("messages-list");
const emptyState = $("empty-state");
const loadError = $("load-error");
const retryBtn = $("retry-btn");

const messageForm = $("message-form");
const messageInput = $("message-input");
const sendBtn = $("send-btn");

/* ============ State ============ */
let currentUser = null;
let unsubscribeMessages = null;
let renderedIds = new Set();
let isSending = false;
let isInitialLoad = true;

/* ============ Screen Management ============ */
function showScreen(name) {
    Object.entries(screens).forEach(([key, el]) => {
        const active = key === name;
        el.classList.toggle("active", active);
        el.setAttribute("aria-hidden", active ? "false" : "true");
    });
}

/* ============ Session ============ */
function saveSession(uid, code) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            uid,
            code,
            savedAt: Date.now()
        }));
    } catch (_) {}
}

function loadSession() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || !data.uid || !data.code) return null;
        return data;
    } catch (_) {
        return null;
    }
}

function clearSession() {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
}

/* ============ Access Flow ============ */
async function verifyCode(code) {
    const trimmed = (code || "").trim();
    if (!trimmed) {
        throw new Error("أدخل رمز الوصول");
    }
    if (trimmed.length < 4) {
        throw new Error("الرمز غير صالح");
    }

    // Phase 1: رمز الوصول يُخزّن مبدئياً في config/access للمرحلة الثانية.
    // حالياً نتحقق أن المستخدم سيُسجّل دخول مجهول بنجاح.
    // في Phase 2 سيتم استبدال هذا بنداء Cloud Function للتحقق الحقيقي.
    return true;
}

async function handleAccessSubmit(e) {
    e.preventDefault();
    accessError.textContent = "";

    const code = accessInput.value.trim();

    accessBtn.classList.add("loading");
    accessBtn.disabled = true;

    try {
        await verifyCode(code);

        // تسجيل دخول مجهول إن لم يكن المستخدم مسجلاً
        if (!auth.currentUser) {
            await signInAnonymously(auth);
        }

        const uid = auth.currentUser.uid;
        saveSession(uid, code);

        await enterChat();
    } catch (err) {
        accessBtn.classList.remove("loading");
        accessBtn.disabled = false;
        accessError.textContent = err.message || "تعذّر الدخول";
    }
}

/* ============ Enter Chat ============ */
async function enterChat() {
    showScreen("chat");
    await loadChatTitle();
    subscribeToMessages();
}

/* ============ Chat Title ============ */
async function loadChatTitle() {
    try {
        const ref = doc(db, CONFIG_DOC);
        const snap = await getDoc(ref);
        if (snap.exists() && snap.data().title) {
            chatTitle.textContent = snap.data().title;
        } else {
            chatTitle.textContent = "المحادثة";
        }
    } catch (_) {
        chatTitle.textContent = "المحادثة";
    }
}

/* ============ Messages Subscription ============ */
function subscribeToMessages() {
    if (unsubscribeMessages) {
        unsubscribeMessages();
        unsubscribeMessages = null;
    }

    if (isInitialLoad) {
        emptyState.hidden = true;
        loadError.hidden = true;
    }

    const q = query(
        collection(db, MESSAGES_COLLECTION),
        orderBy("timestamp", "asc"),
        limit(MESSAGE_LIMIT)
    );

    unsubscribeMessages = onSnapshot(
        q,
        { includeMetadataChanges: false },
        (snapshot) => {
            updateConnectionStatus(true);
            loadError.hidden = true;

            snapshot.docChanges().forEach((change) => {
                if (change.type === "added") {
                    renderMessage(change.doc, true);
                } else if (change.type === "removed") {
                    removeMessage(change.doc.id);
                }
            });

            if (isInitialLoad) {
                isInitialLoad = false;
                toggleEmptyState();
                scrollToBottom(false);
            }
        },
        (error) => {
            console.error("messages listener error:", error);
            updateConnectionStatus(false);
            if (isInitialLoad) {
                loadError.hidden = false;
            }
        }
    );
}

/* ============ Render ============ */
function renderMessage(docSnap, animate) {
    if (renderedIds.has(docSnap.id)) return;
    renderedIds.add(docSnap.id);

    const data = docSnap.data();
    const isSent = currentUser && data.senderId === currentUser.uid;

    const wrapper = document.createElement("div");
    wrapper.className = "message " + (isSent ? "sent" : "received");
    wrapper.dataset.id = docSnap.id;
    if (!animate) {
        wrapper.style.animation = "none";
        wrapper.style.opacity = "1";
    }

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";

    const textNode = document.createElement("span");
    textNode.textContent = data.text || "";
    bubble.appendChild(textNode);

    const time = document.createElement("span");
    time.className = "message-time";
    time.textContent = formatTime(data.timestamp);
    bubble.appendChild(time);

    wrapper.appendChild(bubble);
    messagesList.appendChild(wrapper);

    if (animate) {
        const nearBottom = isNearBottom();
        if (nearBottom || isSent) {
            requestAnimationFrame(() => scrollToBottom(true));
        }
    }
}

function removeMessage(id) {
    const el = messagesList.querySelector(`.message[data-id="${CSS.escape(id)}"]`);
    if (!el) return;

    el.style.transition = "opacity 200ms ease, transform 200ms ease, max-height 200ms ease, margin 200ms ease, padding 200ms ease";
    el.style.maxHeight = el.offsetHeight + "px";
    el.style.overflow = "hidden";

    requestAnimationFrame(() => {
        el.style.opacity = "0";
        el.style.transform = "scale(0.95)";
        el.style.maxHeight = "0px";
        el.style.marginTop = "0px";
        el.style.marginBottom = "0px";
        el.style.padding = "0px";
    });

    setTimeout(() => {
        el.remove();
        renderedIds.delete(id);
        toggleEmptyState();
    }, 220);
}

function toggleEmptyState() {
    const hasMessages = messagesList.children.length > 0;
    emptyState.hidden = hasMessages;
}

function formatTime(ts) {
    if (!ts) return "";
    let date;
    if (ts instanceof Timestamp) {
        date = ts.toDate();
    } else if (typeof ts === "number") {
        date = new Date(ts);
    } else if (ts && typeof ts.toDate === "function") {
        date = ts.toDate();
    } else {
        return "";
    }
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
}

/* ============ Scrolling ============ */
function isNearBottom() {
    const c = messagesContainer;
    return c.scrollHeight - c.scrollTop - c.clientHeight < 120;
}

function scrollToBottom(smooth) {
    const c = messagesContainer;
    if (smooth) {
        c.scrollTo({ top: c.scrollHeight, behavior: "smooth" });
    } else {
        c.scrollTop = c.scrollHeight;
    }
}

/* ============ Connection ============ */
function updateConnectionStatus(connected) {
    statusEl.classList.toggle("connected", connected);
    statusEl.classList.toggle("disconnected", !connected);
    statusText.textContent = connected ? "متصل" : "غير متصل";
}

/* ============ Send Message ============ */
async function handleSend(e) {
    if (e) e.preventDefault();
    if (isSending) return;

    const text = messageInput.value.trim();
    if (!text) return;
    if (!currentUser) return;
    if (text.length > 2000) return;

    isSending = true;
    sendBtn.disabled = true;

    // Clear input immediately for responsiveness
    messageInput.value = "";

    try {
        await addDoc(collection(db, MESSAGES_COLLECTION), {
            text,
            senderId: currentUser.uid,
            timestamp: serverTimestamp()
        });
        scrollToBottom(true);
    } catch (err) {
        console.error("send error:", err);
        // restore text so user can retry
        messageInput.value = text;
        updateConnectionStatus(false);
    } finally {
        isSending = false;
        updateSendButtonState();
        messageInput.focus();
    }
}

/* ============ Send Button State ============ */
function updateSendButtonState() {
    const hasText = messageInput.value.trim().length > 0;
    sendBtn.disabled = !hasText || isSending || !currentUser;
}

/* ============ Events ============ */
accessForm.addEventListener("submit", handleAccessSubmit);
accessInput.addEventListener("input", () => {
    accessError.textContent = "";
});

messageForm.addEventListener("submit", handleSend);

messageInput.addEventListener("input", () => {
    updateSendButtonState();
});

messageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!sendBtn.disabled) {
            handleSend();
        }
    }
});

retryBtn.addEventListener("click", () => {
    loadError.hidden = true;
    isInitialLoad = true;
    subscribeToMessages();
});

/* ============ Auth Init ============ */
async function init() {
    try {
        await setPersistence(auth, browserLocalPersistence);
    } catch (_) {}

    onAuthStateChanged(auth, async (user) => {
        if (user) {
            currentUser = user;
            // إذا كان هناك جلسة محفوظة، ادخل مباشرة
            const session = loadSession();
            if (session && session.uid === user.uid) {
                await enterChat();
            } else {
                // مستخدم مجهول موجود بدون جلسة محفوظة — أظهر شاشة الوصول
                showScreen("access");
            }
        } else {
            currentUser = null;
            const session = loadSession();
            if (session) {
                // محاولة استئناف الجلسة عبر anonymous sign-in
                try {
                    await signInAnonymously(auth);
                    // onAuthStateChanged سيُستدعى مرة أخرى
                    return;
                } catch (_) {
                    clearSession();
                }
            }
            showScreen("access");
        }
    });

    // fallback: إذا لم يحدث شيء خلال 3 ثوانٍ أظهر شاشة الوصول
    setTimeout(() => {
        if (screens.loading.classList.contains("active")) {
            showScreen("access");
        }
    }, 3000);
}

init();
