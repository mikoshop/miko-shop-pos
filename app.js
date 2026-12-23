import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  getDocs,
  doc,
  updateDoc,
  runTransaction,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCqBQbm2BOUtq7B4leP7t_chX36xI8yIKU",
  authDomain: "miko-shop-c7be8.firebaseapp.com",
  projectId: "miko-shop-c7be8",
  storageBucket: "miko-shop-c7be8.firebasestorage.app",
  messagingSenderId: "635128140334",
  appId: "1:635128140334:web:c408b6b722eb3bf72205bf",
};

const ALLOWED_EMAIL = "mikoshopofficial@gmail.com";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

const DRAFT_KEY = "miko_pos_draft_v1";
const LANG_KEY = "miko_lang_v1";

let lang = localStorage.getItem(LANG_KEY) === "ru" ? "ru" : "az";
let products = [];
let cart = new Map(
  Object.entries(JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}")).map(([id, row]) => [
    String(id),
    row,
  ])
);
let currentUser = null;
let stream = null;
let scanTimer = null;
let unsubSales = null;
let lastScannedCode = "";
let deniedNotice = "";

const el = {
  user: document.getElementById("pos-user"),
  login: document.getElementById("login-btn"),
  lockLogin: document.getElementById("lock-login-btn"),
  logout: document.getElementById("logout-btn"),
  lockCard: document.getElementById("pos-lock"),
  lockMsg: document.getElementById("lock-msg"),
  appMain: document.getElementById("pos-app"),
  langToggle: document.getElementById("lang-toggle"),
  scanInput: document.getElementById("scan-input"),
  camBtn: document.getElementById("cam-btn"),
  camWrap: document.getElementById("cam-wrap"),
  video: document.getElementById("cam-video"),
  results: document.getElementById("product-results"),
  cartList: document.getElementById("cart-list"),
  cartTotal: document.getElementById("cart-total"),
  name: document.getElementById("customer-name"),
  phone: document.getElementById("customer-phone"),
  payment: document.getElementById("payment-method"),
  checkout: document.getElementById("checkout-btn"),
  clear: document.getElementById("clear-btn"),
  status: document.getElementById("pos-status"),
  salesLog: document.getElementById("sales-log"),
};

const fmtAZN = (n) => `₼${Number(n || 0).toFixed(2).replace(".", ",")}`;
const isAuthorized = (user) =>
  Boolean(
    user &&
      String(user.email || "").trim().toLowerCase() === ALLOWED_EMAIL &&
      user.emailVerified !== false
  );

function setStatus(msg, type = "") {
  el.status.textContent = msg;
  el.status.className = `status ${type}`.trim();
  el.status.classList.toggle("hidden", !msg);
}

function stopCamera() {
  if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
  }
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  el.camWrap.classList.add("hidden");
}

function saveDraft() {
  localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.fromEntries(cart.entries())));
}

function getPrice(p) {
  if (typeof p.price === "number" && !Number.isNaN(p.price)) return p.price;
  const m = String(p.priceText || "").replace(",", ".").match(/[\d.]+/);
  return m ? Number(m[0]) : 0;
}

function addToCart(p) {
  const key = String(p.docId || p.id);
  const existing = cart.get(key);
  const nextQty = (existing?.qty || 0) + 1;
  if (typeof p.stock === "number" && nextQty > p.stock) {
    setStatus(`Stokda kifayət qədər yoxdur (${p.stock}).`, "err");
    return;
  }
  cart.set(key, {
    docId: p.docId,
    id: p.id,
    name: p.name,
    price: getPrice(p),
    stock: typeof p.stock === "number" ? p.stock : null,
    qty: nextQty,
  });
  saveDraft();
  renderCart();
  setStatus("");
}

async function assignBarcode(p) {
  if (!isAuthorized(currentUser)) return;
  const typed = el.scanInput.value.trim();
  const suggestion = typed || lastScannedCode || p.barcode || "";
  const code = window.prompt(`"${p.name}" üçün ştrix-kod daxil edin:`, suggestion);
  if (code == null) return;
  const clean = code.trim();
  if (!clean) return;

  try {
    await updateDoc(doc(db, "products", p.docId), { barcode: clean });
    p.barcode = clean;
    renderProducts();
    setStatus(`Barkod yadda saxlandı: ${p.name} → ${clean}`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
}

function renderProducts() {
  const q = el.scanInput.value.trim().toLowerCase();
  const matches = products.filter((p) => {
    if (!q) return true;
    const codes = [p.barcode, p.sku, String(p.id)].filter(Boolean).join(" ").toLowerCase();
    return (p.name || "").toLowerCase().includes(q) || codes.includes(q);
  });

  el.results.innerHTML = "";
  for (const p of matches.slice(0, 30)) {
    const row = document.createElement("div");
    row.className = "prod-row";

    const parts = [fmtAZN(getPrice(p))];
    if (typeof p.stock === "number") parts.push(`Stok: ${p.stock}`);
    if (p.barcode) parts.push(`Barkod: ${p.barcode}`);

    row.innerHTML = `<div><strong>${p.name}</strong><div class="muted">${parts.join(" · ")}</div></div>`;

    const actions = document.createElement("div");
    actions.className = "row";

    const bindBtn = document.createElement("button");
    bindBtn.type = "button";
    bindBtn.textContent = p.barcode ? "Barkod" : "Barkod yaz";
    bindBtn.addEventListener("click", () => assignBarcode(p));

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-soft";
    addBtn.textContent = "+";
    addBtn.disabled = typeof p.stock === "number" && p.stock <= 0;
    addBtn.addEventListener("click", () => addToCart(p));

    actions.append(bindBtn, addBtn);
    row.appendChild(actions);
    el.results.appendChild(row);
  }
}

function renderCart() {
  const items = [...cart.values()];
  el.cartList.innerHTML = "";
  let total = 0;

  for (const item of items) {
    total += item.price * item.qty;
    const row = document.createElement("div");
    row.className = "cart-row";
    row.innerHTML = `<div><strong>${item.name}</strong><div class="muted">${fmtAZN(item.price)}</div></div>`;

    const box = document.createElement("div");
    box.className = "qty-box";
    const minus = document.createElement("button");
    minus.type = "button";
    minus.textContent = "−";
    minus.onclick = () => {
      if (item.qty <= 1) cart.delete(String(item.docId || item.id));
      else item.qty -= 1;
      saveDraft();
      renderCart();
    };
    const val = document.createElement("span");
    val.textContent = String(item.qty);
    const plus = document.createElement("button");
    plus.type = "button";
    plus.textContent = "+";
    plus.onclick = () => addToCart(item);
    box.append(minus, val, plus);
    row.appendChild(box);
    el.cartList.appendChild(row);
  }

  el.cartTotal.textContent = fmtAZN(total);
  el.checkout.disabled = !isAuthorized(currentUser) || items.length === 0;
}

async function loadProducts() {
  if (!isAuthorized(currentUser)) return;
  const snap = await getDocs(collection(db, "products"));
  products = snap.docs.map((d) => ({ docId: d.id, ...d.data() }));
  products.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
  renderProducts();
}

async function toggleCamera() {
  if (stream) {
    stopCamera();
    return;
  }

  if (!("BarcodeDetector" in window)) {
    setStatus("Bu brauzerdə kamera skaneri dəstəklənmir; ştrix-kodu yazın.", "err");
    return;
  }

  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "environment" },
  });
  el.video.srcObject = stream;
  await el.video.play();
  el.camWrap.classList.remove("hidden");

  const detector = new BarcodeDetector({
    formats: ["ean_13", "ean_8", "code_128", "upc_a", "upc_e", "qr_code"],
  });

  scanTimer = setInterval(async () => {
    try {
      const codes = await detector.detect(el.video);
      const raw = codes[0]?.rawValue?.trim();
      if (!raw) return;
      lastScannedCode = raw;
      const hit = products.find(
        (p) => String(p.barcode || p.sku || p.id).trim() === raw
      );
      if (hit) {
        addToCart(hit);
        setStatus(`Əlavə edildi: ${hit.name}`, "ok");
      } else {
        el.scanInput.value = raw;
        renderProducts();
        setStatus(`Barkod tapılmadı (${raw}). Məhsulda "Barkod yaz" basın.`, "err");
      }
    } catch (_) {}
  }, 450);
}

el.scanInput.addEventListener("input", renderProducts);
el.scanInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const code = el.scanInput.value.trim().toLowerCase();
  const exact = products.find(
    (p) =>
      String(p.barcode || "").toLowerCase() === code ||
      String(p.sku || "").toLowerCase() === code
  );
  if (exact) {
    addToCart(exact);
    el.scanInput.value = "";
    renderProducts();
  }
});

el.camBtn.addEventListener("click", () => toggleCamera().catch((err) => setStatus(err.message, "err")));
el.clear.addEventListener("click", () => {
  cart.clear();
  saveDraft();
  renderCart();
});
el.langToggle.addEventListener("click", () => {
  lang = lang === "az" ? "ru" : "az";
  localStorage.setItem(LANG_KEY, lang);
  setStatus(lang === "ru" ? "Язык: RU" : "Dil: AZ", "ok");
});

const triggerLogin = () => signInWithPopup(auth, provider).catch((err) => {
  deniedNotice = err.message;
  el.lockMsg.textContent = deniedNotice;
});

el.login.addEventListener("click", triggerLogin);
el.lockLogin.addEventListener("click", triggerLogin);
el.logout.addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  if (unsubSales) {
    unsubSales();
    unsubSales = null;
  }

  if (user && !isAuthorized(user)) {
    currentUser = null;
    stopCamera();
    el.salesLog.innerHTML = "";
    el.results.innerHTML = "";
    deniedNotice = `Giriş qadağandır (${user.email}). Yalnız ${ALLOWED_EMAIL} POS-u görə bilər.`;
    el.user.textContent = "Giriş qadağandır";
    el.lockMsg.textContent = deniedNotice;
    el.lockCard.classList.remove("hidden");
    el.appMain.classList.add("hidden");
    el.login.classList.remove("hidden");
    el.logout.classList.add("hidden");
    await signOut(auth);
    return;
  }

  currentUser = user;
  const ok = isAuthorized(user);

  if (!ok) {
    stopCamera();
    el.salesLog.innerHTML = "";
    el.results.innerHTML = "";
    el.user.textContent = "Giriş edilməyib";
    el.lockMsg.textContent =
      deniedNotice || `Bu səhifə yalnız ${ALLOWED_EMAIL} hesabı üçündür.`;
    el.lockCard.classList.remove("hidden");
    el.appMain.classList.add("hidden");
    el.login.classList.remove("hidden");
    el.logout.classList.add("hidden");
    renderCart();
    return;
  }

  deniedNotice = "";
  el.user.textContent = user.email;
  el.lockCard.classList.add("hidden");
  el.appMain.classList.remove("hidden");
  el.login.classList.add("hidden");
  el.logout.classList.remove("hidden");
  renderCart();
  await loadProducts();

  const q = query(
    collection(db, "orders"),
    where("channel", "==", "pos"),
    orderBy("createdAt", "desc"),
    limit(20)
  );
  unsubSales = onSnapshot(q, (snap) => {
    el.salesLog.innerHTML = "";
    snap.forEach((d) => {
      const o = d.data();
      const row = document.createElement("div");
      row.className = "sale-row";
      row.innerHTML = `<div><strong>${o.productName}</strong><div class="muted">${o.paymentMethod || "cash"} · ${o.customerName || ""}</div></div><strong>${fmtAZN(o.totalPrice)}</strong>`;
      el.salesLog.appendChild(row);
    });
  });
});

el.checkout.addEventListener("click", async () => {
  const items = [...cart.values()];
  if (!isAuthorized(currentUser) || !items.length) return;
  el.checkout.disabled = true;
  setStatus("Satış qeydə alınır...", "");

  try {
    await runTransaction(db, async (tx) => {
      const productSnaps = [];
      for (const item of items) {
        if (!item.docId) continue;
        const pRef = doc(db, "products", item.docId);
        const snap = await tx.get(pRef);
        productSnaps.push({ item, pRef, snap });
      }

      for (const { item, snap } of productSnaps) {
        if (!snap.exists()) continue;
        const data = snap.data();
        if (typeof data.stock === "number" && data.stock < item.qty) {
          throw new Error(`"${item.name}" üçün stok kifayət deyil (${data.stock}).`);
        }
      }

      for (const { item, pRef, snap } of productSnaps) {
        if (!snap.exists()) continue;
        const data = snap.data();
        if (typeof data.stock === "number") {
          const nextStock = data.stock - item.qty;
          tx.update(pRef, {
            stock: nextStock,
            available: nextStock > 0,
          });
        }
      }

      const totalPrice = items.reduce((sum, x) => sum + x.price * x.qty, 0);
      const orderRef = doc(collection(db, "orders"));
      tx.set(orderRef, {
        userId: currentUser.uid,
        userEmail: currentUser.email,
        channel: "pos",
        customerName: el.name.value.trim(),
        phone: el.phone.value.trim(),
        paymentMethod: el.payment.value,
        productName: items.map((x) => `${x.name} (×${x.qty})`).join(", "),
        items,
        quantity: items.reduce((sum, x) => sum + x.qty, 0),
        totalPrice,
        status: "Completed",
        createdAt: serverTimestamp(),
      });
    });

    cart.clear();
    saveDraft();
    el.name.value = "";
    el.phone.value = "";
    renderCart();
    await loadProducts();
    setStatus("Satış yadda saxlandı və stok yeniləndi.", "ok");
  } catch (err) {
    setStatus(err.message, "err");
  } finally {
    el.checkout.disabled = false;
  }
});

renderCart();
