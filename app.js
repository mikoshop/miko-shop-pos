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

const DRAFT_KEY = "miko_pos_draft_v2";

let products = [];
let salesCache = [];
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
let activeReceiptText = "";

const el = {
  user: document.getElementById("pos-user"),
  login: document.getElementById("login-btn"),
  lockLogin: document.getElementById("lock-login-btn"),
  logout: document.getElementById("logout-btn"),
  lockCard: document.getElementById("pos-lock"),
  lockMsg: document.getElementById("lock-msg"),
  appMain: document.getElementById("pos-app"),
  scanInput: document.getElementById("scan-input"),
  camBtn: document.getElementById("cam-btn"),
  camWrap: document.getElementById("cam-wrap"),
  video: document.getElementById("cam-video"),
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

function lineTotals(item) {
  const gross = Number(item.price || 0) * Number(item.qty || 0);
  const val = Math.max(0, Number(item.discountVal || 0));
  const disc =
    item.discountType === "percent" ? gross * Math.min(100, val) / 100 : Math.min(gross, val);
  const net = Math.max(0, gross - disc);
  const cost = Number(item.costPrice || 0) * Number(item.qty || 0);
  return { gross, disc, net, cost, profit: net - cost };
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

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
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
  if (!isAuthorized(currentUser)) return;
  const typed = el.scanInput.value.trim();
  const code = window.prompt(`"${p.name}" üçün ştrix-kod daxil edin:`, typed || lastScannedCode || p.barcode || "");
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
  if (!isAuthorized(currentUser)) return;
  const costStr = window.prompt(`"${p.name}" — Alış qiyməti (₼):`, String(getCost(p)));
  if (costStr == null) return;
  const priceStr = window.prompt(`"${p.name}" — Satış qiyməti (₼):`, String(getPrice(p)));
  if (priceStr == null) return;
  const stockStr = window.prompt(`"${p.name}" — Anbarda sayı:`, String(typeof p.stock === "number" ? p.stock : 0));
  if (stockStr == null) return;

  const costPrice = Math.max(0, Number(costStr.replace(",", ".")) || 0);
  const price = Math.max(0, Number(priceStr.replace(",", ".")) || 0);
  const stock = Math.max(0, Math.floor(Number(stockStr) || 0));

  try {
    await updateDoc(doc(db, "products", p.docId), {
      costPrice,
      price,
      stock,
      available: stock > 0,
    });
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

function renderProducts() {
  const q = el.scanInput.value.trim().toLowerCase();
  const matches = products.filter((p) => {
    if (!q) return true;
    const codes = [p.barcode, p.sku, String(p.id)].filter(Boolean).join(" ").toLowerCase();
    return (p.name || "").toLowerCase().includes(q) || codes.includes(q);
  });

  el.results.innerHTML = "";
  for (const p of matches.slice(0, 35)) {
    const row = document.createElement("div");
    row.className = "prod-row";

    const parts = [
      `Satış: ${fmtAZN(getPrice(p))}`,
      `Alış: ${fmtAZN(getCost(p))}`,
      `Qalıq: ${typeof p.stock === "number" ? p.stock : "—"}`,
    ];
    if (p.barcode) parts.push(`Barkod: ${p.barcode}`);

    row.innerHTML = `<div><strong>${p.name}</strong><div class="muted">${parts.join(" · ")}</div></div>`;

    const actions = document.createElement("div");
    actions.className = "row";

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

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-soft btn-sm";
    addBtn.textContent = "+";
    addBtn.disabled = typeof p.stock === "number" && p.stock <= 0;
    addBtn.onclick = () => addToCart(p);

    actions.append(editBtn, bindBtn, addBtn);
    row.appendChild(actions);
    el.results.appendChild(row);
  }
}

function renderCart() {
  const items = [...cart.values()];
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
  el.cartMeta.textContent = `Endirim: ${fmtAZN(totalDisc)} · Təxmini qazanc: ${fmtAZN(totalProfit)}`;
  el.checkout.disabled = !isAuthorized(currentUser) || items.length === 0;
}

function updateCartSummary() {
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
  el.cartMeta.textContent = `Endirim: ${fmtAZN(totalDisc)} · Təxmini qazanc: ${fmtAZN(totalProfit)}`;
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
  for (const p of list.slice(0, 80)) {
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
      tx.update(ref, {
        stock: nextStock,
        costPrice: newCost,
        price: newPrice,
        available: nextStock > 0,
      });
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
      <td>${fmtAZN(getCost(p))}</td>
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
    div.innerHTML = `<div><strong>${o.productName}</strong><div class="muted">${o.paymentMethod || "cash"} · Qazanc: ${fmtAZN(oRev - oCost)}</div></div>`;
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
  if (Number(o.totalDiscount || 0) > 0) {
    lines.push(`Ümumi endirim: -${fmtAZN(o.totalDiscount)}`);
  }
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
    const url = `https://wa.me/?text=${encodeURIComponent(activeReceiptText)}`;
    window.open(url, "_blank", "noopener");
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

async function toggleCamera() {
  if (stream) {
    stopCamera();
    return;
  }
  if (!("BarcodeDetector" in window)) {
    setStatus(el.status, "Bu brauzerdə kamera skaneri dəstəklənmir; ştrix-kodu yazın.", "err");
    return;
  }
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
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
      const hit = products.find((p) => String(p.barcode || p.sku || p.id).trim() === raw);
      if (hit) {
        addToCart(hit);
        setStatus(el.status, `Əlavə edildi: ${hit.name}`, "ok");
      } else {
        el.scanInput.value = raw;
        renderProducts();
        setStatus(el.status, `Barkod tapılmadı (${raw}). Məhsulda "+Barkod" basın.`, "err");
      }
    } catch (_) {}
  }, 450);
}

el.scanInput.addEventListener("input", renderProducts);
el.scanInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const code = el.scanInput.value.trim().toLowerCase();
  const exact = products.find(
    (p) => String(p.barcode || "").toLowerCase() === code || String(p.sku || "").toLowerCase() === code
  );
  if (exact) {
    addToCart(exact);
    el.scanInput.value = "";
    renderProducts();
  }
});
el.camBtn.addEventListener("click", () => toggleCamera().catch((err) => setStatus(el.status, err.message, "err")));
el.clear.addEventListener("click", () => {
  cart.clear();
  saveDraft();
  renderCart();
});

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
  if (!isAuthorized(user)) {
    stopCamera();
    el.salesLog.innerHTML = "";
    el.results.innerHTML = "";
    el.user.textContent = "Giriş edilməyib";
    el.lockMsg.textContent = deniedNotice || `Bu səhifə yalnız ${ALLOWED_EMAIL} hesabı üçündür.`;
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
  renderStockInOptions();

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
