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
  setDoc,
  updateDoc,
  runTransaction,
  writeBatch,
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
const DRAFT_KEY = "miko_pos_draft_v2";
const PROFILES_KEY = "miko_pos_profile_hashes_v1";
const ACTIVE_PROFILE_KEY = "miko_pos_active_profile_v1";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

let products = [];
let salesCache = [];
let cart = new Map(
  Object.entries(JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}")).map(([id, row]) => [
    String(id),
    row,
  ])
);
let currentUser = null;
let activeProfile = null; // "admin" | "mikoshop" | "cashier"
let html5Qr = null;
let cameraRunning = false;
let unsubSales = null;
let lastScannedCode = "";
let lastScanAt = 0;
let deniedNotice = "";
let activeReceiptText = "";

const el = {
  user: document.getElementById("pos-user"),
  switchProfileBtn: document.getElementById("switch-profile-btn"),
  profilePinsBtn: document.getElementById("profile-pins-btn"),
  login: document.getElementById("login-btn"),
  lockLogin: document.getElementById("lock-login-btn"),
  logout: document.getElementById("logout-btn"),
  lockCard: document.getElementById("pos-lock"),
  lockMsg: document.getElementById("lock-msg"),
  profilePicker: document.getElementById("profile-picker"),
  appMain: document.getElementById("pos-app"),
  scanInput: document.getElementById("scan-input"),
  camBtn: document.getElementById("cam-btn"),
  photoScanInput: document.getElementById("photo-scan-input"),
  camWrap: document.getElementById("cam-wrap"),
  results: document.getElementById("product-results"),
  cartList: document.getElementById("cart-list"),
  cartTotal: document.getElementById("cart-total"),
  cartMeta: document.getElementById("cart-meta"),
  name: document.getElementById("customer-name"),
  phone: document.getElementById("customer-phone"),
  payment: document.getElementById("payment-method"),
  checkout: document.getElementById("checkout-btn"),
  clear: document.getElementById("clear-btn"),
  status: document.getElementById("pos-status"),
  salesLog: document.getElementById("sales-log"),
  // Stock-in
  siSearch: document.getElementById("si-search"),
  siProduct: document.getElementById("si-product"),
  siQty: document.getElementById("si-qty"),
  siCost: document.getElementById("si-cost"),
  siPrice: document.getElementById("si-price"),
  siSaveBtn: document.getElementById("si-save-btn"),
  siStatus: document.getElementById("si-status"),
  // Inventory
  invSearch: document.getElementById("inv-search"),
  invLowOnly: document.getElementById("inv-low-only"),
  invTbody: document.getElementById("inv-tbody"),
  invKpiTypes: document.getElementById("inv-kpi-types"),
  invKpiUnits: document.getElementById("inv-kpi-units"),
  invKpiCost: document.getElementById("inv-kpi-cost"),
  invKpiRetail: document.getElementById("inv-kpi-retail"),
  // Report
  repDate: document.getElementById("rep-date"),
  repCount: document.getElementById("rep-count"),
  repRev: document.getElementById("rep-rev"),
  repCost: document.getElementById("rep-cost"),
  repProfit: document.getElementById("rep-profit"),
  repList: document.getElementById("rep-list"),
  // Receipt modal
  rcpModal: document.getElementById("receipt-modal"),
  rcpText: document.getElementById("receipt-text"),
  rcpCopy: document.getElementById("rcp-copy"),
  rcpPrint: document.getElementById("rcp-print"),
  rcpShare: document.getElementById("rcp-share"),
  rcpClose: document.getElementById("rcp-close"),
  // Pins modal
  pinsModal: document.getElementById("pins-modal"),
  pinAdminInput: document.getElementById("pin-admin-input"),
  pinMikoInput: document.getElementById("pin-miko-input"),
  pinsSaveBtn: document.getElementById("pins-save-btn"),
  pinsCloseBtn: document.getElementById("pins-close-btn"),
};

const fmtAZN = (n) => `₼${Number(n || 0).toFixed(2).replace(".", ",")}`;
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
el.repDate.value = todayISO();

const isAuthorized = (user) =>
  Boolean(
    user &&
      String(user.email || "").trim().toLowerCase() === ALLOWED_EMAIL &&
      user.emailVerified !== false
  );

// Profile PIN helpers (SHA-256 UI lock; default 1234 on first run)
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getProfileHashes() {
  try {
    return JSON.parse(localStorage.getItem(PROFILES_KEY) || "{}");
  } catch (_) {
    return {};
  }
}

async function ensureDefaultPins() {
  const hashes = getProfileHashes();
  if (!hashes.admin) hashes.admin = await sha256("1234");
  if (!hashes.mikoshop) hashes.mikoshop = await sha256("1234");
  localStorage.setItem(PROFILES_KEY, JSON.stringify(hashes));
  return hashes;
}

function profileLabel(p) {
  if (p === "admin") return "Admin";
  if (p === "mikoshop") return "Miko Shop";
  if (p === "cashier") return "Cashier";
  return "";
}

function applyProfilePermissions() {
  const isAdmin = activeProfile === "admin";
  const canOps = activeProfile === "admin" || activeProfile === "mikoshop";

  document.querySelectorAll('[data-tab-role="ops"]').forEach((btn) => {
    btn.classList.toggle("hidden", !canOps);
  });
  document.querySelectorAll("[data-admin-only]").forEach((node) => {
    node.classList.toggle("hidden", !isAdmin);
  });
  el.profilePinsBtn.classList.toggle("hidden", !isAdmin);
  el.switchProfileBtn.classList.toggle("hidden", !activeProfile);

  if (!canOps) {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === "pos"));
    ["stockin", "inventory", "report"].forEach((t) =>
      document.getElementById(`tab-${t}`).classList.add("hidden")
    );
    document.getElementById("tab-pos").classList.remove("hidden");
  }
}

async function selectProfile(profile) {
  if (!isAuthorized(currentUser)) return;
  if (profile === "admin" || profile === "mikoshop") {
    const hashes = await ensureDefaultPins();
    const entered = window.prompt(`${profileLabel(profile)} profili üçün parol/PIN daxil edin (ilk dəfə: 1234):`);
    if (entered == null) return;
    if ((await sha256(entered)) !== hashes[profile]) {
      window.alert("Parol yanlışdır.");
      return;
    }
  }
  activeProfile = profile;
  sessionStorage.setItem(ACTIVE_PROFILE_KEY, profile);
  el.user.textContent = `${currentUser.email} · ${profileLabel(profile)}`;
  el.profilePicker.classList.add("hidden");
  el.appMain.classList.remove("hidden");
  applyProfilePermissions();
  renderProducts();
  renderCart();
}

document.querySelectorAll(".profile-card").forEach((btn) => {
  btn.addEventListener("click", () => selectProfile(btn.dataset.profile));
});

el.switchProfileBtn.addEventListener("click", async () => {
  await stopCamera();
  activeProfile = null;
  sessionStorage.removeItem(ACTIVE_PROFILE_KEY);
  el.appMain.classList.add("hidden");
  el.switchProfileBtn.classList.add("hidden");
  el.profilePinsBtn.classList.add("hidden");
  el.profilePicker.classList.remove("hidden");
});

el.profilePinsBtn.addEventListener("click", () => {
  if (activeProfile !== "admin") return;
  el.pinAdminInput.value = "";
  el.pinMikoInput.value = "";
  el.pinsModal.classList.remove("hidden");
});
el.pinsCloseBtn.addEventListener("click", () => el.pinsModal.classList.add("hidden"));
el.pinsSaveBtn.addEventListener("click", async () => {
  if (activeProfile !== "admin") return;
  const hashes = await ensureDefaultPins();
  if (el.pinAdminInput.value.trim()) hashes.admin = await sha256(el.pinAdminInput.value.trim());
  if (el.pinMikoInput.value.trim()) hashes.mikoshop = await sha256(el.pinMikoInput.value.trim());
  localStorage.setItem(PROFILES_KEY, JSON.stringify(hashes));
  el.pinsModal.classList.add("hidden");
  setStatus(el.status, "Profil parolları yeniləndi.", "ok");
});

function setStatus(node, msg, type = "") {
  node.textContent = msg;
  node.className = `status ${type}`.trim();
  node.classList.toggle("hidden", !msg);
}

function getPrice(p) {
  if (typeof p.price === "number" && !Number.isNaN(p.price)) return p.price;
  const m = String(p.priceText || "").replace(",", ".").match(/[\d.]+/);
  return m ? Number(m[0]) : 0;
}

function getCost(p) {
  return typeof p.costPrice === "number" && !Number.isNaN(p.costPrice) ? p.costPrice : 0;
}

function matchesCode(p, code) {
  const needle = String(code || "").trim().toLowerCase();
  if (!needle) return false;
  const barTokens = String(p.barcode || "").toLowerCase().split(/\s+/).filter(Boolean);
  return (
    barTokens.includes(needle) ||
    String(p.sku || "").trim().toLowerCase() === needle ||
    String(p.id || "").trim().toLowerCase() === needle
  );
}

function lineTotals(item) {
  const gross = Number(item.price || 0) * Number(item.qty || 0);
  const val = Math.max(0, Number(item.discountVal || 0));
  const disc =
    item.discountType === "percent" ? (gross * Math.min(100, val)) / 100 : Math.min(gross, val);
  const net = Math.max(0, gross - disc);
  const cost = Number(item.costPrice || 0) * Number(item.qty || 0);
  return { gross, disc, net, cost, profit: net - cost };
}

async function stopCamera() {
  if (html5Qr && cameraRunning) {
    try {
      await html5Qr.stop();
      await html5Qr.clear();
    } catch (_) {}
  }
  cameraRunning = false;
  html5Qr = null;
  document.getElementById("cam-reader").innerHTML = "";
  el.camWrap.classList.add("hidden");
  el.camBtn.textContent = "Kamera";
}

function saveDraft() {
  localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.fromEntries(cart.entries())));
}

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    if (target !== "pos" && activeProfile === "cashier") return;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ["pos", "stockin", "inventory", "report"].forEach((t) => {
      document.getElementById(`tab-${t}`).classList.toggle("hidden", t !== target);
    });
    if (target === "inventory") renderInventory();
    if (target === "stockin") renderStockInOptions();
    if (target === "report") renderReport();
  });
});

function addToCart(p) {
  const key = String(p.docId || p.id);
  const existing = cart.get(key);
  const nextQty = (existing?.qty || 0) + 1;
  if (typeof p.stock === "number" && nextQty > p.stock) {
    setStatus(el.status, `Stokda kifayət qədər yoxdur (${p.stock}).`, "err");
    return;
  }
  cart.set(key, {
    docId: p.docId,
    id: p.id,
    name: p.name,
    price: getPrice(p),
    costPrice: getCost(p),
    stock: typeof p.stock === "number" ? p.stock : null,
    qty: nextQty,
    discountType: existing?.discountType || "azn",
    discountVal: existing?.discountVal || 0,
  });
  saveDraft();
  renderCart();
  setStatus(el.status, "");
}

async function assignBarcode(p) {
  if (!isAuthorized(currentUser) || activeProfile === "cashier") return;
  const typed = el.scanInput.value.trim();
  const code = window.prompt(
    `"${p.name}" üçün ştrix-kod daxil edin:`,
    typed || lastScannedCode || p.barcode || ""
  );
  if (code == null) return;
  const clean = code.trim();
  if (!clean) return;
  try {
    await updateDoc(doc(db, "products", p.docId), { barcode: clean });
    p.barcode = clean;
    renderProducts();
    setStatus(el.status, `Barkod yadda saxlandı: ${p.name} → ${clean}`, "ok");
  } catch (err) {
    setStatus(el.status, err.message, "err");
  }
}

async function editProductDetails(p) {
  if (!isAuthorized(currentUser) || activeProfile === "cashier") return;
  const isAdmin = activeProfile === "admin";
  let costPrice = getCost(p);
  if (isAdmin) {
    const costStr = window.prompt(`"${p.name}" — Alış qiyməti (₼):`, String(costPrice));
    if (costStr == null) return;
    costPrice = Math.max(0, Number(costStr.replace(",", ".")) || 0);
  }
  const priceStr = window.prompt(`"${p.name}" — Satış qiyməti (₼):`, String(getPrice(p)));
  if (priceStr == null) return;
  const stockStr = window.prompt(
    `"${p.name}" — Anbarda sayı:`,
    String(typeof p.stock === "number" ? p.stock : 0)
  );
  if (stockStr == null) return;

  const price = Math.max(0, Number(priceStr.replace(",", ".")) || 0);
  const stock = Math.max(0, Math.floor(Number(stockStr) || 0));

  try {
    const patch = { price, stock, available: stock > 0 };
    if (isAdmin) patch.costPrice = costPrice;
    await updateDoc(doc(db, "products", p.docId), patch);
    p.costPrice = costPrice;
    p.price = price;
    p.stock = stock;
    renderProducts();
    renderInventory();
    setStatus(el.status, `Yeniləndi: ${p.name}`, "ok");
  } catch (err) {
    setStatus(el.status, err.message, "err");
  }
}

async function promptCreateProductFromScan(rawCode) {
  if (!isAuthorized(currentUser) || activeProfile === "cashier") return;
  const wantsAdd = window.confirm(
    `"${rawCode}" barkodu tapılmadı. Yeni məhsul kimi əlavə edilsin? (mikoshop.org-da gizli qalacaq)`
  );
  if (!wantsAdd) return;

  const name = (window.prompt("Məhsulun adı:") || "").trim();
  if (!name) return;

  const priceStr = window.prompt("Satış qiyməti (₼):", "0");
  if (priceStr == null) return;
  const price = Math.max(0, Number(priceStr.replace(",", ".")) || 0);

  let costPrice = 0;
  if (activeProfile === "admin") {
    const costStr = window.prompt("Alış qiyməti (₼):", "0");
    if (costStr == null) return;
    costPrice = Math.max(0, Number(costStr.replace(",", ".")) || 0);
  }

  const stockStr = window.prompt("Anbarda sayı:", "1");
  if (stockStr == null) return;
  const stock = Math.max(0, Math.floor(Number(stockStr) || 0));

  const category = (window.prompt("Kateqoriya (istəyə bağlı):", "POS") || "POS").trim();
  const safeDocId = `pos_${rawCode.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}`;

  const payload = {
    id: safeDocId,
    name,
    barcode: rawCode,
    sku: rawCode,
    category,
    price,
    costPrice,
    stock,
    available: stock > 0,
    showOnStorefront: false,
    source: "pos_scan",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, "products", safeDocId), payload);
    const created = { docId: safeDocId, ...payload };
    products.push(created);
    renderProducts();
    if (stock > 0) addToCart(created);
    el.scanInput.value = "";
    setStatus(el.status, `Yeni POS məhsulu əlavə edildi: ${name} (vitrin: gizli)`, "ok");
  } catch (err) {
    setStatus(el.status, err.message, "err");
  }
}

function renderProducts() {
  const q = el.scanInput.value.trim().toLowerCase();
  const isAdmin = activeProfile === "admin";
  const canEdit = activeProfile !== "cashier";

  const matches = products.filter((p) => {
    if (!q) return true;
    const codes = [p.barcode, p.sku, String(p.id)].filter(Boolean).join(" ").toLowerCase();
    return (p.name || "").toLowerCase().includes(q) || codes.includes(q);
  });

  el.results.innerHTML = "";
  for (const p of matches.slice(0, 35)) {
    const row = document.createElement("div");
    row.className = "prod-row";

    const parts = [`Satış: ${fmtAZN(getPrice(p))}`];
    if (isAdmin) parts.push(`Alış: ${fmtAZN(getCost(p))}`);
    parts.push(`Qalıq: ${typeof p.stock === "number" ? p.stock : "—"}`);
    if (p.barcode) parts.push(`Barkod: ${p.barcode}`);

    row.innerHTML = `<div><strong>${p.name}</strong><div class="muted">${parts.join(" · ")}</div></div>`;

    const actions = document.createElement("div");
    actions.className = "row";

    if (canEdit) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-sm";
      editBtn.textContent = "Qiymət/Stok";
      editBtn.onclick = () => editProductDetails(p);

      const bindBtn = document.createElement("button");
      bindBtn.type = "button";
      bindBtn.className = "btn-sm";
      bindBtn.textContent = p.barcode ? "Barkod" : "+Barkod";
      bindBtn.onclick = () => assignBarcode(p);

      actions.append(editBtn, bindBtn);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-soft btn-sm";
    addBtn.textContent = "+";
    addBtn.disabled = typeof p.stock === "number" && p.stock <= 0;
    addBtn.onclick = () => addToCart(p);

    actions.append(addBtn);
    row.appendChild(actions);
    el.results.appendChild(row);
  }
}

function renderCart() {
  const items = [...cart.values()];
  const isAdmin = activeProfile === "admin";
  el.cartList.innerHTML = "";
  let totalNet = 0;
  let totalDisc = 0;
  let totalProfit = 0;

  for (const item of items) {
    const t = lineTotals(item);
    totalNet += t.net;
    totalDisc += t.disc;
    totalProfit += t.profit;

    const row = document.createElement("div");
    row.className = "cart-row";

    const top = document.createElement("div");
    top.className = "cart-top";
    top.innerHTML = `<div><strong>${item.name}</strong><div class="muted">${fmtAZN(item.price)} × ${item.qty} = ${fmtAZN(t.net)}</div></div>`;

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
    top.appendChild(box);

    const discRow = document.createElement("div");
    discRow.className = "cart-disc";
    const dInput = document.createElement("input");
    dInput.type = "number";
    dInput.min = "0";
    dInput.step = "0.01";
    dInput.placeholder = "Endirim...";
    dInput.value = item.discountVal ? String(item.discountVal) : "";
    dInput.oninput = () => {
      item.discountVal = Math.max(0, Number(dInput.value) || 0);
      saveDraft();
      const updated = lineTotals(item);
      top.querySelector(".muted").textContent = `${fmtAZN(item.price)} × ${item.qty} = ${fmtAZN(updated.net)}`;
      updateCartSummary();
    };

    const dType = document.createElement("select");
    dType.innerHTML = `<option value="azn">₼</option><option value="percent">%</option>`;
    dType.value = item.discountType || "azn";
    dType.onchange = () => {
      item.discountType = dType.value;
      saveDraft();
      renderCart();
    };
    discRow.append(dInput, dType);

    row.append(top, discRow);
    el.cartList.appendChild(row);
  }

  el.cartTotal.textContent = fmtAZN(totalNet);
  el.cartMeta.textContent = isAdmin
    ? `Endirim: ${fmtAZN(totalDisc)} · Təxmini qazanc: ${fmtAZN(totalProfit)}`
    : `Endirim: ${fmtAZN(totalDisc)}`;
  el.checkout.disabled = !isAuthorized(currentUser) || items.length === 0;
}

function updateCartSummary() {
  const isAdmin = activeProfile === "admin";
  let totalNet = 0;
  let totalDisc = 0;
  let totalProfit = 0;
  for (const item of cart.values()) {
    const t = lineTotals(item);
    totalNet += t.net;
    totalDisc += t.disc;
    totalProfit += t.profit;
  }
  el.cartTotal.textContent = fmtAZN(totalNet);
  el.cartMeta.textContent = isAdmin
    ? `Endirim: ${fmtAZN(totalDisc)} · Təxmini qazanc: ${fmtAZN(totalProfit)}`
    : `Endirim: ${fmtAZN(totalDisc)}`;
}

// Tab 2: Stock-in
function renderStockInOptions() {
  const q = el.siSearch.value.trim().toLowerCase();
  const list = products.filter((p) => {
    if (!q) return true;
    return (
      (p.name || "").toLowerCase().includes(q) ||
      String(p.barcode || p.sku || p.id).toLowerCase().includes(q)
    );
  });
  const current = el.siProduct.value;
  el.siProduct.innerHTML = "";
  for (const p of list.slice(0, 120)) {
    const opt = document.createElement("option");
    opt.value = p.docId;
    opt.textContent = `${p.name} (Qalıq: ${typeof p.stock === "number" ? p.stock : 0})`;
    el.siProduct.appendChild(opt);
  }
  if (current && [...el.siProduct.options].some((o) => o.value === current)) {
    el.siProduct.value = current;
  }
  syncStockInInputs();
}

function syncStockInInputs() {
  const p = products.find((x) => x.docId === el.siProduct.value);
  if (!p) return;
  el.siCost.value = getCost(p) ? String(getCost(p)) : "";
  el.siPrice.value = getPrice(p) ? String(getPrice(p)) : "";
}

el.siSearch.addEventListener("input", renderStockInOptions);
el.siProduct.addEventListener("change", syncStockInInputs);

el.siSaveBtn.addEventListener("click", async () => {
  if (activeProfile === "cashier") return;
  const p = products.find((x) => x.docId === el.siProduct.value);
  const addQty = Math.floor(Number(el.siQty.value) || 0);
  if (!p || addQty <= 0) {
    setStatus(el.siStatus, "Məhsul və düzgün say seçin.", "err");
    return;
  }
  const newCost = el.siCost.value !== "" ? Math.max(0, Number(el.siCost.value) || 0) : getCost(p);
  const newPrice = el.siPrice.value !== "" ? Math.max(0, Number(el.siPrice.value) || 0) : getPrice(p);

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, "products", p.docId);
      const snap = await tx.get(ref);
      const curStock = snap.exists() && typeof snap.data().stock === "number" ? snap.data().stock : 0;
      const nextStock = curStock + addQty;
      const patch = { stock: nextStock, price: newPrice, available: nextStock > 0 };
      if (activeProfile === "admin") patch.costPrice = newCost;
      tx.update(ref, patch);
    });
    await loadProducts();
    renderStockInOptions();
    el.siQty.value = "1";
    setStatus(el.siStatus, `Əlavə edildi: ${p.name} (+${addQty} ədəd).`, "ok");
  } catch (err) {
    setStatus(el.siStatus, err.message, "err");
  }
});

// Tab 3: Inventory
function renderInventory() {
  const q = el.invSearch.value.trim().toLowerCase();
  const lowOnly = el.invLowOnly.checked;
  const isAdmin = activeProfile === "admin";

  let totalUnits = 0;
  let totalCostVal = 0;
  let totalRetailVal = 0;

  for (const p of products) {
    const s = typeof p.stock === "number" ? p.stock : 0;
    totalUnits += s;
    totalCostVal += s * getCost(p);
    totalRetailVal += s * getPrice(p);
  }

  el.invKpiTypes.textContent = String(products.length);
  el.invKpiUnits.textContent = String(totalUnits);
  el.invKpiCost.textContent = fmtAZN(totalCostVal);
  el.invKpiRetail.textContent = fmtAZN(totalRetailVal);

  const filtered = products.filter((p) => {
    const s = typeof p.stock === "number" ? p.stock : 0;
    if (lowOnly && s > 3) return false;
    if (!q) return true;
    return (p.name || "").toLowerCase().includes(q) || String(p.barcode || "").toLowerCase().includes(q);
  });

  el.invTbody.innerHTML = "";
  for (const p of filtered) {
    const s = typeof p.stock === "number" ? p.stock : 0;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${p.name}</strong></td>
      ${isAdmin ? `<td>${fmtAZN(getCost(p))}</td>` : ""}
      <td>${fmtAZN(getPrice(p))}</td>
      <td class="${s <= 3 ? "warn" : ""}">${s}</td>
      <td><button class="btn-sm" type="button">Düzəlt</button></td>
    `;
    tr.querySelector("button").onclick = () => editProductDetails(p);
    el.invTbody.appendChild(tr);
  }
}

el.invSearch.addEventListener("input", renderInventory);
el.invLowOnly.addEventListener("change", renderInventory);

// Tab 4: Daily Report
function orderDateISO(o) {
  if (o.createdAt?.toDate) {
    const d = o.createdAt.toDate();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  return todayISO();
}

function renderReport() {
  const target = el.repDate.value || todayISO();
  const isAdmin = activeProfile === "admin";
  const rows = salesCache.filter((o) => orderDateISO(o) === target);

  let rev = 0;
  let cost = 0;
  el.repList.innerHTML = "";

  for (const o of rows) {
    const oRev = Number(o.totalPrice || 0);
    const oCost =
      typeof o.totalCost === "number"
        ? o.totalCost
        : (o.items || []).reduce((s, x) => s + Number(x.costPrice || 0) * Number(x.qty || 0), 0);
    rev += oRev;
    cost += oCost;

    const div = document.createElement("div");
    div.className = "sale-row";
    const sub = isAdmin
      ? `${o.paymentMethod || "cash"} · Qazanc: ${fmtAZN(oRev - oCost)}`
      : `${o.paymentMethod || "cash"}`;
    div.innerHTML = `<div><strong>${o.productName}</strong><div class="muted">${sub}</div></div>`;
    const right = document.createElement("div");
    right.className = "row";
    right.innerHTML = `<strong>${fmtAZN(oRev)}</strong>`;
    const rcpBtn = document.createElement("button");
    rcpBtn.className = "btn-sm btn-ok";
    rcpBtn.type = "button";
    rcpBtn.textContent = "Çek";
    rcpBtn.onclick = () => openReceipt(o);
    right.appendChild(rcpBtn);
    div.appendChild(right);
    el.repList.appendChild(div);
  }

  el.repCount.textContent = String(rows.length);
  el.repRev.textContent = fmtAZN(rev);
  el.repCost.textContent = fmtAZN(cost);
  el.repProfit.textContent = fmtAZN(rev - cost);
}

el.repDate.addEventListener("change", renderReport);

// Receipt & Share
function buildReceiptText(o) {
  const dt = o.createdAt?.toDate ? o.createdAt.toDate() : new Date();
  const lines = [
    "MIKO SHOP — SATIŞ ÇEKİ",
    `Tarix: ${dt.toLocaleString("az-AZ")}`,
    "------------------------",
  ];
  for (const x of o.items || []) {
    const gross = Number(x.price || 0) * Number(x.qty || 0);
    const disc = Number(x.discountAmount || 0);
    const net = typeof x.lineTotal === "number" ? x.lineTotal : gross - disc;
    lines.push(`${x.name}`);
    lines.push(`  ${x.qty} × ${fmtAZN(x.price)}${disc > 0 ? ` (Endirim: -${fmtAZN(disc)})` : ""} = ${fmtAZN(net)}`);
  }
  lines.push("------------------------");
  if (Number(o.totalDiscount || 0) > 0) lines.push(`Ümumi endirim: -${fmtAZN(o.totalDiscount)}`);
  lines.push(`YEKUN: ${fmtAZN(o.totalPrice)}`);
  lines.push(`Ödəniş: ${o.paymentMethod || "cash"}`);
  if (o.customerName) lines.push(`Müştəri: ${o.customerName}`);
  lines.push("Təşəkkür edirik!");
  return lines.join("\n");
}

function openReceipt(o) {
  activeReceiptText = buildReceiptText(o);
  el.rcpText.textContent = activeReceiptText;
  el.rcpModal.classList.remove("hidden");
}

el.rcpClose.onclick = () => el.rcpModal.classList.add("hidden");
el.rcpPrint.onclick = () => window.print();
el.rcpCopy.onclick = async () => {
  await navigator.clipboard.writeText(activeReceiptText);
  el.rcpCopy.textContent = "Kopyalandı";
  setTimeout(() => (el.rcpCopy.textContent = "Kopyala"), 1500);
};
el.rcpShare.onclick = async () => {
  if (navigator.share) {
    await navigator.share({ title: "Miko Shop Çek", text: activeReceiptText }).catch(() => {});
  } else {
    window.open(`https://wa.me/?text=${encodeURIComponent(activeReceiptText)}`, "_blank", "noopener");
  }
};

// Products & Camera
async function loadProducts() {
  if (!isAuthorized(currentUser)) return;
  const snap = await getDocs(collection(db, "products"));
  products = snap.docs.map((d) => ({ docId: d.id, ...d.data() }));
  products.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
  renderProducts();
}

async function handleScannedCode(rawCode) {
  const raw = String(rawCode || "").trim();
  if (!raw) return;
  const now = Date.now();
  if (raw === lastScannedCode && now - lastScanAt < 1200) return;
  lastScannedCode = raw;
  lastScanAt = now;

  const hit = products.find((p) => matchesCode(p, raw));
  if (hit) {
    addToCart(hit);
    setStatus(el.status, `Əlavə edildi: ${hit.name}`, "ok");
    return;
  }

  el.scanInput.value = raw;
  renderProducts();
  setStatus(el.status, `Barkod tapılmadı (${raw}).`, "err");

  if (activeProfile === "admin" || activeProfile === "mikoshop") {
    await promptCreateProductFromScan(raw);
  }
}

async function toggleCamera() {
  if (cameraRunning) {
    await stopCamera();
    return;
  }
  if (!window.Html5Qrcode) {
    setStatus(el.status, "Kamera kitabxanası yüklənmədi; ştrix-kodu yazın.", "err");
    return;
  }
  if (!window.isSecureContext) {
    setStatus(el.status, "Kamera yalnız HTTPS üzərində işləyir.", "err");
    return;
  }

  el.camWrap.classList.remove("hidden");
  el.camBtn.textContent = "Dayandır";
  html5Qr = new window.Html5Qrcode("cam-reader");

  const onDecode = (decodedText) => handleScannedCode(decodedText);
  const onErr = () => {};

  try {
    await html5Qr.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 260, height: 140 } }, onDecode, onErr);
    cameraRunning = true;
  } catch (err1) {
    try {
      const cams = await window.Html5Qrcode.getCameras();
      const camId = (cams.find((c) => /back|rear|environment/i.test(c.label)) || cams[0])?.id;
      if (!camId) throw err1;
      await html5Qr.start(camId, { fps: 10 }, onDecode, onErr);
      cameraRunning = true;
    } catch (err2) {
      await stopCamera();
      const msg = err2?.name || err2?.message || String(err2);
      setStatus(el.status, `Kamera açılmadı (${msg}). "Şəkil" düyməsini yoxlayın.`, "err");
    }
  }
}

el.photoScanInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file || !window.Html5Qrcode) return;
  el.camWrap.classList.remove("hidden");
  const temp = new window.Html5Qrcode("cam-reader");
  try {
    const decoded = await temp.scanFile(file, true);
    await handleScannedCode(decoded);
  } catch (err) {
    setStatus(el.status, `Şəkildən barkod oxunmadı: ${err.message || err}`, "err");
  } finally {
    try { await temp.clear(); } catch (_) {}
    el.camWrap.classList.add("hidden");
    e.target.value = "";
  }
});

// USB/Bluetooth HID scanner support (input Enter + global burst)
el.scanInput.addEventListener("input", renderProducts);
el.scanInput.addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  const code = el.scanInput.value.trim();
  if (!code) return;
  await handleScannedCode(code);
});

let hidBuf = "";
let hidLast = 0;
document.addEventListener("keydown", async (e) => {
  if (!activeProfile || !isAuthorized(currentUser)) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  const now = Date.now();
  if (now - hidLast > 80) hidBuf = "";
  hidLast = now;
  if (e.key === "Enter") {
    if (hidBuf.length >= 4) await handleScannedCode(hidBuf);
    hidBuf = "";
  } else if (e.key.length === 1) {
    hidBuf += e.key;
  }
});

el.camBtn.addEventListener("click", () => toggleCamera());
el.clear.addEventListener("click", () => {
  cart.clear();
  saveDraft();
  renderCart();
});

// One-shot Firestore Catalog Sync helper (dryRun = true by default)
window.mikoSyncCatalog = async function mikoSyncCatalog(rows, { dryRun = true } = {}) {
  if (!isAuthorized(currentUser)) throw new Error("Owner sign-in required");
  if (!Array.isArray(rows) || !rows.length) throw new Error("Rows array is empty");

  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const bySku = new Map();
  const byBarcode = new Map();
  const byName = new Map();

  for (const p of products) {
    if (p.sku) bySku.set(norm(p.sku), p);
    if (p.barcode) byBarcode.set(norm(p.barcode), p);
    if (p.name) byName.set(norm(p.name), p);
  }

  const updates = [];
  const creates = [];

  for (const r of rows) {
    const match =
      (r.sku && bySku.get(norm(r.sku))) ||
      (r.barcode && byBarcode.get(norm(r.barcode))) ||
      (r.name && byName.get(norm(r.name)));

    const payload = {
      name: String(r.name || "").trim(),
      sku: String(r.sku || "").trim(),
      barcode: String(r.barcode || "").trim(),
      category: String(r.category || "").trim(),
      price: Number(r.price || 0),
      costPrice: Number(r.costPrice || 0),
      stock: Math.max(0, Math.floor(Number(r.stock || 0))),
      available: Math.max(0, Math.floor(Number(r.stock || 0))) > 0,
    };

    if (match) updates.push({ docId: match.docId, payload });
    else {
      creates.push({
        docId: payload.sku || undefined,
        payload: { ...payload, showOnStorefront: false, source: "pos_sync" },
      });
    }
  }

  if (dryRun) {
    return { dryRun: true, total: rows.length, matchedUpdates: updates.length, newCreates: creates.length };
  }

  const chunkSize = 200;
  for (let i = 0; i < updates.length; i += chunkSize) {
    const batch = writeBatch(db);
    for (const u of updates.slice(i, i + chunkSize)) {
      batch.set(doc(db, "products", u.docId), u.payload, { merge: true });
    }
    await batch.commit();
  }
  for (const c of creates) {
    const ref = c.docId ? doc(db, "products", c.docId) : doc(collection(db, "products"));
    await setDoc(ref, c.payload, { merge: true });
  }

  await loadProducts();
  return { dryRun: false, total: rows.length, updated: updates.length, created: creates.length };
};

// Auth
const triggerLogin = () =>
  signInWithPopup(auth, provider).catch((err) => {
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
    activeProfile = null;
    sessionStorage.removeItem(ACTIVE_PROFILE_KEY);
    await stopCamera();
    el.salesLog.innerHTML = "";
    el.results.innerHTML = "";
    deniedNotice = `Giriş qadağandır (${user.email}). Yalnız ${ALLOWED_EMAIL} POS-u görə bilər.`;
    el.user.textContent = "Giriş qadağandır";
    el.lockMsg.textContent = deniedNotice;
    el.lockCard.classList.remove("hidden");
    el.profilePicker.classList.add("hidden");
    el.appMain.classList.add("hidden");
    el.login.classList.remove("hidden");
    el.logout.classList.add("hidden");
    el.switchProfileBtn.classList.add("hidden");
    el.profilePinsBtn.classList.add("hidden");
    await signOut(auth);
    return;
  }

  currentUser = user;
  if (!isAuthorized(user)) {
    activeProfile = null;
    await stopCamera();
    el.salesLog.innerHTML = "";
    el.results.innerHTML = "";
    el.user.textContent = "Giriş edilməyib";
    el.lockMsg.textContent = deniedNotice || `Bu səhifə yalnız ${ALLOWED_EMAIL} hesabı üçündür.`;
    el.lockCard.classList.remove("hidden");
    el.profilePicker.classList.add("hidden");
    el.appMain.classList.add("hidden");
    el.login.classList.remove("hidden");
    el.logout.classList.add("hidden");
    el.switchProfileBtn.classList.add("hidden");
    el.profilePinsBtn.classList.add("hidden");
    renderCart();
    return;
  }

  deniedNotice = "";
  await ensureDefaultPins();
  el.login.classList.add("hidden");
  el.logout.classList.remove("hidden");
  el.lockCard.classList.add("hidden");

  await loadProducts();
  renderStockInOptions();

  const savedProfile = sessionStorage.getItem(ACTIVE_PROFILE_KEY);
  if (savedProfile && ["admin", "mikoshop", "cashier"].includes(savedProfile)) {
    activeProfile = savedProfile;
    el.user.textContent = `${user.email} · ${profileLabel(activeProfile)}`;
    el.profilePicker.classList.add("hidden");
    el.appMain.classList.remove("hidden");
    applyProfilePermissions();
    renderProducts();
    renderCart();
  } else {
    activeProfile = null;
    el.user.textContent = `${user.email} · Profil seçin`;
    el.appMain.classList.add("hidden");
    el.profilePicker.classList.remove("hidden");
  }

  const q = query(
    collection(db, "orders"),
    where("channel", "==", "pos"),
    orderBy("createdAt", "desc"),
    limit(100)
  );
  unsubSales = onSnapshot(q, (snap) => {
    salesCache = snap.docs.map((d) => ({ docId: d.id, ...d.data() }));
    el.salesLog.innerHTML = "";
    for (const o of salesCache.slice(0, 20)) {
      const row = document.createElement("div");
      row.className = "sale-row";
      row.innerHTML = `<div><strong>${o.productName}</strong><div class="muted">${o.paymentMethod || "cash"} · ${o.customerName || ""}</div></div>`;
      const right = document.createElement("div");
      right.className = "row";
      right.innerHTML = `<strong>${fmtAZN(o.totalPrice)}</strong>`;
      const rcpBtn = document.createElement("button");
      rcpBtn.type = "button";
      rcpBtn.className = "btn-sm btn-ok";
      rcpBtn.textContent = "Çek";
      rcpBtn.onclick = () => openReceipt(o);
      right.appendChild(rcpBtn);
      row.appendChild(right);
      el.salesLog.appendChild(row);
    }
    if (!document.getElementById("tab-report").classList.contains("hidden")) {
      renderReport();
    }
  });
});

// Checkout
el.checkout.addEventListener("click", async () => {
  const items = [...cart.values()];
  if (!isAuthorized(currentUser) || !items.length) return;
  el.checkout.disabled = true;
  setStatus(el.status, "Satış qeydə alınır...", "");

  let createdOrder = null;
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
          tx.update(pRef, { stock: nextStock, available: nextStock > 0 });
        }
      }

      const enrichedItems = items.map((x) => {
        const t = lineTotals(x);
        return {
          docId: x.docId,
          id: x.id,
          name: x.name,
          price: x.price,
          costPrice: x.costPrice,
          qty: x.qty,
          discountType: x.discountType,
          discountVal: x.discountVal,
          discountAmount: Number(t.disc.toFixed(2)),
          lineTotal: Number(t.net.toFixed(2)),
        };
      });

      const totalPrice = Number(enrichedItems.reduce((s, x) => s + x.lineTotal, 0).toFixed(2));
      const totalDiscount = Number(enrichedItems.reduce((s, x) => s + x.discountAmount, 0).toFixed(2));
      const totalCost = Number(enrichedItems.reduce((s, x) => s + x.costPrice * x.qty, 0).toFixed(2));

      createdOrder = {
        userId: currentUser.uid,
        userEmail: currentUser.email,
        profile: activeProfile || "admin",
        channel: "pos",
        customerName: el.name.value.trim(),
        phone: el.phone.value.trim(),
        paymentMethod: el.payment.value,
        productName: enrichedItems.map((x) => `${x.name} (×${x.qty})`).join(", "),
        items: enrichedItems,
        quantity: enrichedItems.reduce((s, x) => s + x.qty, 0),
        totalPrice,
        totalDiscount,
        totalCost,
        profit: Number((totalPrice - totalCost).toFixed(2)),
        status: "Completed",
        createdAt: serverTimestamp(),
      };
      const orderRef = doc(collection(db, "orders"));
      tx.set(orderRef, createdOrder);
    });

    cart.clear();
    saveDraft();
    el.name.value = "";
    el.phone.value = "";
    renderCart();
    await loadProducts();
    setStatus(el.status, "Satış yadda saxlandı və stok yeniləndi.", "ok");
    if (createdOrder) openReceipt({ ...createdOrder, createdAt: null });
  } catch (err) {
    setStatus(el.status, err.message, "err");
  } finally {
    el.checkout.disabled = false;
  }
});

renderCart();
