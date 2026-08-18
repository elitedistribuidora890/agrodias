/* ==========================================================================
   AgroGestor — lógica da aplicação
   Armazenamento: Firebase Firestore (nuvem), com cache local em localStorage
   para acesso rápido/offline. Nenhum dado de exemplo/teste é criado — o
   sistema começa vazio.
   ========================================================================== */

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getFirestore, doc, getDoc, setDoc
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyA7-i48NIdT33qZB9unrg9kDcBJRzCIj7E",
  authDomain: "agrodias-e78ee.firebaseapp.com",
  projectId: "agrodias-e78ee",
  storageBucket: "agrodias-e78ee.firebasestorage.app",
  messagingSenderId: "907032039355",
  appId: "1:907032039355:web:de613daf03f41e8c4f7e9e",
  measurementId: "G-REL932CEKM"
};

const fbApp = initializeApp(firebaseConfig);
const firestore = getFirestore(fbApp);
// Todo o sistema é salvo em um único documento na nuvem.
// Se no futuro houver várias lojas/contas, isso pode virar um documento por loja.
const CLOUD_DOC_REF = doc(firestore, 'agrodias', 'main');

const DB_KEY = 'agrogestor_db_v1';
const SESSION_KEY = 'agrogestor_session_v1';

/* ---------------------------------------------------------------------- */
/* Helpers                                                                 */
/* ---------------------------------------------------------------------- */
function uid(prefix){
  return (prefix||'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);
}
function nowISO(){ return new Date().toISOString(); }
function fmtMoney(n){
  n = Number(n)||0;
  return n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
}
function fmtDate(iso){
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR')+' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
}
function fmtDateShort(iso){
  return new Date(iso).toLocaleDateString('pt-BR');
}
function escapeHtml(s){
  return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// simple, local-only obfuscation for the password (NOT real security — this is a local, single-machine app)
function hashPass(pw){
  let h = 0;
  const s = String(pw);
  for(let i=0;i<s.length;i++){ h = ((h<<5)-h + s.charCodeAt(i))|0; }
  return 'h'+h+'_'+s.length;
}

/* ---------------------------------------------------------------------- */
/* Data layer                                                              */
/* ---------------------------------------------------------------------- */
function emptyDB(){
  return {
    version: 1,
    settings: {
      nomeFantasia:'', cnpj:'', telefone:'', whatsapp:'', email:'', endereco:'', rodape:'Obrigado pela preferência!',
      logo:null,
      alertaEstoque:true, vendaFiado:true, notaAutomatica:false, backupDiario:true
    },
    users: [],
    categories: [],
    products: [],
    suppliers: [],
    customers: [],
    sales: [],
    stockMovements: [],
    fiadoPayments: [],
    saleCounter: 0
  };
}
function mergeWithDefaults(parsed){
  return Object.assign(emptyDB(), parsed, {settings: Object.assign(emptyDB().settings, (parsed&&parsed.settings)||{})});
}
function loadLocalCache(){
  try{
    const raw = localStorage.getItem(DB_KEY);
    if(!raw) return null;
    return mergeWithDefaults(JSON.parse(raw));
  }catch(e){
    console.error('Erro ao carregar cache local', e);
    return null;
  }
}
function saveLocalCache(db){
  try{ localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  catch(e){ console.error('Erro ao salvar cache local', e); }
}

// Busca os dados na nuvem (Firestore). Se falhar (ex: sem internet),
// usa o que estiver salvo localmente como fallback.
async function loadDBFromCloud(){
  try{
    const snap = await getDoc(CLOUD_DOC_REF);
    if(snap.exists()){
      const db = mergeWithDefaults(snap.data());
      saveLocalCache(db);
      return db;
    }
    // documento ainda não existe na nuvem: começa vazio (ou usa cache local, se houver)
    const cached = loadLocalCache();
    return cached || emptyDB();
  }catch(e){
    console.error('Erro ao carregar dados da nuvem', e);
    const cached = loadLocalCache();
    window.showToast && window.showToast('Sem conexão com a nuvem — usando dados salvos neste dispositivo', true);
    return cached || emptyDB();
  }
}

let DB = emptyDB();
let persistTimer = null;
let persistInFlight = false;
let persistPending = false;

async function saveDBToCloud(){
  persistInFlight = true;
  try{
    await setDoc(CLOUD_DOC_REF, DB);
  }catch(e){
    console.error('Erro ao salvar dados na nuvem', e);
    window.showToast && window.showToast('Não foi possível salvar na nuvem (verifique sua internet)', true);
  }finally{
    persistInFlight = false;
    if(persistPending){ persistPending = false; saveDBToCloud(); }
  }
}

// Salva imediatamente no cache local (rápido) e agenda o envio para a nuvem
// com um pequeno atraso (debounce), evitando gravações excessivas quando
// várias ações acontecem em sequência (ex: finalizar uma venda).
function persist(){
  saveLocalCache(DB);
  clearTimeout(persistTimer);
  persistTimer = setTimeout(()=>{
    if(persistInFlight) persistPending = true;
    else saveDBToCloud();
  }, 400);
}
// Garante que a última alteração seja enviada mesmo se a página for fechada logo em seguida.
window.addEventListener('beforeunload', ()=>{
  if(persistTimer){ clearTimeout(persistTimer); saveDBToCloud(); }
});

/* ---------------------------------------------------------------------- */
/* Session / Auth                                                          */
/* ---------------------------------------------------------------------- */
function getSession(){
  try{
    const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  }catch(e){ return null; }
}
function setSession(userId, remember){
  const payload = JSON.stringify({userId});
  if(remember){ localStorage.setItem(SESSION_KEY, payload); sessionStorage.removeItem(SESSION_KEY); }
  else { sessionStorage.setItem(SESSION_KEY, payload); localStorage.removeItem(SESSION_KEY); }
}
function clearSession(){
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
}
let currentUser = null;

function initLoginScreen(){
  const hasUsers = DB.users.length > 0;
  const nomeField = document.getElementById('loginNomeField');
  const title = document.getElementById('loginTitle');
  const errorEl = document.getElementById('loginError');
  const submitBtn = document.getElementById('loginSubmitBtn');
  const footText = document.getElementById('loginFootText');
  if(!hasUsers){
    nomeField.style.display = '';
    title.textContent = 'Crie sua conta de administrador';
    errorEl.textContent = 'Primeiro acesso: cadastre-se para começar a usar o AgroGestor.';
    submitBtn.textContent = 'Criar conta e entrar';
    footText.innerHTML = 'Você será o administrador principal do sistema.';
  } else {
    nomeField.style.display = 'none';
    title.textContent = 'Bem-vindo de volta';
    errorEl.textContent = 'Acesse sua conta para continuar';
    submitBtn.textContent = 'Entrar';
    footText.innerHTML = 'Esqueceu seus dados? <span style="color:var(--olive);font-weight:600;">Fale com o administrador</span>';
  }
}

function handleLoginSubmit(e){
  e.preventDefault();
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const pass = document.getElementById('loginPassword').value;
  const remember = document.getElementById('rememberMe').checked;
  const errorEl = document.getElementById('loginError');

  if(!email || !pass){ errorEl.textContent = 'Preencha e-mail e senha.'; errorEl.style.color='var(--red)'; return false; }

  if(DB.users.length === 0){
    // first-run: create admin account
    const nome = document.getElementById('loginNome').value.trim();
    if(!nome){ errorEl.textContent = 'Informe seu nome completo.'; errorEl.style.color='var(--red)'; return false; }
    if(pass.length < 6){ errorEl.textContent = 'A senha deve ter no mínimo 6 caracteres.'; errorEl.style.color='var(--red)'; return false; }
    const user = {
      id: uid('user'), nome, email, senha: hashPass(pass),
      cargo:'admin', telefone:'', ativo:true, createdAt: nowISO()
    };
    DB.users.push(user);
    persist();
    currentUser = user;
    setSession(user.id, remember);
    enterApp();
    return false;
  }

  const user = DB.users.find(u => u.email.toLowerCase() === email && u.senha === hashPass(pass));
  if(!user){ errorEl.textContent = 'E-mail ou senha incorretos.'; errorEl.style.color='var(--red)'; return false; }
  if(!user.ativo){ errorEl.textContent = 'Este usuário está desativado. Fale com o administrador.'; errorEl.style.color='var(--red)'; return false; }
  currentUser = user;
  setSession(user.id, remember);
  enterApp();
  return false;
}

function enterApp(){
  window.currentUserRole = currentUser.cargo;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app-screen').style.display = 'block';
  document.getElementById('userAvatar').textContent = initials(currentUser.nome);
  document.getElementById('topAvatar').textContent = initials(currentUser.nome);
  document.getElementById('userName').textContent = currentUser.nome;
  document.getElementById('userRole').textContent = currentUser.cargo === 'admin' ? 'Administrador' : 'Funcionário';
  applyRoleVisibility();
  renderAll();
  // funcionário não tem tela inicial de Dashboard (dados financeiros) — vai direto para o PDV
  if(window.currentUserRole !== 'admin' && window.goToScreen){ window.goToScreen('vendas'); }
}
function initials(name){
  return (name||'?').trim().split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase() || '?';
}
function applyRoleVisibility(){
  // qualquer elemento com data-roles (nav, botões, etc.) obedece à mesma regra
  document.querySelectorAll('[data-roles]').forEach(item=>{
    const roles = (item.dataset.roles||'').split(',');
    const allowed = roles.includes(window.currentUserRole);
    item.style.display = allowed ? '' : 'none';
  });
  document.body.classList.toggle('role-funcionario', window.currentUserRole === 'funcionario');
}
function logout(){
  clearSession();
  currentUser = null;
  location.reload();
}
window.logout = logout;

function tryAutoLogin(){
  const sess = getSession();
  if(sess && sess.userId){
    const user = DB.users.find(u=>u.id===sess.userId);
    if(user && user.ativo){ currentUser = user; enterApp(); return true; }
  }
  return false;
}

/* ---------------------------------------------------------------------- */
/* Profile menu / notifications (lightweight) */
/* ---------------------------------------------------------------------- */
window.handleProfileClick = function(){
  if(confirm('Deseja sair da sua conta?')) logout();
};
window.showNotifications = function(){
  const low = DB.products.filter(p => Number(p.estoque) <= Number(p.estoqueMin));
  const fiado = DB.customers.filter(c => Number(c.saldoFiado) > 0);
  let msg = [];
  if(low.length) msg.push(low.length+' produto(s) com estoque baixo');
  if(fiado.length) msg.push(fiado.length+' cliente(s) com fiado em aberto');
  window.showToast(msg.length ? msg.join(' · ') : 'Nenhuma notificação no momento');
};

/* ---------------------------------------------------------------------- */
/* PRINTING — 80mm thermal printer                                         */
/* ---------------------------------------------------------------------- */
function print80(bodyHtml){
  const w = window.open('', '_blank', 'width=380,height=600');
  if(!w){ window.showToast('Permita pop-ups para imprimir', true); return; }
  w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Impressão</title>
  <style>
    @page{ size:80mm auto; margin:0; }
    *{box-sizing:border-box;}
    body{ width:80mm; margin:0; padding:6px 8px; font-family:'Courier New',monospace; font-size:12px; color:#000; }
    h1,h2,h3{ font-family:inherit; }
    .center{ text-align:center; }
    .right{ text-align:right; }
    .bold{ font-weight:700; }
    .line{ border-top:1px dashed #000; margin:6px 0; }
    table{ width:100%; border-collapse:collapse; font-size:11.5px; }
    td,th{ padding:2px 0; vertical-align:top; }
    .store-name{ font-size:15px; font-weight:700; }
    .small{ font-size:10.5px; color:#333; }
    .tot-row{ font-size:13px; font-weight:700; }
  </style></head><body>${bodyHtml}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(()=>{ w.print(); }, 250);
}

function storeHeaderHTML(){
  const s = DB.settings;
  return `
    <div class="center">
      <div class="store-name">${escapeHtml(s.nomeFantasia||'Minha Loja')}</div>
      ${s.cnpj?`<div class="small">CNPJ: ${escapeHtml(s.cnpj)}</div>`:''}
      ${s.endereco?`<div class="small">${escapeHtml(s.endereco)}</div>`:''}
      ${s.telefone?`<div class="small">Tel: ${escapeHtml(s.telefone)}</div>`:''}
    </div>
    <div class="line"></div>
  `;
}
function storeFooterHTML(){
  const s = DB.settings;
  return `<div class="line"></div><div class="center small">${escapeHtml(s.rodape||'')}</div>`;
}

function buildReceiptHTML(sale){
  const cust = sale.customerId ? DB.customers.find(c=>c.id===sale.customerId) : null;
  let itemsRows = sale.items.map(it => `
    <tr><td colspan="2">${escapeHtml(it.nome)}</td></tr>
    <tr><td>${it.qtd} x ${fmtMoney(it.precoUnit)}</td><td class="right">${fmtMoney(it.subtotal)}</td></tr>
  `).join('');
  return `
    ${storeHeaderHTML()}
    <div class="center bold">CUPOM DE VENDA #${escapeHtml(sale.numero)}</div>
    <div class="center small">${fmtDate(sale.createdAt)}</div>
    <div class="small">Cliente: ${escapeHtml(cust ? cust.nome : 'Consumidor final')}</div>
    <div class="line"></div>
    <table>${itemsRows}</table>
    <div class="line"></div>
    <table>
      <tr><td>Subtotal</td><td class="right">${fmtMoney(sale.subtotal)}</td></tr>
      ${sale.desconto>0?`<tr><td>Desconto</td><td class="right">-${fmtMoney(sale.desconto)}</td></tr>`:''}
      <tr class="tot-row"><td>TOTAL</td><td class="right">${fmtMoney(sale.total)}</td></tr>
      <tr><td>Pagamento</td><td class="right">${paymentLabel(sale.paymentMethod)}</td></tr>
    </table>
    ${sale.paymentMethod==='fiado'?`<div class="small center">* Venda registrada como FIADO em aberto</div>`:''}
    ${storeFooterHTML()}
  `;
}
window.printReceipt = function(saleId){
  const sale = DB.sales.find(s=>s.id===saleId);
  if(!sale){ window.showToast('Venda não encontrada', true); return; }
  print80(buildReceiptHTML(sale));
};
window.showLastReceipt = function(){
  if(!DB.sales.length){ window.showToast('Nenhuma venda registrada ainda'); return; }
  const last = DB.sales[DB.sales.length-1];
  window.printReceipt(last.id);
};

function paymentLabel(m){
  return {cartao:'Cartão', dinheiro:'Dinheiro', pix:'Pix', fiado:'Fiado'}[m] || m;
}

function buildFiadoStatementHTML(customerId){
  const cust = DB.customers.find(c=>c.id===customerId);
  if(!cust) return '';
  const sales = DB.sales.filter(s=>s.customerId===customerId && s.paymentMethod==='fiado');
  const payments = DB.fiadoPayments.filter(p=>p.customerId===customerId);
  const rows = []
    .concat(sales.map(s=>({date:s.createdAt, desc:'Venda #'+s.numero, val:s.total})))
    .concat(payments.map(p=>({date:p.date, desc:'Pagamento recebido', val:-p.valor})))
    .sort((a,b)=> new Date(a.date)-new Date(b.date));
  let rowsHtml = rows.map(r=>`
    <tr><td>${fmtDateShort(r.date)}</td><td>${escapeHtml(r.desc)}</td><td class="right">${r.val<0?'-':''}${fmtMoney(Math.abs(r.val))}</td></tr>
  `).join('') || `<tr><td colspan="3" class="center">Sem movimentações</td></tr>`;
  return `
    ${storeHeaderHTML()}
    <div class="center bold">EXTRATO DE FIADO</div>
    <div class="small">Cliente: ${escapeHtml(cust.nome)}</div>
    ${cust.telefone?`<div class="small">Tel: ${escapeHtml(cust.telefone)}</div>`:''}
    <div class="center small">${fmtDate(nowISO())}</div>
    <div class="line"></div>
    <table>${rowsHtml}</table>
    <div class="line"></div>
    <table><tr class="tot-row"><td>SALDO DEVEDOR</td><td class="right">${fmtMoney(cust.saldoFiado)}</td></tr></table>
    ${storeFooterHTML()}
  `;
}
window.printFiadoStatement = function(customerId){
  const html = buildFiadoStatementHTML(customerId);
  if(!html){ window.showToast('Cliente não encontrado', true); return; }
  print80(html);
};

window.printReport80 = function(){
  const period = getReportSales(reportPeriod, reportCustomStart, reportCustomEnd);
  const totalVendas = period.reduce((a,s)=>a+s.total,0);
  const byMethod = {};
  period.forEach(s=>{ byMethod[s.paymentMethod] = (byMethod[s.paymentMethod]||0) + s.total; });
  const topProducts = topSellingProducts(period).slice(0,5);
  const rowsMethod = Object.keys(byMethod).map(m=>`<tr><td>${paymentLabel(m)}</td><td class="right">${fmtMoney(byMethod[m])}</td></tr>`).join('') || '<tr><td colspan="2" class="center">Sem vendas</td></tr>';
  const rowsTop = topProducts.map(p=>`<tr><td>${escapeHtml(p.nome)}</td><td class="right">${p.qtd}</td></tr>`).join('') || '<tr><td colspan="2" class="center">Sem vendas</td></tr>';
  const html = `
    ${storeHeaderHTML()}
    <div class="center bold">RESUMO DO PERÍODO</div>
    <div class="center small">${escapeHtml(reportPeriodLabel(reportPeriod, reportCustomStart, reportCustomEnd))}</div>
    <div class="center small">${fmtDate(nowISO())}</div>
    <div class="line"></div>
    <table>
      <tr><td>Vendas no período</td><td class="right">${period.length}</td></tr>
      <tr class="tot-row"><td>Faturamento</td><td class="right">${fmtMoney(totalVendas)}</td></tr>
    </table>
    <div class="line"></div>
    <div class="bold small">Formas de pagamento</div>
    <table>${rowsMethod}</table>
    <div class="line"></div>
    <div class="bold small">Produtos mais vendidos</div>
    <table>${rowsTop}</table>
    ${storeFooterHTML()}
  `;
  print80(html);
};

/* ---------------------------------------------------------------------- */
/* DASHBOARD                                                                */
/* ---------------------------------------------------------------------- */
function getPeriodSales(period){
  const now = new Date();
  return DB.sales.filter(s=>{
    const d = new Date(s.createdAt);
    if(period==='dia') return d.toDateString()===now.toDateString();
    if(period==='mes') return d.getFullYear()===now.getFullYear() && d.getMonth()===now.getMonth();
    return true;
  });
}
function topSellingProducts(sales){
  const map = {};
  sales.forEach(s=> s.items.forEach(it=>{
    if(!map[it.productId]) map[it.productId] = {nome:it.nome, qtd:0, receita:0};
    map[it.productId].qtd += it.qtd;
    map[it.productId].receita += it.subtotal;
  }));
  return Object.values(map).sort((a,b)=>b.qtd-a.qtd);
}

function renderDashboard(){
  const todaySales = getPeriodSales('dia');
  const monthSales = getPeriodSales('mes');
  const revenue = monthSales.reduce((a,s)=>a+s.total,0);
  const lowStock = DB.products.filter(p=>Number(p.estoque)<=Number(p.estoqueMin));

  document.getElementById('dashGreeting').textContent = 'Olá, ' + (currentUser?currentUser.nome.split(' ')[0]:'') + ' 👋';
  document.getElementById('dashDate').textContent = 'Aqui está o resumo da ' + (DB.settings.nomeFantasia||'sua loja') + ' hoje, ' + new Date().toLocaleDateString('pt-BR', {weekday:'long', day:'2-digit', month:'long'});
  document.getElementById('kpiRevenue').textContent = fmtMoney(revenue);
  document.getElementById('kpiSalesToday').textContent = todaySales.length;
  document.getElementById('kpiLowStock').textContent = lowStock.length;
  document.getElementById('kpiCustomers').textContent = DB.customers.length;

  // weekly chart (last 6 weeks, real data)
  const weekBuckets = [];
  const now = new Date();
  for(let i=5;i>=0;i--){
    const start = new Date(now); start.setDate(now.getDate() - (i*7+6));
    const end = new Date(now); end.setDate(now.getDate() - (i*7));
    const total = DB.sales.filter(s=>{ const d=new Date(s.createdAt); return d>=start && d<=end; }).reduce((a,s)=>a+s.total,0);
    weekBuckets.push(total);
  }
  const max = Math.max(1, ...weekBuckets);
  const chartEl = document.getElementById('dashWeekChart');
  if(weekBuckets.every(v=>v===0)){
    chartEl.innerHTML = '<div class="empty-state" style="padding:12px;">Ainda não há vendas registradas.</div>';
  } else {
    chartEl.innerHTML = weekBuckets.map((v,i)=>`
      <div class="bar-col"><div class="bar" style="height:${Math.max(4,(v/max*100))}%"></div><span>Sem ${i+1}</span></div>
    `).join('');
  }

  // category legend (real, from month sales)
  const catTotals = {};
  monthSales.forEach(s=> s.items.forEach(it=>{
    const prod = DB.products.find(p=>p.id===it.productId);
    const catId = prod ? prod.categoriaId : null;
    const cat = DB.categories.find(c=>c.id===catId);
    const key = cat ? cat.nome : 'Outros';
    catTotals[key] = (catTotals[key]||0) + it.subtotal;
  }));
  const legendEl = document.getElementById('dashCategoryLegend');
  const catEntries = Object.entries(catTotals).sort((a,b)=>b[1]-a[1]);
  if(!catEntries.length){
    legendEl.innerHTML = '<div class="empty-state" style="padding:12px;">Nenhuma venda este mês ainda.</div>';
  } else {
    const totalCat = catEntries.reduce((a,e)=>a+e[1],0);
    const colors = ['var(--olive)','var(--olive-light)','var(--amber)','var(--dark-green)','var(--gray-300)'];
    legendEl.innerHTML = catEntries.map(([nome,val],i)=>`
      <div class="legend-row"><span class="sw" style="background:${colors[i%colors.length]}"></span><div class="txt">${escapeHtml(nome)}<small>${fmtMoney(val)}</small></div><b>${Math.round(val/totalCat*100)}%</b></div>
    `).join('');
  }

  // recent sales table
  const recentBody = document.getElementById('recentSalesBody');
  const recent = DB.sales.slice(-8).reverse();
  if(!recent.length){
    recentBody.innerHTML = '<tr><td colspan="6" class="empty-state">Nenhuma venda registrada ainda. Vá em "Vendas (PDV)" para começar.</td></tr>';
  } else {
    recentBody.innerHTML = recent.map(s=>{
      const cust = s.customerId ? DB.customers.find(c=>c.id===s.customerId) : null;
      const statusTag = s.paymentMethod==='fiado' ? '<span class="tag low">Fiado</span>' : '<span class="tag ok">Pago</span>';
      return `<tr>
        <td data-label="Venda">#${escapeHtml(s.numero)}</td>
        <td data-label="Cliente">${escapeHtml(cust?cust.nome:'Consumidor final')}</td>
        <td data-label="Itens">${s.items.reduce((a,i)=>a+i.qtd,0)}</td>
        <td data-label="Total">${fmtMoney(s.total)}</td>
        <td data-label="Status">${statusTag}</td>
        <td><div class="row-actions"><button onclick="window.printReceipt('${s.id}')" title="Imprimir">🖨️</button></div></td>
      </tr>`;
    }).join('');
  }
}

/* ---------------------------------------------------------------------- */
/* CATEGORIES                                                              */
/* ---------------------------------------------------------------------- */
function renderCategories(){
  const cardsEl = document.getElementById('categoryCards');
  const bodyEl = document.getElementById('categoriesTableBody');
  if(!DB.categories.length){
    cardsEl.innerHTML = '';
    bodyEl.innerHTML = '<tr><td colspan="4" class="empty-state">Nenhuma categoria cadastrada. Clique em "Nova categoria" para começar.</td></tr>';
    return;
  }
  cardsEl.innerHTML = DB.categories.slice(0,4).map(c=>{
    const count = DB.products.filter(p=>p.categoriaId===c.id).length;
    return `<div class="card kpi"><div class="kpi-top"><div class="kpi-icon g">🏷️</div></div><h3>${count}</h3><p>${escapeHtml(c.nome)}</p></div>`;
  }).join('');
  bodyEl.innerHTML = DB.categories.map(c=>{
    const count = DB.products.filter(p=>p.categoriaId===c.id).length;
    return `<tr>
      <td data-label="Categoria">${escapeHtml(c.nome)}</td>
      <td data-label="Produtos">${count}</td>
      <td data-label="Última atualização">${fmtDateShort(c.updatedAt||c.createdAt)}</td>
      <td><div class="row-actions">
        <button onclick="window.editCategory('${c.id}')" title="Editar">✎</button>
        <button onclick="window.deleteCategory('${c.id}')" title="Excluir">🗑️</button>
      </div></td>
    </tr>`;
  }).join('');
}
window.saveCategory = function(){
  const id = document.getElementById('catId').value;
  const nome = document.getElementById('catNome').value.trim();
  if(!nome){ window.showToast('Informe o nome da categoria', true); return; }
  if(id){
    const cat = DB.categories.find(c=>c.id===id);
    cat.nome = nome; cat.updatedAt = nowISO();
    window.showToast('Categoria atualizada');
  } else {
    DB.categories.push({id:uid('cat'), nome, createdAt:nowISO()});
    window.showToast('Categoria criada');
  }
  persist();
  document.getElementById('catId').value=''; document.getElementById('catNome').value='';
  closeModal('modal-categoria');
  renderCategories(); renderProducts(); populateSelects();
};
window.editCategory = function(id){
  const cat = DB.categories.find(c=>c.id===id);
  if(!cat) return;
  document.getElementById('catId').value = cat.id;
  document.getElementById('catNome').value = cat.nome;
  document.getElementById('catModalTitle').textContent = 'Editar categoria';
  openModal('modal-categoria');
};
window.deleteCategory = function(id){
  const inUse = DB.products.some(p=>p.categoriaId===id);
  if(inUse){ window.showToast('Não é possível excluir: existem produtos nesta categoria', true); return; }
  if(!confirm('Excluir esta categoria?')) return;
  DB.categories = DB.categories.filter(c=>c.id!==id);
  persist(); renderCategories(); populateSelects();
  window.showToast('Categoria excluída');
};
// reset modal title/fields whenever opened fresh via the "+" button
document.addEventListener('DOMContentLoaded', ()=>{
  const catBtn = document.querySelector('[onclick="openModal(\'modal-categoria\')"]');
  if(catBtn) catBtn.addEventListener('click', ()=>{
    document.getElementById('catId').value=''; document.getElementById('catNome').value='';
    document.getElementById('catModalTitle').textContent='Nova categoria';
  });
});

/* ---------------------------------------------------------------------- */
/* PRODUCTS                                                                */
/* ---------------------------------------------------------------------- */
let productFilterCat = '';
let productSearch = '';

function renderProductChips(){
  const wrap = document.getElementById('productChips');
  let html = `<div class="chip ${productFilterCat===''?'active':''}" data-cat="">Todos</div>`;
  html += DB.categories.map(c=>`<div class="chip ${productFilterCat===c.id?'active':''}" data-cat="${c.id}">${escapeHtml(c.nome)}</div>`).join('');
  wrap.innerHTML = html;
  wrap.querySelectorAll('.chip').forEach(chip=>{
    chip.addEventListener('click', ()=>{
      wrap.querySelectorAll('.chip').forEach(c=>c.classList.remove('active'));
      chip.classList.add('active');
      productFilterCat = chip.dataset.cat;
      renderProducts();
    });
  });
}

function renderProducts(){
  renderProductChips();
  const body = document.getElementById('productsTableBody');
  let list = DB.products.slice();
  if(productFilterCat) list = list.filter(p=>p.categoriaId===productFilterCat);
  if(productSearch) list = list.filter(p=> (p.nome+p.sku).toLowerCase().includes(productSearch.toLowerCase()));

  document.getElementById('productsCount').textContent = `Mostrando ${list.length} produto(s)`;

  if(!DB.products.length){
    body.innerHTML = '<tr><td colspan="7" class="empty-state">Nenhum produto cadastrado. Clique em "Novo produto" para começar a montar seu catálogo.</td></tr>';
    return;
  }
  if(!list.length){
    body.innerHTML = '<tr><td colspan="7" class="empty-state">Nenhum produto encontrado com esse filtro.</td></tr>';
    return;
  }
  const isAdmin = window.currentUserRole === 'admin';
  body.innerHTML = list.map(p=>{
    const cat = DB.categories.find(c=>c.id===p.categoriaId);
    let statusTag = '<span class="tag ok">Em estoque</span>';
    if(Number(p.estoque)<=0) statusTag = '<span class="tag out">Sem estoque</span>';
    else if(Number(p.estoque)<=Number(p.estoqueMin)) statusTag = '<span class="tag low">Estoque baixo</span>';
    return `<tr>
      <td><div class="cell-main"><div class="thumb">${p.imagem?`<img src="${p.imagem}" style="width:100%;height:100%;object-fit:cover;border-radius:9px;">`:'📦'}</div><div class="t"><b>${escapeHtml(p.nome)}</b><small>${escapeHtml(p.barcode||'—')}</small></div></div></td>
      <td data-label="Categoria">${escapeHtml(cat?cat.nome:'—')}</td>
      <td data-label="SKU">${escapeHtml(p.sku||'—')}</td>
      <td data-label="Preço">${fmtMoney(p.preco)}</td>
      <td data-label="Estoque">${p.estoque}</td>
      <td data-label="Status">${statusTag}</td>
      <td>${isAdmin ? `<div class="row-actions">
        <button onclick="window.editProduct('${p.id}')" title="Editar">✎</button>
        <button onclick="window.deleteProduct('${p.id}')" title="Excluir">🗑️</button>
      </div>` : ''}</td>
    </tr>`;
  }).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const searchInput = document.getElementById('productSearchInput');
  if(searchInput) searchInput.addEventListener('input', e=>{ productSearch = e.target.value; renderProducts(); });
  const prodBtn = document.querySelector('[onclick="openModal(\'modal-produto\')"]');
  if(prodBtn) prodBtn.addEventListener('click', ()=>{
    ['prodId','prodNome','prodSku','prodBarcode','prodPreco','prodCusto','prodEstoque','prodEstoqueMin'].forEach(id=>document.getElementById(id).value='');
    document.getElementById('prodModalTitle').textContent='Novo produto';
    populateSelects();
  });
});
window.saveProduct = function(){
  if(window.currentUserRole !== 'admin'){ window.showToast('Você não tem permissão para editar produtos', true); closeModal('modal-produto'); return; }
  const id = document.getElementById('prodId').value;
  const nome = document.getElementById('prodNome').value.trim();
  const categoriaId = document.getElementById('prodCategoria').value;
  const fornecedorId = document.getElementById('prodFornecedor').value;
  const sku = document.getElementById('prodSku').value.trim();
  const barcode = document.getElementById('prodBarcode').value.trim();
  const preco = parseFloat(document.getElementById('prodPreco').value)||0;
  const custo = parseFloat(document.getElementById('prodCusto').value)||0;
  const estoque = parseInt(document.getElementById('prodEstoque').value)||0;
  const estoqueMin = parseInt(document.getElementById('prodEstoqueMin').value)||0;
  const fileInput = document.getElementById('prodImagemInput');

  if(!nome){ window.showToast('Informe o nome do produto', true); return; }
  if(preco<=0){ window.showToast('Informe um preço de venda válido', true); return; }

  const finish = (imagem)=>{
    if(id){
      const p = DB.products.find(x=>x.id===id);
      Object.assign(p, {nome,categoriaId,fornecedorId,sku,barcode,preco,custo,estoque,estoqueMin});
      if(imagem) p.imagem = imagem;
      window.showToast('Produto atualizado');
    } else {
      DB.products.push({id:uid('prod'),nome,categoriaId,fornecedorId,sku,barcode,preco,custo,estoque,estoqueMin,imagem:imagem||null,createdAt:nowISO()});
      window.showToast('Produto cadastrado');
    }
    persist();
    closeModal('modal-produto');
    renderProducts(); renderStock(); renderDashboard(); renderPdvGrid();
  };

  if(fileInput && fileInput.files && fileInput.files[0]){
    const reader = new FileReader();
    reader.onload = ()=> finish(reader.result);
    reader.readAsDataURL(fileInput.files[0]);
  } else {
    finish(null);
  }
};
window.editProduct = function(id){
  if(window.currentUserRole !== 'admin'){ window.showToast('Você não tem permissão para editar produtos', true); return; }
  const p = DB.products.find(x=>x.id===id);
  if(!p) return;
  populateSelects();
  document.getElementById('prodId').value = p.id;
  document.getElementById('prodNome').value = p.nome;
  document.getElementById('prodCategoria').value = p.categoriaId||'';
  document.getElementById('prodFornecedor').value = p.fornecedorId||'';
  document.getElementById('prodSku').value = p.sku||'';
  document.getElementById('prodBarcode').value = p.barcode||'';
  document.getElementById('prodPreco').value = p.preco;
  document.getElementById('prodCusto').value = p.custo;
  document.getElementById('prodEstoque').value = p.estoque;
  document.getElementById('prodEstoqueMin').value = p.estoqueMin;
  document.getElementById('prodModalTitle').textContent = 'Editar produto';
  openModal('modal-produto');
};
window.deleteProduct = function(id){
  if(window.currentUserRole !== 'admin'){ window.showToast('Você não tem permissão para excluir produtos', true); return; }
  if(!confirm('Excluir este produto? Essa ação não pode ser desfeita.')) return;
  DB.products = DB.products.filter(p=>p.id!==id);
  persist();
  renderProducts(); renderStock(); renderDashboard(); renderPdvGrid();
  window.showToast('Produto excluído');
};

/* ---------------------------------------------------------------------- */
/* STOCK                                                                   */
/* ---------------------------------------------------------------------- */
let stockFilter = 'todos';
function renderStock(){
  const totalUnits = DB.products.reduce((a,p)=>a+Number(p.estoque),0);
  const lowCount = DB.products.filter(p=>Number(p.estoque)>0 && Number(p.estoque)<=Number(p.estoqueMin)).length;
  const outCount = DB.products.filter(p=>Number(p.estoque)<=0).length;
  const totalValue = DB.products.reduce((a,p)=>a+Number(p.estoque)*Number(p.custo||p.preco),0);
  document.getElementById('stockTotalUnits').textContent = totalUnits;
  document.getElementById('stockLowCount').textContent = lowCount;
  document.getElementById('stockOutCount').textContent = outCount;
  document.getElementById('stockTotalValue').textContent = fmtMoney(totalValue);

  let list = DB.products.slice();
  if(stockFilter==='baixo') list = list.filter(p=>Number(p.estoque)>0 && Number(p.estoque)<=Number(p.estoqueMin));
  if(stockFilter==='esgotado') list = list.filter(p=>Number(p.estoque)<=0);

  const body = document.getElementById('stockTableBody');
  if(!DB.products.length){
    body.innerHTML = '<tr><td colspan="5" class="empty-state">Nenhum produto cadastrado ainda.</td></tr>';
    return;
  }
  if(!list.length){ body.innerHTML = '<tr><td colspan="5" class="empty-state">Nenhum item nesse filtro.</td></tr>'; return; }
  body.innerHTML = list.map(p=>{
    const pct = p.estoqueMin>0 ? Math.min(100, Math.round(Number(p.estoque)/Number(p.estoqueMin)*100)) : (Number(p.estoque)>0?100:0);
    let statusTag = '<span class="tag ok">OK</span>';
    if(Number(p.estoque)<=0) statusTag = '<span class="tag out">Esgotado</span>';
    else if(Number(p.estoque)<=Number(p.estoqueMin)) statusTag = '<span class="tag low">Baixo</span>';
    return `<tr>
      <td data-label="Produto">${escapeHtml(p.nome)}</td>
      <td data-label="Mín.">${p.estoqueMin}</td>
      <td data-label="Atual">${p.estoque}</td>
      <td data-label="Nível" style="width:140px"><div class="progress"><i style="width:${pct}%"></i></div></td>
      <td data-label="Status">${statusTag}</td>
    </tr>`;
  }).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const chipsWrap = document.getElementById('stockChips');
  if(chipsWrap) chipsWrap.querySelectorAll('.chip').forEach(chip=>{
    chip.addEventListener('click', ()=>{ stockFilter = chip.dataset.filter; renderStock(); });
  });
});
window.openStockModal = function(tipo){
  populateSelects();
  document.getElementById('ajusteTipo').value = tipo==='entrada' ? 'entrada' : 'saida';
  document.getElementById('ajusteQtd').value = '';
  document.getElementById('ajusteModalTitle').textContent = tipo==='entrada' ? 'Registrar entrada' : 'Ajustar estoque';
  openModal('modal-ajuste');
};
window.confirmStockAdjust = function(){
  const prodId = document.getElementById('ajusteProduto').value;
  const tipo = document.getElementById('ajusteTipo').value;
  const qtd = parseInt(document.getElementById('ajusteQtd').value);
  const motivo = document.getElementById('ajusteMotivo').value;
  if(!prodId){ window.showToast('Selecione um produto', true); return; }
  if(!qtd || qtd<=0){ window.showToast('Informe uma quantidade válida', true); return; }
  const p = DB.products.find(x=>x.id===prodId);
  if(tipo==='saida' && qtd>Number(p.estoque)){ window.showToast('Quantidade maior que o estoque atual', true); return; }
  p.estoque = Number(p.estoque) + (tipo==='entrada'? qtd : -qtd);
  DB.stockMovements.push({id:uid('mov'), productId:prodId, tipo, qtd, motivo, date:nowISO()});
  persist();
  closeModal('modal-ajuste');
  renderStock(); renderProducts(); renderDashboard(); renderPdvGrid();
  window.showToast('Estoque ajustado');
};

/* ---------------------------------------------------------------------- */
/* CUSTOMERS                                                               */
/* ---------------------------------------------------------------------- */
let customerFilterType='';
let customerSearch='';
function renderCustomers(){
  const chipsWrap = document.getElementById('customerChips');
  chipsWrap.querySelectorAll('.chip').forEach(chip=>{
    chip.onclick = ()=>{
      chipsWrap.querySelectorAll('.chip').forEach(c=>c.classList.remove('active'));
      chip.classList.add('active');
      customerFilterType = chip.dataset.type;
      renderCustomers();
    };
  });
  let list = DB.customers.slice();
  if(customerFilterType) list = list.filter(c=>c.tipo===customerFilterType);
  if(customerSearch) list = list.filter(c=>c.nome.toLowerCase().includes(customerSearch.toLowerCase()));

  const body = document.getElementById('customersTableBody');
  if(!DB.customers.length){
    body.innerHTML = '<tr><td colspan="7" class="empty-state">Nenhum cliente cadastrado. Clique em "Novo cliente" para começar.</td></tr>';
    return;
  }
  if(!list.length){ body.innerHTML = '<tr><td colspan="7" class="empty-state">Nenhum cliente encontrado.</td></tr>'; return; }
  body.innerHTML = list.map(c=>{
    const saldoHtml = c.saldoFiado>0
      ? `<span class="tag low">${fmtMoney(c.saldoFiado)}</span>`
      : `<span class="tag ok">R$ 0,00</span>`;
    return `<tr>
      <td><div class="cell-main"><div class="thumb">👤</div><div class="t"><b>${escapeHtml(c.nome)}</b><small>${c.tipo==='produtor'?'Produtor rural':c.tipo==='revenda'?'Revenda':'Pessoa física'}</small></div></div></td>
      <td data-label="Contato">${escapeHtml(c.telefone||'—')}</td>
      <td data-label="Cidade">${escapeHtml(c.cidade||'—')}</td>
      <td data-label="Compras">${c.comprasCount||0}</td>
      <td data-label="Total gasto">${fmtMoney(c.totalGasto||0)}</td>
      <td data-label="Saldo fiado">${saldoHtml}</td>
      <td><div class="row-actions">
        ${c.saldoFiado>0?`<button onclick="window.openFiadoModal('${c.id}')" title="Receber pagamento">💰</button>`:''}
        <button onclick="window.printFiadoStatement('${c.id}')" title="Imprimir extrato">🖨️</button>
        <button onclick="window.editCustomer('${c.id}')" title="Editar">✎</button>
        <button onclick="window.deleteCustomer('${c.id}')" title="Excluir">🗑️</button>
      </div></td>
    </tr>`;
  }).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const s = document.getElementById('customerSearchInput');
  if(s) s.addEventListener('input', e=>{ customerSearch = e.target.value; renderCustomers(); });
  const btn = document.querySelector('[onclick="openModal(\'modal-cliente\')"]');
  if(btn) btn.addEventListener('click', ()=>{
    ['custId','custNome','custTelefone','custEmail','custCidade'].forEach(id=>document.getElementById(id).value='');
    document.getElementById('custModalTitle').textContent='Novo cliente';
  });
});
window.saveCustomer = function(){
  const id = document.getElementById('custId').value;
  const nome = document.getElementById('custNome').value.trim();
  const tipo = document.getElementById('custTipo').value;
  const telefone = document.getElementById('custTelefone').value.trim();
  const email = document.getElementById('custEmail').value.trim();
  const cidade = document.getElementById('custCidade').value.trim();
  if(!nome){ window.showToast('Informe o nome do cliente', true); return; }
  if(id){
    Object.assign(DB.customers.find(c=>c.id===id), {nome,tipo,telefone,email,cidade});
    window.showToast('Cliente atualizado');
  } else {
    DB.customers.push({id:uid('cust'),nome,tipo,telefone,email,cidade,saldoFiado:0,totalGasto:0,comprasCount:0,createdAt:nowISO()});
    window.showToast('Cliente cadastrado');
  }
  persist();
  closeModal('modal-cliente');
  renderCustomers(); renderDashboard(); populateSelects();
};
window.editCustomer = function(id){
  const c = DB.customers.find(x=>x.id===id);
  if(!c) return;
  document.getElementById('custId').value=c.id;
  document.getElementById('custNome').value=c.nome;
  document.getElementById('custTipo').value=c.tipo;
  document.getElementById('custTelefone').value=c.telefone;
  document.getElementById('custEmail').value=c.email;
  document.getElementById('custCidade').value=c.cidade;
  document.getElementById('custModalTitle').textContent='Editar cliente';
  openModal('modal-cliente');
};
window.deleteCustomer = function(id){
  const c = DB.customers.find(x=>x.id===id);
  if(c && c.saldoFiado>0){ window.showToast('Não é possível excluir: cliente possui fiado em aberto', true); return; }
  if(!confirm('Excluir este cliente?')) return;
  DB.customers = DB.customers.filter(x=>x.id!==id);
  persist(); renderCustomers(); populateSelects();
  window.showToast('Cliente excluído');
};
window.openFiadoModal = function(customerId){
  const c = DB.customers.find(x=>x.id===customerId);
  if(!c) return;
  document.getElementById('fiadoCustId').value = c.id;
  document.getElementById('fiadoCustNome').textContent = c.nome;
  document.getElementById('fiadoSaldoAtual').textContent = fmtMoney(c.saldoFiado);
  document.getElementById('fiadoValor').value = '';
  openModal('modal-fiado');
};
window.confirmFiadoPayment = function(){
  const custId = document.getElementById('fiadoCustId').value;
  const valor = parseFloat(document.getElementById('fiadoValor').value);
  const forma = document.getElementById('fiadoForma').value;
  const c = DB.customers.find(x=>x.id===custId);
  if(!c) return;
  if(!valor || valor<=0){ window.showToast('Informe um valor válido', true); return; }
  if(valor > c.saldoFiado){ window.showToast('Valor maior que o saldo devedor', true); return; }
  c.saldoFiado -= valor;
  DB.fiadoPayments.push({id:uid('pay'), customerId:custId, valor, forma, date:nowISO()});
  persist();
  closeModal('modal-fiado');
  renderCustomers(); renderDashboard();
  window.showToast('Pagamento registrado');
  window.printFiadoStatement(custId);
};

/* ---------------------------------------------------------------------- */
/* SUPPLIERS                                                               */
/* ---------------------------------------------------------------------- */
function renderSuppliers(){
  const body = document.getElementById('suppliersTableBody');
  document.getElementById('suppliersCount').textContent = `${DB.suppliers.length} fornecedor(es)`;
  if(!DB.suppliers.length){
    body.innerHTML = '<tr><td colspan="6" class="empty-state">Nenhum fornecedor cadastrado. Clique em "Novo fornecedor" para começar.</td></tr>';
    return;
  }
  body.innerHTML = DB.suppliers.map(s=>`
    <tr>
      <td data-label="Fornecedor">${escapeHtml(s.nome)}</td>
      <td data-label="CNPJ">${escapeHtml(s.cnpj||'—')}</td>
      <td data-label="Categoria fornecida">${escapeHtml(s.categoria||'—')}</td>
      <td data-label="Prazo médio">${s.prazo?s.prazo+' dias':'—'}</td>
      <td data-label="Status"><span class="tag ${s.ativo?'ok':'neutral'}">${s.ativo?'Ativo':'Inativo'}</span></td>
      <td><div class="row-actions">
        <button onclick="window.editSupplier('${s.id}')" title="Editar">✎</button>
        <button onclick="window.deleteSupplier('${s.id}')" title="Excluir">🗑️</button>
      </div></td>
    </tr>
  `).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const btn = document.querySelector('[onclick="openModal(\'modal-fornecedor\')"]');
  if(btn) btn.addEventListener('click', ()=>{
    ['suppId','suppNome','suppCnpj','suppTelefone','suppEmail','suppCategoria','suppPrazo'].forEach(id=>document.getElementById(id).value='');
    document.getElementById('suppModalTitle').textContent='Novo fornecedor';
  });
});
window.saveSupplier = function(){
  const id = document.getElementById('suppId').value;
  const nome = document.getElementById('suppNome').value.trim();
  const cnpj = document.getElementById('suppCnpj').value.trim();
  const telefone = document.getElementById('suppTelefone').value.trim();
  const email = document.getElementById('suppEmail').value.trim();
  const categoria = document.getElementById('suppCategoria').value.trim();
  const prazo = parseInt(document.getElementById('suppPrazo').value)||0;
  if(!nome){ window.showToast('Informe o nome do fornecedor', true); return; }
  if(id){
    Object.assign(DB.suppliers.find(s=>s.id===id), {nome,cnpj,telefone,email,categoria,prazo});
    window.showToast('Fornecedor atualizado');
  } else {
    DB.suppliers.push({id:uid('supp'),nome,cnpj,telefone,email,categoria,prazo,ativo:true,createdAt:nowISO()});
    window.showToast('Fornecedor cadastrado');
  }
  persist();
  closeModal('modal-fornecedor');
  renderSuppliers(); populateSelects();
};
window.editSupplier = function(id){
  const s = DB.suppliers.find(x=>x.id===id);
  if(!s) return;
  document.getElementById('suppId').value=s.id;
  document.getElementById('suppNome').value=s.nome;
  document.getElementById('suppCnpj').value=s.cnpj;
  document.getElementById('suppTelefone').value=s.telefone;
  document.getElementById('suppEmail').value=s.email;
  document.getElementById('suppCategoria').value=s.categoria;
  document.getElementById('suppPrazo').value=s.prazo;
  document.getElementById('suppModalTitle').textContent='Editar fornecedor';
  openModal('modal-fornecedor');
};
window.deleteSupplier = function(id){
  const inUse = DB.products.some(p=>p.fornecedorId===id);
  if(inUse){ window.showToast('Não é possível excluir: existem produtos deste fornecedor', true); return; }
  if(!confirm('Excluir este fornecedor?')) return;
  DB.suppliers = DB.suppliers.filter(s=>s.id!==id);
  persist(); renderSuppliers(); populateSelects();
  window.showToast('Fornecedor excluído');
};

/* ---------------------------------------------------------------------- */
/* EMPLOYEES                                                               */
/* ---------------------------------------------------------------------- */
function renderEmployees(){
  const body = document.getElementById('employeesTableBody');
  document.getElementById('employeesCount').textContent = `${DB.users.length} pessoa(s) na equipe`;
  body.innerHTML = DB.users.map(u=>`
    <tr>
      <td data-label="Funcionário">${escapeHtml(u.nome)}</td>
      <td data-label="Cargo">${u.cargo==='admin'?'Administrador':'Funcionário (caixa)'}</td>
      <td data-label="E-mail">${escapeHtml(u.email)}</td>
      <td data-label="Status"><span class="tag ${u.ativo?'ok':'neutral'}">${u.ativo?'Ativo':'Inativo'}</span></td>
      <td><div class="row-actions">
        ${u.id!==currentUser.id?`<button onclick="window.toggleEmployee('${u.id}')" title="${u.ativo?'Desativar':'Ativar'}">${u.ativo?'⏸️':'▶️'}</button>`:''}
        ${(u.id!==currentUser.id && DB.users.filter(x=>x.ativo).length>1)?`<button onclick="window.deleteEmployee('${u.id}')" title="Excluir">🗑️</button>`:''}
      </div></td>
    </tr>
  `).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const btn = document.querySelector('[onclick="openModal(\'modal-funcionario\')"]');
  if(btn) btn.addEventListener('click', ()=>{
    ['empNome','empEmail','empSenha','empTelefone'].forEach(id=>document.getElementById(id).value='');
  });
});
window.saveEmployee = function(){
  const nome = document.getElementById('empNome').value.trim();
  const email = document.getElementById('empEmail').value.trim().toLowerCase();
  const senha = document.getElementById('empSenha').value;
  const telefone = document.getElementById('empTelefone').value.trim();
  const cargo = document.getElementById('empCargo').value;
  if(!nome||!email){ window.showToast('Preencha nome e e-mail', true); return; }
  if(senha.length<6){ window.showToast('A senha provisória deve ter no mínimo 6 caracteres', true); return; }
  if(DB.users.some(u=>u.email.toLowerCase()===email)){ window.showToast('Já existe um usuário com esse e-mail', true); return; }
  DB.users.push({id:uid('user'),nome,email,senha:hashPass(senha),telefone,cargo,ativo:true,createdAt:nowISO()});
  persist();
  closeModal('modal-funcionario');
  renderEmployees();
  window.showToast('Funcionário cadastrado');
};
window.toggleEmployee = function(id){
  const u = DB.users.find(x=>x.id===id);
  if(!u) return;
  u.ativo = !u.ativo;
  persist(); renderEmployees();
  window.showToast(u.ativo?'Funcionário ativado':'Funcionário desativado');
};
window.deleteEmployee = function(id){
  if(!confirm('Excluir este funcionário?')) return;
  DB.users = DB.users.filter(u=>u.id!==id);
  persist(); renderEmployees();
  window.showToast('Funcionário excluído');
};

/* ---------------------------------------------------------------------- */
/* PDV / VENDAS                                                            */
/* ---------------------------------------------------------------------- */
let cart = []; // {productId, nome, preco, qtd}
let pdvDiscount = 0;
let pdvSelectedCustomer = null;
let pdvSearch = '';

function renderPdvGrid(){
  const grid = document.getElementById('pdvProductGrid');
  let list = DB.products.filter(p=>Number(p.estoque)>0);
  if(pdvSearch) list = list.filter(p=> (p.nome+p.sku+p.barcode).toLowerCase().includes(pdvSearch.toLowerCase()));
  if(!DB.products.length){
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">Cadastre produtos em "Produtos" para começar a vender.</div>';
    return;
  }
  if(!list.length){
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">Nenhum produto disponível encontrado.</div>';
    return;
  }
  grid.innerHTML = list.map(p=>`
    <div class="prod-card" onclick="window.addToCart('${p.id}')">
      <div class="ic">${p.imagem?`<img src="${p.imagem}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;">`:'📦'}</div>
      <b>${escapeHtml(p.nome)}</b>
      <span>${p.estoque} em estoque</span>
      <div class="price">${fmtMoney(p.preco)}</div>
    </div>
  `).join('');
}
document.addEventListener('DOMContentLoaded', ()=>{
  const s = document.getElementById('pdvSearchInput');
  if(s) s.addEventListener('input', e=>{ pdvSearch = e.target.value; renderPdvGrid(); });
});
window.addToCart = function(productId){
  const p = DB.products.find(x=>x.id===productId);
  if(!p) return;
  const existing = cart.find(c=>c.productId===productId);
  const qtyInCart = existing?existing.qtd:0;
  if(qtyInCart+1 > Number(p.estoque)){ window.showToast('Estoque insuficiente', true); return; }
  if(existing) existing.qtd += 1;
  else cart.push({productId, nome:p.nome, preco:p.preco, qtd:1});
  renderCart();
};
window.changeCartQty = function(productId, delta){
  const item = cart.find(c=>c.productId===productId);
  if(!item) return;
  const p = DB.products.find(x=>x.id===productId);
  const newQty = item.qtd + delta;
  if(newQty<=0){ cart = cart.filter(c=>c.productId!==productId); }
  else if(newQty > Number(p.estoque)){ window.showToast('Estoque insuficiente', true); return; }
  else item.qtd = newQty;
  renderCart();
};
function renderCart(){
  const container = document.getElementById('cartItemsContainer');
  if(!cart.length){
    container.innerHTML = '<div style="text-align:center;color:var(--gray-500);padding:20px 0;">Carrinho vazio</div>';
  } else {
    container.innerHTML = cart.map(c=>`
      <div class="cart-item">
        <div class="t"><b>${escapeHtml(c.nome)}</b><span>${fmtMoney(c.preco)} un.</span></div>
        <div class="qty">
          <button onclick="window.changeCartQty('${c.productId}',-1)">−</button>
          <span>${c.qtd}</span>
          <button onclick="window.changeCartQty('${c.productId}',1)">+</button>
        </div>
        <div class="amt">${fmtMoney(c.preco*c.qtd)}</div>
      </div>
    `).join('');
  }
  const subtotal = cart.reduce((a,c)=>a+c.preco*c.qtd,0);
  const total = Math.max(0, subtotal - pdvDiscount);
  document.getElementById('pdvSubtotal').textContent = fmtMoney(subtotal);
  document.getElementById('pdvDiscount').textContent = fmtMoney(pdvDiscount)+' ✎';
  document.getElementById('pdvTotal').textContent = fmtMoney(total);
}
window.promptDiscount = function(){
  const subtotal = cart.reduce((a,c)=>a+c.preco*c.qtd,0);
  const val = prompt('Valor do desconto em R$:', pdvDiscount||0);
  if(val===null) return;
  const num = parseFloat(val.replace(',','.'));
  if(isNaN(num) || num<0){ window.showToast('Valor inválido', true); return; }
  if(num>subtotal){ window.showToast('Desconto maior que o subtotal', true); return; }
  pdvDiscount = num;
  renderCart();
};
window.setPdvCustomer = function(){
  const input = document.getElementById('pdvCustomerInput').value.trim();
  const cust = DB.customers.find(c=>c.nome===input);
  if(!cust){ window.showToast('Cliente não encontrado na lista', true); return; }
  pdvSelectedCustomer = cust.id;
  document.getElementById('pdvCustomerName').textContent = cust.nome;
  closeModal('modal-novo');
};
function refreshCustomerDatalist(){
  const dl = document.getElementById('customerDatalist');
  dl.innerHTML = DB.customers.map(c=>`<option value="${escapeHtml(c.nome)}">`).join('');
}
window.openFinalizeSale = function(){
  if(!cart.length){ window.showToast('Adicione produtos ao carrinho', true); return; }
  const activePay = document.querySelector('.pdv-pay .pay-opt.active');
  const method = activePay ? activePay.dataset.method : 'cartao';
  if(method==='fiado' && !pdvSelectedCustomer){ window.showToast('Selecione um cliente para vender fiado', true); return; }
  const subtotal = cart.reduce((a,c)=>a+c.preco*c.qtd,0);
  const total = Math.max(0, subtotal - pdvDiscount);
  document.getElementById('modalVendaTotal').textContent = fmtMoney(total);
  document.getElementById('modalVendaPayment').value = method;
  openModal('modal-venda');
};
window.finalizeSale = function(){
  const method = document.getElementById('modalVendaPayment').value;
  if(method==='fiado' && !pdvSelectedCustomer){ window.showToast('Selecione um cliente para vender fiado', true); return; }
  const subtotal = cart.reduce((a,c)=>a+c.preco*c.qtd,0);
  const total = Math.max(0, subtotal - pdvDiscount);

  // validate stock again
  for(const item of cart){
    const p = DB.products.find(x=>x.id===item.productId);
    if(!p || item.qtd > Number(p.estoque)){ window.showToast('Estoque insuficiente para '+item.nome, true); return; }
  }

  DB.saleCounter = (DB.saleCounter||0) + 1;
  const sale = {
    id: uid('sale'),
    numero: String(DB.saleCounter).padStart(4,'0'),
    customerId: pdvSelectedCustomer,
    items: cart.map(c=>({productId:c.productId, nome:c.nome, qtd:c.qtd, precoUnit:c.preco, subtotal:c.preco*c.qtd})),
    subtotal, desconto: pdvDiscount, total,
    paymentMethod: method,
    status: method==='fiado' ? 'fiado_aberto' : 'pago',
    createdAt: nowISO()
  };
  DB.sales.push(sale);

  // decrement stock
  cart.forEach(item=>{
    const p = DB.products.find(x=>x.id===item.productId);
    p.estoque = Number(p.estoque) - item.qtd;
    DB.stockMovements.push({id:uid('mov'), productId:item.productId, tipo:'saida', qtd:item.qtd, motivo:'Venda #'+sale.numero, date:nowISO()});
  });

  // update customer
  if(pdvSelectedCustomer){
    const cust = DB.customers.find(c=>c.id===pdvSelectedCustomer);
    cust.totalGasto = (cust.totalGasto||0) + total;
    cust.comprasCount = (cust.comprasCount||0) + 1;
    if(method==='fiado') cust.saldoFiado = (cust.saldoFiado||0) + total;
  }

  persist();
  closeModal('modal-venda');
  cart = []; pdvDiscount = 0; pdvSelectedCustomer = null;
  document.getElementById('pdvCustomerName').textContent = 'Selecionar cliente';
  renderCart(); renderPdvGrid(); renderProducts(); renderStock(); renderDashboard(); renderCustomers();
  window.showToast('Venda finalizada com sucesso');
  window.printReceipt(sale.id);
};

/* ---------------------------------------------------------------------- */
/* REPORTS                                                                 */
/* ---------------------------------------------------------------------- */
let reportKind = 'vendas';
let reportPeriod = 'mes';
let reportCustomStart = null;
let reportCustomEnd = null;

// Tabs whose data is inherently time-based and respond to the period filter.
// "estoque" and "clientes" show current snapshots and are not filtered by period.
const REPORT_TIME_BASED_TABS = ['vendas','financeiro'];

function getReportRange(period, customStart, customEnd){
  const now = new Date();
  let start = null, end = null;
  switch(period){
    case 'hoje':
      start = new Date(now); start.setHours(0,0,0,0);
      end = new Date(now); end.setHours(23,59,59,999);
      break;
    case 'semana':
      start = new Date(now); start.setDate(now.getDate()-6); start.setHours(0,0,0,0);
      end = new Date(now); end.setHours(23,59,59,999);
      break;
    case 'mes':
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0,0,0,0);
      end = new Date(now.getFullYear(), now.getMonth()+1, 0, 23,59,59,999);
      break;
    case 'ano':
      start = new Date(now.getFullYear(), 0, 1, 0,0,0,0);
      end = new Date(now.getFullYear(), 11, 31, 23,59,59,999);
      break;
    case 'tudo':
      start = null; end = null;
      break;
    case 'custom':
      start = customStart ? new Date(customStart+'T00:00:00') : null;
      end = customEnd ? new Date(customEnd+'T23:59:59') : null;
      break;
    default:
      start = null; end = null;
  }
  return {start, end};
}
function getReportSales(period, customStart, customEnd){
  const {start, end} = getReportRange(period, customStart, customEnd);
  return DB.sales.filter(s=>{
    const d = new Date(s.createdAt);
    if(start && d < start) return false;
    if(end && d > end) return false;
    return true;
  });
}
function reportPeriodLabel(period, customStart, customEnd){
  const now = new Date();
  switch(period){
    case 'hoje': return 'Hoje, ' + now.toLocaleDateString('pt-BR');
    case 'semana': return 'Últimos 7 dias';
    case 'mes': return 'Este mês · ' + now.toLocaleDateString('pt-BR',{month:'long',year:'numeric'});
    case 'ano': return 'Este ano · ' + now.getFullYear();
    case 'tudo': return 'Todo o período (histórico completo)';
    case 'custom': {
      if(!customStart && !customEnd) return 'Personalizado (selecione as datas)';
      const s = customStart ? new Date(customStart+'T00:00:00').toLocaleDateString('pt-BR') : 'início';
      const e = customEnd ? new Date(customEnd+'T00:00:00').toLocaleDateString('pt-BR') : 'hoje';
      return 'De ' + s + ' até ' + e;
    }
    default: return '';
  }
}

// Picks a sensible time granularity for the chart based on the span of the
// selected period, so "Hoje" shows hours, "Este ano" shows months, etc.
function reportGranularity(period, sales, customStart, customEnd){
  if(period==='hoje') return 'hour';
  if(period==='semana' || period==='mes') return 'day';
  if(period==='ano') return 'month';
  let start, end = new Date();
  if(period==='tudo'){
    if(!sales.length) return 'month';
    const times = sales.map(s=>new Date(s.createdAt).getTime());
    start = new Date(Math.min(...times));
  } else { // custom
    start = customStart ? new Date(customStart+'T00:00:00') : (sales.length ? new Date(Math.min(...sales.map(s=>new Date(s.createdAt).getTime()))) : new Date());
    end = customEnd ? new Date(customEnd+'T23:59:59') : new Date();
  }
  const spanDays = Math.max(1, (end - start) / 86400000);
  if(spanDays <= 1) return 'hour';
  if(spanDays <= 45) return 'day';
  if(spanDays <= 730) return 'month';
  return 'year';
}
function bucketLabel(d, granularity){
  if(granularity==='hour') return String(d.getHours()).padStart(2,'0')+'h';
  if(granularity==='day') return d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'});
  if(granularity==='month') return d.toLocaleDateString('pt-BR',{month:'short',year:'2-digit'}).replace('.','');
  if(granularity==='year') return String(d.getFullYear());
  return '';
}
function bucketSortKey(d, granularity){
  if(granularity==='hour') return d.getHours();
  if(granularity==='day') return d.getFullYear()*10000 + (d.getMonth()+1)*100 + d.getDate();
  if(granularity==='month') return d.getFullYear()*100 + d.getMonth();
  if(granularity==='year') return d.getFullYear();
  return 0;
}
function buildChartBuckets(sales, granularity){
  const map = {};
  sales.forEach(s=>{
    const d = new Date(s.createdAt);
    const key = bucketSortKey(d, granularity);
    if(!map[key]) map[key] = {label: bucketLabel(d, granularity), value:0, key};
    map[key].value += s.total;
  });
  return Object.values(map).sort((a,b)=>a.key-b.key);
}
function renderBarChart(buckets, emptyMsg){
  if(!buckets.length) return `<div class="empty-state">${emptyMsg}</div>`;
  const max = Math.max(...buckets.map(b=>b.value), 1);
  return buckets.map(b=>`<div class="bar-col"><div class="bar" style="height:${Math.max(4,b.value/max*100)}%"></div><span>${escapeHtml(b.label)}</span></div>`).join('');
}
function updateReportKPIs(sales){
  const revenue = sales.reduce((a,s)=>a+s.total,0);
  const count = sales.length;
  const ticket = count ? revenue/count : 0;
  const items = sales.reduce((a,s)=>a + s.items.reduce((x,it)=>x+Number(it.qtd),0), 0);
  const elRevenue = document.getElementById('repKpiRevenue');
  const elCount = document.getElementById('repKpiCount');
  const elTicket = document.getElementById('repKpiTicket');
  const elItems = document.getElementById('repKpiItems');
  if(elRevenue) elRevenue.textContent = fmtMoney(revenue);
  if(elCount) elCount.textContent = count;
  if(elTicket) elTicket.textContent = fmtMoney(ticket);
  if(elItems) elItems.textContent = items;
}

function renderReports(kind){
  kind = kind || reportKind || 'vendas';
  reportKind = kind;

  const filterBar = document.getElementById('reportFilterBar');
  const kpisEl = document.getElementById('reportKpis');
  const timeBased = REPORT_TIME_BASED_TABS.includes(kind);
  if(filterBar) filterBar.style.display = timeBased ? '' : 'none';
  if(kpisEl) kpisEl.style.display = timeBased ? '' : 'none';

  const periodSales = timeBased ? getReportSales(reportPeriod, reportCustomStart, reportCustomEnd) : DB.sales.slice();
  if(timeBased){
    const lbl = document.getElementById('reportPeriodDisplay');
    if(lbl) lbl.textContent = reportPeriodLabel(reportPeriod, reportCustomStart, reportCustomEnd);
    updateReportKPIs(periodSales);
  }

  const chartTitle = document.getElementById('reportChartTitle');
  const chartSub = document.getElementById('reportChartSub');
  const chartEl = document.getElementById('reportChart');
  const legendTitle = document.getElementById('reportLegendTitle');
  const legendEl = document.getElementById('reportLegend');
  const tableTitle = document.getElementById('reportTableTitle');
  const tableHead = document.getElementById('reportTableHead');
  const tableBody = document.getElementById('reportTableBody');

  if(kind==='vendas'){
    chartTitle.textContent='Vendas no período'; chartSub.textContent=reportPeriodLabel(reportPeriod, reportCustomStart, reportCustomEnd);
    const granularity = reportGranularity(reportPeriod, periodSales, reportCustomStart, reportCustomEnd);
    const buckets = buildChartBuckets(periodSales, granularity);
    chartEl.innerHTML = renderBarChart(buckets, 'Sem vendas no período selecionado.');

    legendTitle.textContent='Formas de pagamento'; legendSub_safe('Distribuição do período');
    const byMethod={}; periodSales.forEach(s=>byMethod[s.paymentMethod]=(byMethod[s.paymentMethod]||0)+s.total);
    const totalM = Object.values(byMethod).reduce((a,b)=>a+b,0)||1;
    legendEl.innerHTML = Object.entries(byMethod).length ? Object.entries(byMethod).map(([m,v])=>`<div class="legend-row"><span class="sw" style="background:var(--olive)"></span><div class="txt">${paymentLabel(m)}</div><b>${Math.round(v/totalM*100)}%</b></div>`).join('') : '<div class="empty-state">Sem dados.</div>';

    tableTitle.textContent='Produtos mais vendidos no período';
    tableHead.innerHTML = '<tr><th>Produto</th><th>Categoria</th><th>Qtd. vendida</th><th>Receita</th></tr>';
    const top = topSellingProducts(periodSales);
    tableBody.innerHTML = top.length ? top.map(p=>{
      const prod = DB.products.find(x=>x.nome===p.nome);
      const cat = prod ? DB.categories.find(c=>c.id===prod.categoriaId) : null;
      return `<tr><td data-label="Produto">${escapeHtml(p.nome)}</td><td data-label="Categoria">${escapeHtml(cat?cat.nome:'—')}</td><td data-label="Qtd. vendida">${p.qtd}</td><td data-label="Receita">${fmtMoney(p.receita)}</td></tr>`;
    }).join('') : '<tr><td colspan="4" class="empty-state">Nenhuma venda registrada no período selecionado.</td></tr>';
  }

  else if(kind==='estoque'){
    chartTitle.textContent='Distribuição do estoque'; chartSub.textContent='Unidades por categoria (posição atual)';
    const byCat={};
    DB.products.forEach(p=>{ const cat=DB.categories.find(c=>c.id===p.categoriaId); const key=cat?cat.nome:'Sem categoria'; byCat[key]=(byCat[key]||0)+Number(p.estoque); });
    const entries = Object.entries(byCat);
    if(!entries.length){ chartEl.innerHTML = '<div class="empty-state">Nenhum produto cadastrado.</div>'; }
    else { const max=Math.max(...entries.map(e=>e[1]),1); chartEl.innerHTML = entries.map(([k,v])=>`<div class="bar-col"><div class="bar" style="height:${Math.max(4,v/max*100)}%"></div><span>${escapeHtml(k)}</span></div>`).join(''); }
    legendTitle.textContent='Situação do estoque'; legendSub_safe('Visão geral (posição atual)');
    const low = DB.products.filter(p=>Number(p.estoque)>0 && Number(p.estoque)<=Number(p.estoqueMin)).length;
    const out = DB.products.filter(p=>Number(p.estoque)<=0).length;
    const ok = DB.products.length - low - out;
    legendEl.innerHTML = `
      <div class="legend-row"><span class="sw" style="background:var(--olive)"></span><div class="txt">Normal</div><b>${ok}</b></div>
      <div class="legend-row"><span class="sw" style="background:var(--amber)"></span><div class="txt">Baixo</div><b>${low}</b></div>
      <div class="legend-row"><span class="sw" style="background:var(--red)"></span><div class="txt">Esgotado</div><b>${out}</b></div>`;
    tableTitle.textContent='Itens com estoque baixo ou esgotado';
    tableHead.innerHTML = '<tr><th>Produto</th><th>Estoque atual</th><th>Mínimo</th><th>Status</th></tr>';
    const alertList = DB.products.filter(p=>Number(p.estoque)<=Number(p.estoqueMin));
    tableBody.innerHTML = alertList.length ? alertList.map(p=>`<tr><td data-label="Produto">${escapeHtml(p.nome)}</td><td data-label="Estoque atual">${p.estoque}</td><td data-label="Mínimo">${p.estoqueMin}</td><td data-label="Status">${Number(p.estoque)<=0?'<span class="tag out">Esgotado</span>':'<span class="tag low">Baixo</span>'}</td></tr>`).join('') : '<tr><td colspan="4" class="empty-state">Nenhum item em alerta.</td></tr>';
  }

  else if(kind==='financeiro'){
    chartTitle.textContent='Faturamento no período'; chartSub.textContent=reportPeriodLabel(reportPeriod, reportCustomStart, reportCustomEnd);
    const granularity = reportGranularity(reportPeriod, periodSales, reportCustomStart, reportCustomEnd);
    const buckets = buildChartBuckets(periodSales, granularity);
    chartEl.innerHTML = renderBarChart(buckets, 'Sem faturamento no período selecionado.');

    legendTitle.textContent='Fiado em aberto'; legendSub_safe('Saldo devedor atual · não filtrado por período');
    const fiadoCustomers = DB.customers.filter(c=>c.saldoFiado>0).sort((a,b)=>b.saldoFiado-a.saldoFiado);
    legendEl.innerHTML = fiadoCustomers.length ? fiadoCustomers.slice(0,6).map(c=>`<div class="legend-row"><span class="sw" style="background:var(--red)"></span><div class="txt">${escapeHtml(c.nome)}</div><b>${fmtMoney(c.saldoFiado)}</b></div>`).join('') : '<div class="empty-state">Nenhum fiado em aberto.</div>';
    tableTitle.textContent='Extrato de fiados em aberto';
    tableHead.innerHTML = '<tr><th>Cliente</th><th>Telefone</th><th>Saldo devedor</th><th></th></tr>';
    tableBody.innerHTML = fiadoCustomers.length ? fiadoCustomers.map(c=>`<tr><td data-label="Cliente">${escapeHtml(c.nome)}</td><td data-label="Telefone">${escapeHtml(c.telefone||'—')}</td><td data-label="Saldo devedor">${fmtMoney(c.saldoFiado)}</td><td><div class="row-actions"><button onclick="window.printFiadoStatement('${c.id}')" title="Imprimir">🖨️</button><button onclick="window.openFiadoModal('${c.id}')" title="Receber">💰</button></div></td></tr>`).join('') : '<tr><td colspan="4" class="empty-state">Nenhum fiado em aberto.</td></tr>';
  }

  else if(kind==='clientes'){
    chartTitle.textContent='Clientes por tipo'; chartSub.textContent='Distribuição da base de clientes (total cadastrado)';
    const byType={produtor:0,fisica:0,revenda:0};
    DB.customers.forEach(c=>byType[c.tipo]=(byType[c.tipo]||0)+1);
    const entries=Object.entries(byType);
    chartEl.innerHTML = DB.customers.length ? entries.map(([k,v])=>`<div class="bar-col"><div class="bar" style="height:${Math.max(4,v/Math.max(1,DB.customers.length)*100)}%"></div><span>${k}</span></div>`).join('') : '<div class="empty-state">Nenhum cliente cadastrado.</div>';
    legendTitle.textContent='Top clientes'; legendSub_safe('Por valor total gasto');
    const topCust = DB.customers.slice().sort((a,b)=>(b.totalGasto||0)-(a.totalGasto||0)).slice(0,6);
    legendEl.innerHTML = topCust.length ? topCust.map(c=>`<div class="legend-row"><span class="sw" style="background:var(--olive)"></span><div class="txt">${escapeHtml(c.nome)}</div><b>${fmtMoney(c.totalGasto||0)}</b></div>`).join('') : '<div class="empty-state">Nenhum cliente cadastrado.</div>';
    tableTitle.textContent='Base de clientes';
    tableHead.innerHTML='<tr><th>Cliente</th><th>Compras</th><th>Total gasto</th><th>Saldo fiado</th></tr>';
    tableBody.innerHTML = DB.customers.length ? DB.customers.map(c=>`<tr><td data-label="Cliente">${escapeHtml(c.nome)}</td><td data-label="Compras">${c.comprasCount||0}</td><td data-label="Total gasto">${fmtMoney(c.totalGasto||0)}</td><td data-label="Saldo fiado">${fmtMoney(c.saldoFiado||0)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty-state">Nenhum cliente cadastrado.</td></tr>';
  }

  function legendSub_safe(t){ if(legendEl_sub()) legendEl_sub().textContent = t; }
  function legendEl_sub(){ return document.getElementById('reportLegendSub'); }
}
window.loadReportTab = function(kind){ renderReports(kind); };

// period filter chips (Hoje / Semana / Mês / Ano / Tudo / Personalizado)
window.onChipChange = function(groupId, dataset){
  if(groupId==='reportPeriodChips'){
    reportPeriod = dataset.period;
    const customRange = document.getElementById('reportCustomRange');
    if(customRange) customRange.classList.toggle('show', reportPeriod==='custom');
    if(reportPeriod!=='custom'){ renderReports(reportKind); }
    else {
      // wait for the user to pick dates and press "Aplicar"; render meanwhile with whatever is set
      renderReports(reportKind);
    }
  }
};
document.addEventListener('DOMContentLoaded', ()=>{
  const applyBtn = document.getElementById('reportCustomApply');
  if(applyBtn) applyBtn.addEventListener('click', ()=>{
    const s = document.getElementById('reportCustomStart').value;
    const e = document.getElementById('reportCustomEnd').value;
    if(!s && !e){ window.showToast('Selecione ao menos uma data', true); return; }
    if(s && e && new Date(s) > new Date(e)){ window.showToast('A data inicial deve ser anterior à final', true); return; }
    reportCustomStart = s || null;
    reportCustomEnd = e || null;
    renderReports(reportKind);
  });
});

// CSV export of the currently visible report table
window.exportReportCSV = function(){
  const headRow = document.querySelector('#reportTableHead tr');
  if(!headRow){ window.showToast('Nada para exportar', true); return; }
  const headers = Array.from(headRow.children).map(th=>th.textContent.trim());
  const dataRows = Array.from(document.querySelectorAll('#reportTableBody tr')).filter(tr=>!tr.querySelector('td[colspan]'));
  if(!dataRows.length){ window.showToast('Não há dados para exportar neste relatório', true); return; }
  const csvRows = dataRows.map(tr=> Array.from(tr.children).map(td=>{
    let txt = td.textContent.trim().replace(/\s+/g,' ');
    if(/[",\n]/.test(txt)) txt = '"'+txt.replace(/"/g,'""')+'"';
    return txt;
  }).join(','));
  const csv = [headers.join(','), ...csvRows].join('\r\n');
  const blob = new Blob(['\uFEFF'+csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const periodPart = REPORT_TIME_BASED_TABS.includes(reportKind) ? '_'+reportPeriod : '';
  a.href = url;
  a.download = 'relatorio_'+reportKind+periodPart+'_'+new Date().toISOString().slice(0,10)+'.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
  window.showToast('CSV exportado com sucesso');
};

/* ---------------------------------------------------------------------- */
/* SETTINGS                                                                */
/* ---------------------------------------------------------------------- */
function renderSettings(){
  const s = DB.settings;
  document.getElementById('cfgNome').value = s.nomeFantasia;
  document.getElementById('cfgCnpj').value = s.cnpj;
  document.getElementById('cfgTelefone').value = s.telefone;
  document.getElementById('cfgWhatsapp').value = s.whatsapp;
  document.getElementById('cfgEmail').value = s.email;
  document.getElementById('cfgEndereco').value = s.endereco;
  document.getElementById('cfgRodape').value = s.rodape;
  setSwitch('cfgAlertaEstoque', s.alertaEstoque);
  setSwitch('cfgVendaFiado', s.vendaFiado);
  setSwitch('cfgNotaAutomatica', s.notaAutomatica);
  setSwitch('cfgBackupDiario', s.backupDiario);
}
function setSwitch(id, on){
  const el = document.getElementById(id);
  el.classList.toggle('on', !!on);
}
window.saveSettings = function(){
  const s = DB.settings;
  s.nomeFantasia = document.getElementById('cfgNome').value.trim();
  s.cnpj = document.getElementById('cfgCnpj').value.trim();
  s.telefone = document.getElementById('cfgTelefone').value.trim();
  s.whatsapp = document.getElementById('cfgWhatsapp').value.trim();
  s.email = document.getElementById('cfgEmail').value.trim();
  s.endereco = document.getElementById('cfgEndereco').value.trim();
  s.rodape = document.getElementById('cfgRodape').value.trim();
  s.alertaEstoque = document.getElementById('cfgAlertaEstoque').classList.contains('on');
  s.vendaFiado = document.getElementById('cfgVendaFiado').classList.contains('on');
  s.notaAutomatica = document.getElementById('cfgNotaAutomatica').classList.contains('on');
  s.backupDiario = document.getElementById('cfgBackupDiario').classList.contains('on');
  const fileInput = document.getElementById('cfgLogoInput');
  const finish = ()=>{
    persist();
    window.showToast('Configurações salvas');
    renderDashboard();
  };
  if(fileInput && fileInput.files && fileInput.files[0]){
    const reader = new FileReader();
    reader.onload = ()=>{ s.logo = reader.result; finish(); };
    reader.readAsDataURL(fileInput.files[0]);
  } else finish();
};

/* ---------------------------------------------------------------------- */
/* SELECT POPULATION                                                       */
/* ---------------------------------------------------------------------- */
function populateSelects(){
  const catSel = document.getElementById('prodCategoria');
  if(catSel) catSel.innerHTML = '<option value="">Selecione…</option>' + DB.categories.map(c=>`<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
  const suppSel = document.getElementById('prodFornecedor');
  if(suppSel) suppSel.innerHTML = '<option value="">Selecione…</option>' + DB.suppliers.map(s=>`<option value="${s.id}">${escapeHtml(s.nome)}</option>`).join('');
  const ajusteProd = document.getElementById('ajusteProduto');
  if(ajusteProd) ajusteProd.innerHTML = DB.products.map(p=>`<option value="${p.id}">${escapeHtml(p.nome)} (estoque: ${p.estoque})</option>`).join('') || '<option value="">Nenhum produto cadastrado</option>';
  refreshCustomerDatalist();
}

/* ---------------------------------------------------------------------- */
/* GLOBAL SEARCH (topbar)                                                  */
/* ---------------------------------------------------------------------- */
document.addEventListener('DOMContentLoaded', ()=>{
  const gs = document.getElementById('globalSearchInput');
  if(gs) gs.addEventListener('keydown', e=>{
    if(e.key==='Enter'){
      const q = gs.value.trim().toLowerCase();
      if(!q) return;
      const prod = DB.products.find(p=>p.nome.toLowerCase().includes(q));
      const cust = DB.customers.find(c=>c.nome.toLowerCase().includes(q));
      if(prod){ window.goToScreen('produtos'); productSearch=q; document.getElementById('productSearchInput').value=q; renderProducts(); }
      else if(cust){ window.goToScreen('clientes'); customerSearch=q; document.getElementById('customerSearchInput').value=q; renderCustomers(); }
      else window.showToast('Nada encontrado para "'+q+'"');
    }
  });
});

/* ---------------------------------------------------------------------- */
/* SCREEN CHANGE HOOK (renders data lazily per screen)                     */
/* ---------------------------------------------------------------------- */
window.onScreenChange = function(key){
  if(key==='dashboard') renderDashboard();
  else if(key==='vendas'){ renderPdvGrid(); renderCart(); refreshCustomerDatalist(); }
  else if(key==='produtos'){ populateSelects(); renderProducts(); }
  else if(key==='categorias') renderCategories();
  else if(key==='estoque'){ populateSelects(); renderStock(); }
  else if(key==='clientes') renderCustomers();
  else if(key==='fornecedores') renderSuppliers();
  else if(key==='funcionarios') renderEmployees();
  else if(key==='relatorios') renderReports('vendas');
  else if(key==='config') renderSettings();
};

function renderAll(){
  populateSelects();
  renderDashboard();
  renderProducts();
  renderCategories();
  renderStock();
  renderCustomers();
  renderSuppliers();
  renderEmployees();
  renderPdvGrid();
  renderCart();
}

document.addEventListener('DOMContentLoaded', ()=>{
  const yearEl = document.getElementById('copyYear');
  if(yearEl) yearEl.textContent = new Date().getFullYear();
});

/* ---------------------------------------------------------------------- */
/* BOOT                                                                     */
/* ---------------------------------------------------------------------- */
async function boot(){
  const form = document.getElementById('loginForm');
  form.addEventListener('submit', handleLoginSubmit);
  const profileBtn = document.getElementById('profileMenuBtn');
  if(profileBtn) profileBtn.addEventListener('click', ()=>window.handleProfileClick());

  // Carrega os dados da nuvem antes de liberar o app
  DB = await loadDBFromCloud();

  const loadingEl = document.getElementById('cloud-loading');
  if(loadingEl) loadingEl.style.display = 'none';

  if(!tryAutoLogin()){
    initLoginScreen();
  }
}
document.addEventListener('DOMContentLoaded', boot);
