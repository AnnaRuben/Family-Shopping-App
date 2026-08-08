import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// === הכניסו כאן את פרטי פרויקט Supabase שלכם ===
const SUPABASE_URL = 'PASTE_YOUR_SUPABASE_URL_HERE';
const SUPABASE_ANON_KEY = 'PASTE_YOUR_SUPABASE_ANON_KEY_HERE';
const configured = !SUPABASE_URL.startsWith('PASTE_') && !SUPABASE_ANON_KEY.startsWith('PASTE_');
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = (id) => document.getElementById(id);
const state = {
  session: null,
  household: null,
  lists: [],
  activeListId: null,
  items: [],
  statusFilter: 'all',
  photoFile: null,
  channel: null,
};

const els = {
  setupNotice: $('setupNotice'), authView: $('authView'), householdView: $('householdView'), appView: $('appView'),
  email: $('emailInput'), password: $('passwordInput'), authMessage: $('authMessage'), householdMessage: $('householdMessage'),
  householdName: $('householdNameInput'), joinCode: $('joinCodeInput'), householdTitle: $('householdTitle'), joinCodeLabel: $('joinCodeLabel'),
  listsRow: $('listsRow'), activeListTitle: $('activeListTitle'), itemName: $('itemNameInput'), itemQty: $('itemQtyInput'),
  search: $('searchInput'), itemsGrid: $('itemsGrid'), emptyState: $('emptyState'), photoName: $('photoName'),
  cameraInput: $('cameraInput'), galleryInput: $('galleryInput'), logoutBtn: $('logoutBtn'),
  dialog: $('newListDialog'), newListName: $('newListNameInput'),
};

function msg(el, text, ok = false) {
  el.textContent = text || '';
  el.style.color = ok ? '#267f52' : '#b03f5b';
}
function show(view) {
  [els.authView, els.householdView, els.appView].forEach(v => v.classList.add('hidden'));
  view.classList.remove('hidden');
  els.logoutBtn.classList.toggle('hidden', view === els.authView);
}
function statusText(status) {
  return ({needed:'🛒 צריך לקנות', out:'📦 חסר במלאי', skip:'⏭️ לא צריך הפעם', bought:'✅ נקנה'})[status] || status;
}

async function bootstrap() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  if (!configured) {
    els.setupNotice.classList.remove('hidden');
    show(els.authView);
    return;
  }
  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  supabase.auth.onAuthStateChange((_event, session) => {
    state.session = session;
    if (!session) resetToAuth();
  });
  if (!state.session) return show(els.authView);
  await loadHousehold();
}

async function signIn() {
  msg(els.authMessage, '');
  const { error } = await supabase.auth.signInWithPassword({ email: els.email.value.trim(), password: els.password.value });
  if (error) return msg(els.authMessage, error.message);
  const { data } = await supabase.auth.getSession(); state.session = data.session;
  await loadHousehold();
}
async function signUp() {
  msg(els.authMessage, '');
  const { error } = await supabase.auth.signUp({ email: els.email.value.trim(), password: els.password.value });
  if (error) return msg(els.authMessage, error.message);
  msg(els.authMessage, 'החשבון נוצר. אם Supabase מבקש אימות אימייל, אשרו את ההודעה ואז התחברו.', true);
}
async function resetToAuth() {
  if (state.channel) await supabase.removeChannel(state.channel);
  Object.assign(state, { session:null, household:null, lists:[], activeListId:null, items:[], channel:null });
  show(els.authView);
}

async function loadHousehold() {
  const { data, error } = await supabase.rpc('get_my_household');
  if (error) return msg(els.authMessage, error.message);
  if (!data || data.length === 0) return show(els.householdView);
  state.household = data[0];
  els.householdTitle.textContent = state.household.name;
  els.joinCodeLabel.textContent = state.household.join_code;
  show(els.appView);
  await loadLists();
  subscribeRealtime();
}

async function createHousehold() {
  const name = els.householdName.value.trim() || 'הבית שלנו';
  const { error } = await supabase.rpc('create_household', { p_name: name });
  if (error) return msg(els.householdMessage, error.message);
  await loadHousehold();
}
async function joinHousehold() {
  const code = els.joinCode.value.trim().toUpperCase();
  const { error } = await supabase.rpc('join_household_by_code', { p_code: code });
  if (error) return msg(els.householdMessage, error.message);
  await loadHousehold();
}

async function loadLists() {
  const { data, error } = await supabase.from('shopping_lists').select('*').eq('household_id', state.household.household_id).eq('archived', false).order('created_at');
  if (error) return console.error(error);
  state.lists = data || [];
  if (!state.activeListId || !state.lists.some(x => x.id === state.activeListId)) state.activeListId = state.lists[0]?.id || null;
  renderLists();
  await loadItems();
}
function renderLists() {
  els.listsRow.innerHTML = '';
  state.lists.forEach(list => {
    const b = document.createElement('button');
    b.className = `list-tab ${list.id === state.activeListId ? 'active' : ''}`;
    b.textContent = list.name;
    b.onclick = async () => { state.activeListId = list.id; renderLists(); await loadItems(); };
    els.listsRow.appendChild(b);
  });
  const active = state.lists.find(x => x.id === state.activeListId);
  els.activeListTitle.textContent = active?.name || 'רשימת קניות';
}
async function createList() {
  const name = els.newListName.value.trim();
  if (!name) return;
  const { data, error } = await supabase.from('shopping_lists').insert({ household_id: state.household.household_id, name }).select().single();
  if (error) return alert(error.message);
  els.newListName.value = '';
  state.activeListId = data.id;
  await loadLists();
}

async function uploadPhoto(file) {
  if (!file) return null;
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const path = `${state.household.household_id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('product-images').upload(path, file, { upsert:false });
  if (error) throw error;
  return path;
}
async function addItem() {
  if (!state.activeListId) return alert('צרו קודם רשימת קניות.');
  const name = els.itemName.value.trim();
  if (!name) return;
  const btn = $('addItemBtn'); btn.disabled = true; btn.textContent = 'מוסיף...';
  try {
    const image_path = await uploadPhoto(state.photoFile);
    const { error } = await supabase.from('shopping_items').insert({
      list_id: state.activeListId, name, quantity: els.itemQty.value.trim() || '1', status:'needed', image_path
    });
    if (error) throw error;
    els.itemName.value = ''; els.itemQty.value = '1'; clearPhoto();
    await loadItems();
  } catch (e) { alert(e.message); }
  finally { btn.disabled = false; btn.textContent = '＋ הוספה'; }
}
function clearPhoto() {
  state.photoFile = null; els.cameraInput.value = ''; els.galleryInput.value = ''; els.photoName.textContent = 'ללא תמונה';
}
function choosePhoto(file) {
  state.photoFile = file || null;
  els.photoName.textContent = file ? `📷 ${file.name}` : 'ללא תמונה';
}

async function loadItems() {
  if (!state.activeListId) { state.items = []; return renderItems(); }
  const { data, error } = await supabase.from('shopping_items').select('*').eq('list_id', state.activeListId).order('created_at', { ascending:false });
  if (error) return console.error(error);
  state.items = data || [];
  renderItems();
}
async function signedImageUrl(path) {
  if (!path) return null;
  const { data } = await supabase.storage.from('product-images').createSignedUrl(path, 3600);
  return data?.signedUrl || null;
}
async function renderItems() {
  const q = els.search.value.trim().toLowerCase();
  const filtered = state.items.filter(i => (state.statusFilter === 'all' || i.status === state.statusFilter) && i.name.toLowerCase().includes(q));
  els.itemsGrid.innerHTML = '';
  els.emptyState.classList.toggle('hidden', filtered.length !== 0);
  for (const item of filtered) {
    const node = $('itemTemplate').content.cloneNode(true);
    const card = node.querySelector('.item-card'); card.dataset.status = item.status;
    node.querySelector('.item-name').textContent = item.name;
    node.querySelector('.qty-pill').textContent = `כמות: ${item.quantity}`;
    node.querySelector('.status-label').textContent = statusText(item.status);
    const img = node.querySelector('.item-photo'), ph = node.querySelector('.item-photo-placeholder');
    if (item.image_path) {
      const url = await signedImageUrl(item.image_path);
      if (url) { img.src = url; img.classList.remove('hidden'); ph.classList.add('hidden'); }
    }
    node.querySelector('.bought').onclick = () => updateStatus(item.id, 'bought');
    node.querySelector('.out').onclick = () => updateStatus(item.id, 'out');
    node.querySelector('.skip').onclick = () => updateStatus(item.id, 'skip');
    node.querySelector('.reset').onclick = () => updateStatus(item.id, 'needed');
    node.querySelector('.delete').onclick = () => deleteItem(item);
    els.itemsGrid.appendChild(node);
  }
}
async function updateStatus(id, status) {
  const { error } = await supabase.from('shopping_items').update({ status }).eq('id', id);
  if (error) alert(error.message); else await loadItems();
}
async function deleteItem(item) {
  if (!confirm(`למחוק את ${item.name}?`)) return;
  if (item.image_path) await supabase.storage.from('product-images').remove([item.image_path]);
  const { error } = await supabase.from('shopping_items').delete().eq('id', item.id);
  if (error) alert(error.message); else await loadItems();
}

function subscribeRealtime() {
  if (state.channel) supabase.removeChannel(state.channel);
  state.channel = supabase.channel(`household-${state.household.household_id}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_items' }, async () => loadItems())
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_lists' }, async () => loadLists())
    .subscribe();
}

$('loginBtn').onclick = signIn;
$('signupBtn').onclick = signUp;
$('createHouseholdBtn').onclick = createHousehold;
$('joinHouseholdBtn').onclick = joinHousehold;
$('logoutBtn').onclick = () => supabase?.auth.signOut();
$('copyCodeBtn').onclick = async () => { await navigator.clipboard.writeText(state.household.join_code); $('copyCodeBtn').textContent = 'הועתק ✓'; setTimeout(() => $('copyCodeBtn').textContent = 'העתקת קוד', 1200); };
$('addItemBtn').onclick = addItem;
els.itemName.addEventListener('keydown', e => { if (e.key === 'Enter') addItem(); });
els.cameraInput.onchange = e => choosePhoto(e.target.files?.[0]);
els.galleryInput.onchange = e => choosePhoto(e.target.files?.[0]);
els.search.oninput = renderItems;
$('newListBtn').onclick = () => els.dialog.showModal();
$('confirmNewListBtn').onclick = async e => { e.preventDefault(); await createList(); els.dialog.close(); };
$('statusFilters').addEventListener('click', e => {
  const b = e.target.closest('button[data-status]'); if (!b) return;
  document.querySelectorAll('.filter-chip').forEach(x => x.classList.remove('active')); b.classList.add('active');
  state.statusFilter = b.dataset.status; renderItems();
});

bootstrap();
