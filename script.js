let people=[];

const grid=document.querySelector('#profiles');
const cityInput=document.querySelector('#city-input');
const stateSelect=document.querySelector('#state-select');
const budgetSelect=document.querySelector('#budget-select');
const moveSelect=document.querySelector('#movein-select');
const emptyState=document.querySelector('#empty-state');
const sampleDisclosure=document.querySelector('#sample-disclosure');
const toast=document.querySelector('#toast');
let activeFilter='all', showAll=false, sortByBudget=true, toastTimer;
let availableStates=[],backendOnline=false,paymentConfig={enabled:false,keyId:'',currency:'INR'},adminBookings=[];
let currentUser=null,adminSetupRequired=false;
let activeLanguage='en';
let saved=new Set();
try{saved=new Set(JSON.parse(localStorage.getItem('roommate-today-saved')||'[]'))}catch{}

const englishUi={
  listingsWord:'listings.',browseListings:'Browse listings',cityPlaceholder:'Any city or neighborhood',anytime:'Anytime',anyBudget:'Any budget',budget15:'Up to ₹15,000',budget20:'Up to ₹20,000',budget25:'Up to ₹25,000',lowestBudget:'Lowest budget',
  projectSample:'PROJECT SAMPLE',roomateListing:'ROOMATE LISTING',remove:'Remove',save:'Save',moveInPrefix:'Move in',viewListing:'View listing',directoryUnavailable:'Directory temporarily unavailable',directoryUnavailableCopy:'Please refresh the page in a moment to load the ROOMATE directory.',noListings:'No roommate listings yet',noListingsCopy:'ROOMATE’s directory is being prepared. Please check back as new listings become available.',noMatches:'No listings match these filters',noMatchesCopy:'Try another location or adjust your budget and move-in filters.',showFewer:'Show fewer',seeEveryone:'See everyone',signOut:'Sign out',signInOrCreate:'Sign in or create an account',highestBudget:'Highest budget'
};
function t(key,fallback=''){
  return window.ROOMATE_I18N?.translations?.[activeLanguage]?.[key]||window.ROOMATE_I18N?.translations?.en?.[key]||englishUi[key]||fallback||key;
}
function applyLanguage(code){
  const supported=window.ROOMATE_I18N?.translations||{};
  activeLanguage=Object.hasOwn(supported,code)?code:'en';
  document.documentElement.lang=activeLanguage;
  document.documentElement.dir=['ks','sd','ur'].includes(activeLanguage)?'rtl':'ltr';
  document.querySelectorAll('[data-i18n]').forEach(element=>{
    const value=t(element.dataset.i18n);
    if(value)element.textContent=value;
  });
  document.querySelectorAll('[data-i18n-html]').forEach(element=>{
    const value=t(element.dataset.i18nHtml);
    if(value)element.innerHTML=value;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(element=>{
    const value=t(element.dataset.i18nPlaceholder);
    if(value)element.setAttribute('placeholder',value);
  });
  const picker=document.querySelector('#language-select');
  if(picker&&picker.value!==activeLanguage)picker.value=activeLanguage;
}
function initializeLanguage(){
  const picker=document.querySelector('#language-select');
  const choices=window.ROOMATE_I18N?.languages||[['en','English']];
  picker.innerHTML=choices.map(([code,name])=>`<option value="${code}">${name}</option>`).join('');
  let preferred='en';
  try{preferred=localStorage.getItem('roomate-language')||'en'}catch{}
  picker.value=Object.hasOwn(window.ROOMATE_I18N?.translations||{},preferred)?preferred:'en';
  applyLanguage(picker.value);
  picker.addEventListener('change',()=>{
    applyLanguage(picker.value);
    try{localStorage.setItem('roomate-language',activeLanguage)}catch{}
    render();
    if(document.body.classList.contains('admin-mode')&&currentUser?.role==='admin')renderAdmin();
  });
}

function initials(name){return name.split(' ').map(part=>part[0]).join('')}
function formatPrice(price){return '₹'+price.toLocaleString('en-IN')}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))}
async function persistProfiles(){
  if(!backendOnline)throw new Error('The Node.js server is unavailable. Restart it and try again.');
  const response=await fetch('/api/profiles',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(people)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok){if(response.status===401||response.status===403){await refreshAuthStatus();await loadAdminAccess()}throw new Error(result.error||'Could not save profile changes.');}
}
function getResults(){
  let list=people.filter(person=>{
    const city=cityInput.value.trim().toLowerCase();
    const matchCity=!city||person.city.toLowerCase().includes(city)||person.area.toLowerCase().includes(city)||person.state.toLowerCase().includes(city);
    const matchState=!stateSelect.value||person.state===stateSelect.value;
    const matchBudget=!budgetSelect.value||person.price<=Number(budgetSelect.value);
    const matchMove=!moveSelect.value||person.move===moveSelect.value;
    const matchStyle=activeFilter==='all'||person.style===activeFilter;
    return person.active!==false&&matchCity&&matchState&&matchBudget&&matchMove&&matchStyle;
  });
  list.sort((a,b)=>sortByBudget?a.price-b.price:b.price-a.price);
  return showAll?list:list.slice(0,6);
}
function render(){
  const list=getResults();
  grid.innerHTML=list.map(person=>`<article class="profile-card">
    <div class="profile-visual ${person.color}"><span class="listing-label">${person.sample?t('projectSample','PROJECT SAMPLE'):t('roomateListing','ROOMATE LISTING')}</span><span class="listing-location">${escapeHtml(person.city)}, ${escapeHtml(person.state)}</span><button class="heart-button ${saved.has(person.id)?'saved':''}" aria-label="${saved.has(person.id)?t('remove','Remove'):t('save','Save')} ${person.name}" data-save="${person.id}">${saved.has(person.id)?'♥':'♡'}</button></div>
    <div class="profile-info"><div class="profile-name-row"><h3>${escapeHtml(person.name)}<span class="profile-age">${escapeHtml(person.age)}</span></h3><span class="profile-price">${formatPrice(person.price)}<small style="font-size:8px;font-weight:500;color:#889087"> /mo</small></span></div>
    <p class="profile-meta">${escapeHtml(person.job)}<span>·</span>${escapeHtml(person.area)}, ${escapeHtml(person.city)}, ${escapeHtml(person.state)}</p><p class="profile-bio">${escapeHtml(person.bio)}</p><div class="tag-row">${person.tags.slice(0,3).map(tag=>`<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
    <div class="card-bottom"><span class="move-date">${t('moveInPrefix','Move in')} · ${escapeHtml(person.move)}</span><button class="view-link" data-profile="${person.id}">${t('viewListing','View listing')} →</button></div></div></article>`).join('');
  grid.hidden=list.length===0;
  emptyState.hidden=list.length!==0;
  const emptyTitle=emptyState.querySelector('h3'),emptyCopy=emptyState.querySelector('p'),resetButton=document.querySelector('#reset-search');
  if(!backendOnline){emptyTitle.textContent=t('directoryUnavailable','Directory temporarily unavailable');emptyCopy.textContent=t('directoryUnavailableCopy','Please refresh the page in a moment to load the ROOMATE directory.');resetButton.hidden=true}
  else if(!people.length){emptyTitle.textContent=t('noListings','No roommate listings yet');emptyCopy.textContent=t('noListingsCopy','ROOMATE’s directory is being prepared. Please check back as new listings become available.');resetButton.hidden=true}
  else{emptyTitle.textContent=t('noMatches','No listings match these filters');emptyCopy.textContent=t('noMatchesCopy','Try another location or adjust your budget and move-in filters.');resetButton.hidden=false}
  document.querySelector('#shown-count').textContent=list.length;
  document.querySelector('#count-all').textContent=String(people.filter(person=>person.active!==false).length).padStart(2,'0');
  sampleDisclosure.hidden=!people.some(person=>person.sample&&person.active!==false);
  const more=document.querySelector('#show-more');more.innerHTML=showAll?`${t('showFewer','Show fewer')} <span>↑</span>`:`${t('seeEveryone','See everyone')} <span>→</span>`;more.closest('.browse-bottom').style.display=list.length>6?'flex':'none';
}function showToast(message){toast.textContent=message;toast.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.classList.remove('show'),2600)}
function openModal(content){document.querySelector('#modal-content').innerHTML=content;document.querySelector('#modal').hidden=false;document.body.style.overflow='hidden';document.querySelector('.modal-close').focus()}
function closeModal(){document.querySelector('#modal').hidden=true;document.body.style.overflow=''}
function updateAuthButton(){const button=document.querySelector('#auth-nav-button');button.innerHTML=currentUser?`${t('signOut','Sign out')} <span>↗</span>`:`${t('signIn','Sign in')} <span>↗</span>`;button.setAttribute('aria-label',currentUser?`${t('signOut','Sign out')} ${currentUser.name}`:t('signInOrCreate','Sign in or create an account'))}
function loadGuestFavorites(){try{saved=new Set(JSON.parse(localStorage.getItem('roommate-today-saved')||'[]'))}catch{saved=new Set()}}
async function refreshAuthStatus(){
  try{
    const response=await fetch('/api/auth/status');if(!response.ok)throw new Error('Authentication service unavailable');
    const data=await response.json();currentUser=data.user||null;adminSetupRequired=Boolean(data.setupRequired);
    if(currentUser)saved=new Set((currentUser.favorites||[]).map(Number));else loadGuestFavorites();
  }catch{currentUser=null;adminSetupRequired=false;loadGuestFavorites()}
  updateAuthButton();
}
function renderAuthForm(mode='login',error=''){
  const register=mode==='register';
  openModal(`<div class="eyebrow">${register?'JOIN ROOMATE':'WELCOME BACK'}</div><h2 id="modal-title">${register?'Create your account.':'Your next home awaits.'}</h2><p>${register?'Save roommate profiles to your personal shortlist.':'Sign in to access your shortlist and account.'}</p><form class="modal-form" id="auth-form" data-mode="${mode}">${register?'<label>Your name<input name="name" type="text" autocomplete="name" maxlength="80" required></label>':''}<label>Email address<input name="email" type="email" autocomplete="${register?'email':'username'}" maxlength="254" required placeholder="you@example.com"></label><label>Password<input name="password" type="password" autocomplete="${register?'new-password':'current-password'}" minlength="12" maxlength="200" required placeholder="At least 12 characters"></label><p class="form-error" id="auth-error" role="alert" ${error?'':'hidden'}>${escapeHtml(error)}</p><button class="button button-dark" type="submit">${register?'Create account':'Sign in'} <span>↗</span></button></form><button class="auth-switch" type="button" data-auth-mode="${register?'login':'register'}">${register?'Already have an account? Sign in':'New to ROOMATE? Create an account'}</button><p class="auth-note">Your password is protected with a salted hash. Use 12 or more characters.</p>`);
  document.querySelector('#modal-content input')?.focus();
}
async function requestJson(url,options={}){
  const response=await fetch(url,options);const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'Something went wrong. Please try again.');
  return data;
}
function profileModal(person){
  if(!person)return;
  const options=[['booking',Number(person.bookingAmount)||0,'Room booking'],['prebooking',Number(person.prebookingAmount)||0,'Pre-booking']].filter(([,amount])=>amount>0);
  const paymentNotice=paymentConfig.mode==='test'?'Test mode is active. No real money will move.':`Payments are processed by Razorpay. ROOMATE does not collect card or UPI credentials.`;
  const samplePaymentPreview=person.sample?'<section class="booking-panel"><div class="eyebrow">BOOKING · DEMO</div><h3>Preview the booking flow.</h3><p>Try the project demonstration for either booking type.</p><div class="booking-preview-options"><button type="button" data-demo-booking="booking">Preview room booking</button><button type="button" data-demo-booking="prebooking">Preview pre-booking</button></div><p class="payment-note">Demo only: there is no payment gateway connected. These buttons do not collect money, reserve a room, or create a payment record.</p></section><p class="sample-modal-note"><b>Fictional project sample.</b> This example does not describe a real person or available housing.</p>':'';
  const paymentPanel=person.sample?samplePaymentPreview:options.length?`<section class="booking-panel"><div class="eyebrow">ROOMATE RESERVATION</div><h3>Request this room.</h3><p>${paymentConfig.enabled?'Choose a booking amount, review the listing terms, and continue to secure Razorpay Checkout.':'Preview the booking flow. No payment gateway is connected, so this will run as a simulation only.'}</p><form class="booking-form" id="booking-form" data-profile-id="${Number(person.id)}"><label>Payment type<select name="type">${options.map(([type,amount,label])=>`<option value="${type}">${label} · ${formatPrice(amount)}</option>`).join('')}</select></label><div class="booking-terms"><b>Listing terms</b><p>${escapeHtml(person.bookingTerms||'The listing owner has not provided booking terms.')}</p></div><label class="booking-consent"><input name="agree" type="checkbox" required><span>I reviewed and agree to the displayed listing terms. I understand payment does not confirm room availability; the listing owner must confirm the request.</span></label><button class="button button-dark" type="submit">${paymentConfig.enabled?'Continue to secure checkout':'Preview demo checkout'} <span>↗</span></button><p class="payment-note">${paymentConfig.enabled?paymentNotice:'Demo mode only: no money will be collected, and this does not reserve the room or create a payment record.'}</p></form></section>`:'<p class="profile-detail-note">No booking amount or pre-booking terms are set for this listing.</p>';
  openModal(`<div class="eyebrow">${person.sample?'PROJECT SAMPLE':'ROOMATE LISTING'} · ${escapeHtml(person.city.toUpperCase())}, ${escapeHtml(person.state.toUpperCase())}</div><h2 id="modal-title">${escapeHtml(person.name)}.</h2><p><b>${escapeHtml(person.age)} · ${escapeHtml(person.job)}</b><br>${escapeHtml(person.area)} · ${escapeHtml(person.city)}, ${escapeHtml(person.state)} · ${formatPrice(person.price)} / month · Move in ${escapeHtml(person.move)}</p><p>${escapeHtml(person.about)}</p><div class="tag-row">${person.tags.map(tag=>`<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>${paymentPanel}<p class="profile-detail-note">Confirm room details and availability with the listing owner before making housing decisions.</p>`);
}

function showDemoCheckout(type,person){
  const bookingLabel=type==='prebooking'?'Pre-booking':'Room booking';
  const amount=type==='prebooking'?Number(person?.prebookingAmount)||0:Number(person?.bookingAmount)||0;
  openModal(`<div class="eyebrow">DEMO CHECKOUT · NO GATEWAY</div><h2 id="modal-title">Booking flow preview.</h2><p>This college-project simulation shows the confirmation step for <b>${bookingLabel}</b>${amount?` (${formatPrice(amount)} shown)` : ''}.</p><div class="booking-reference"><b>Simulation complete</b><br>No payment was made.</div><p class="payment-note">Nothing has been booked or reserved. No card or UPI details were requested, and this demo is not saved as a payment record.</p>`);
}

function adminProfileForm(person=null){
  const item=person||{id:'',name:'',age:24,job:'',area:'',city:'',state:'Punjab',price:15000,bookingAmount:0,prebookingAmount:0,bookingTerms:'',move:'Nov 2026',style:'quiet',tags:[],bio:'',about:'',color:'v3',sample:false};
  const field=(label,name,value,type='text',wide=false)=>`<label class="${wide?'wide':''}">${label}<input name="${name}" type="${type}" value="${escapeHtml(value)}" ${['name','age','job','city','area','price'].includes(name)?'required':''} ${type==='number'?'min="0"':''}></label>`;
  openModal(`<div class="eyebrow">${person?'EDIT':'ADD'} ROOMATE LISTING</div><h2 id="modal-title">${person?'Update listing':'Add a listing'}.</h2><form class="modal-form" id="admin-profile-form"><input type="hidden" name="id" value="${item.id}"><div class="admin-form-grid">
    ${field('Name','name',item.name)}${field('Age','age',item.age,'number')}${field('Role / work','job',item.job)}${field('City','city',item.city)}<label>State / union territory<select name="state" required>${availableStates.map(state=>`<option value="${escapeHtml(state.name)}" ${state.name===item.state?'selected':''}>${escapeHtml(state.name)}</option>`).join('')}</select></label>${field('Neighborhood','area',item.area)}${field('Monthly budget (₹)','price',item.price,'number')}
    ${field('Room booking amount (₹, optional)','bookingAmount',item.bookingAmount||0,'number')}${field('Pre-booking amount (₹, optional)','prebookingAmount',item.prebookingAmount||0,'number')}
    <label class="wide">Booking and refund terms<textarea name="bookingTerms" maxlength="1000" placeholder="Add the exact payment, cancellation, and refund terms shown to the customer.">${escapeHtml(item.bookingTerms||'')}</textarea></label>
    <label>Move-in<select name="move"><option ${item.move==='Nov 2026'?'selected':''}>Nov 2026</option><option ${item.move==='Dec 2026'?'selected':''}>Dec 2026</option><option ${item.move==='Jan 2027'?'selected':''}>Jan 2027</option></select></label>
    <label>Lifestyle<select name="style"><option value="quiet" ${item.style==='quiet'?'selected':''}>Quiet living</option><option value="social" ${item.style==='social'?'selected':''}>Social & active</option><option value="remote" ${item.style==='remote'?'selected':''}>Work from home</option></select></label>${field('Tags (comma separated)','tags',item.tags.join(', '),'text')}
    <label class="wide sample-toggle"><input type="checkbox" name="sample" ${item.sample?'checked':''}> Mark as a fictional project sample (show a public sample label)</label>
    <label class="wide">Short bio<textarea name="bio" required>${escapeHtml(item.bio)}</textarea></label><label class="wide">About this roommate<textarea name="about" required>${escapeHtml(item.about)}</textarea></label>
    </div><button class="button button-dark" type="submit">${person?'Save changes':'Publish listing'} <span>↗</span></button></form><p class="admin-form-note">Booking amounts are in whole rupees. Add clear refund terms to enable checkout. Fictional samples cannot accept money.</p>`);
}
function renderAdmin(){
  const query=(document.querySelector('#admin-search')?.value||'').trim().toLowerCase();
  const matches=people.filter(person=>[person.name,person.job,person.city,person.state,person.area].some(value=>String(value).toLowerCase().includes(query)));
  const active=people.filter(person=>person.active!==false).length;
  document.querySelector('#admin-active-count').textContent=active;
  document.querySelector('#admin-paused-count').textContent=people.length-active;
  document.querySelector('#admin-saved-count').textContent=saved.size;
  const rows=matches.map(person=>`<tr><td><div class="admin-person"><span class="admin-avatar">${escapeHtml(initials(person.name))}</span><span><b>${escapeHtml(person.name)}</b><small>${escapeHtml(person.job)}</small></span></div></td><td>${escapeHtml(person.area)}, ${escapeHtml(person.city)} · ${escapeHtml(person.state)}</td><td>${formatPrice(person.price)}</td><td>${escapeHtml(person.move)}</td><td><span class="admin-status ${person.active===false?'paused':''}">${person.active===false?'Paused':'Active'}</span></td><td><button class="admin-action" data-edit-profile="${person.id}">Edit</button><button class="admin-action pause" data-toggle-profile="${person.id}">${person.active===false?'Reactivate':'Pause'}</button></td></tr>`).join('');
  document.querySelector('#admin-rows').innerHTML=rows||'<tr><td colspan="6">No profiles match that search.</td></tr>';
  document.querySelector('#admin-mobile-list').innerHTML=matches.map(person=>`<article class="admin-mobile-card"><div class="admin-mobile-top"><div class="admin-person"><span class="admin-avatar">${escapeHtml(initials(person.name))}</span><span><b>${escapeHtml(person.name)}</b><small>${escapeHtml(person.job)}</small></span></div><span class="admin-status ${person.active===false?'paused':''}">${person.active===false?'Paused':'Active'}</span></div><p class="admin-mobile-meta">${escapeHtml(person.area)}, ${escapeHtml(person.city)}, ${escapeHtml(person.state)} · ${formatPrice(person.price)} / month<br>Move in ${escapeHtml(person.move)}</p><div class="admin-mobile-actions"><button class="admin-action" data-edit-profile="${person.id}">Edit profile</button><button class="admin-action pause" data-toggle-profile="${person.id}">${person.active===false?'Reactivate':'Pause profile'}</button></div></article>`).join('')||'<p>No profiles match that search.</p>';
  document.querySelector('#booking-rows').innerHTML=adminBookings.map(item=>`<tr><td>${escapeHtml(item.listingName)}<small>${escapeHtml(item.city)}, ${escapeHtml(item.state)}</small></td><td>${escapeHtml(item.userName)}<small>${escapeHtml(item.userEmail)}</small></td><td>${item.type==='prebooking'?'Pre-booking':'Room booking'}</td><td>${formatPrice(item.amount)}</td><td><span class="admin-status ${item.status==='paid'?'':'paused'}">${escapeHtml(item.status)}</span></td><td>${new Date(item.createdAt).toLocaleDateString('en-IN')}</td></tr>`).join('')||'<tr><td colspan="6">No booking payments yet.</td></tr>';
}

async function loadAdminBookings(){
  try{adminBookings=await requestJson('/api/admin/bookings')}catch{adminBookings=[]}
}

async function loadPaymentConfig(){
  try{paymentConfig=await requestJson('/api/payments/config')}catch{paymentConfig={enabled:false,keyId:'',currency:'INR'}}
}

function loadRazorpayCheckout(){
  if(window.Razorpay)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://checkout.razorpay.com/v1/checkout.js';script.onload=resolve;script.onerror=()=>reject(new Error('Secure checkout could not load. Please check your connection and try again.'));document.head.appendChild(script);
  });
}

async function startBooking(form){
  if(!currentUser){closeModal();renderAuthForm('login');showToast('Sign in, then reopen the listing to book.');return}
  if(!paymentConfig.enabled){const profile=people.find(item=>Number(item.id)===Number(form.dataset.profileId));showDemoCheckout(String(new FormData(form).get('type')||'booking'),profile);return}
  const submit=form.querySelector('button[type="submit"]');submit.disabled=true;
  try{
    const profile=people.find(item=>Number(item.id)===Number(form.dataset.profileId));
    const type=new FormData(form).get('type');
    const order=await requestJson('/api/bookings/order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profileId:Number(form.dataset.profileId),type})});
    await loadRazorpayCheckout();
    const checkout=new window.Razorpay({key:order.keyId,amount:order.amount,currency:order.currency,name:'ROOMATE',description:`${type==='prebooking'?'Pre-booking':'Room booking'} · ${profile?.city||'India'}`,order_id:order.orderId,theme:{color:'#202b27'},handler:async response=>{
      try{
        const verified=await requestJson('/api/bookings/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bookingId:order.bookingId,orderId:response.razorpay_order_id,paymentId:response.razorpay_payment_id,signature:response.razorpay_signature})});
        openModal(`<div class="eyebrow">ROOMATE BOOKING · ${escapeHtml(String(verified.status).toUpperCase())}</div><h2 id="modal-title">${verified.status==='paid'?'Payment received.':'Payment authorized.'}</h2><p>${verified.status==='paid'?'The gateway confirmed this payment. Your booking request is recorded, but the room is not confirmed until the listing owner confirms availability.':'The payment is authorized but has not been captured. No booking is confirmed yet.'}</p><p class="booking-reference">Booking reference <b>${escapeHtml(verified.bookingId)}</b></p><p class="payment-note">Keep this reference for your records. Contact the listing owner to confirm the room and next steps.</p>`);
      }catch(error){openModal(`<div class="eyebrow">PAYMENT CHECK</div><h2 id="modal-title">Payment confirmation pending.</h2><p>${escapeHtml(error.message)}</p><p class="payment-note">Do not retry a payment unless the payment provider shows the first attempt failed. Your booking remains pending verification.</p>`)}
    }});
    checkout.on('payment.failed',response=>{submit.disabled=false;showToast(response.error?.description||'Payment was not completed.')});
    checkout.open();
  }catch(error){submit.disabled=false;showToast(error.message)}
}

function setAdminView(show,updateUrl=true){
  document.body.classList.toggle('admin-mode',show);
  document.querySelector('#admin-view').hidden=!show;
  document.querySelector('#admin-nav-link').textContent=show?'Close admin':'Admin';
  document.querySelector('#admin-nav-link').setAttribute('aria-label',show?'Close admin dashboard':'Open admin dashboard');
  if(updateUrl)history.replaceState(null,'',show?'#admin':'#home');
  if(show){document.querySelector('#admin-dashboard').hidden=true;document.querySelector('#admin-gate').hidden=false;void loadAdminAccess();window.scrollTo({top:0,behavior:'smooth'})}
  else window.scrollTo({top:0,behavior:'smooth'});
}

async function loadAdminAccess(){
  const gate=document.querySelector('#admin-gate'),dashboard=document.querySelector('#admin-dashboard');
  gate.hidden=false;dashboard.hidden=true;
  try{
    const status=await requestJson('/api/auth/status');currentUser=status.user||null;adminSetupRequired=Boolean(status.setupRequired);
    if(currentUser)saved=new Set((currentUser.favorites||[]).map(Number));else loadGuestFavorites();
    updateAuthButton();
    if(currentUser?.role==='admin'){
      gate.hidden=true;dashboard.hidden=false;await loadBackendData();await loadAdminBookings();renderAdmin();return;
    }
    const setupForm=document.querySelector('#admin-setup-form'),loginForm=document.querySelector('#admin-login-form');
    document.querySelector('#admin-login-error').hidden=true;document.querySelector('#admin-setup-error').hidden=true;
    if(status.setupBlocked){setupForm.hidden=true;loginForm.hidden=true;document.querySelector('#admin-gate-title').innerHTML='Admin <em>setup needed.</em>';document.querySelector('#admin-gate-copy').textContent='The site owner must add ADMIN_SETUP_TOKEN to the hosting service before the first admin can be created.';document.querySelector('#admin-gate-footnote').textContent='Ask the site owner to finish the protected first-run setup.';return;}
    setupForm.hidden=!adminSetupRequired;loginForm.hidden=adminSetupRequired;
    document.querySelector('#admin-setup-key-row').hidden=!status.setupKeyRequired;
    document.querySelector('#admin-gate-title').innerHTML=adminSetupRequired?'Secure <em>setup.</em>':'Admin <em>sign in.</em>';
    document.querySelector('#admin-gate-copy').textContent=adminSetupRequired?(status.setupKeyRequired?'Enter the one-time setup key from the hosting settings, then choose your admin credentials.':'Create the first administrator account for this local project. Choose your own private password.'):'Sign in with an administrator account to manage roommate listings.';
    document.querySelector('#admin-gate-footnote').textContent=adminSetupRequired?(status.setupKeyRequired?'The one-time key is required before the first admin account can be created.':'First admin setup is available from this computer only.'):'Profile management is restricted to administrator accounts.';
    if(currentUser?.role==='user')document.querySelector('#admin-gate-copy').textContent=`Signed in as ${currentUser.email}. This account does not have admin access.`;
  }catch(error){
    document.querySelector('#admin-gate-title').innerHTML='Admin <em>sign in.</em>';
    document.querySelector('#admin-gate-copy').textContent='Connect to the local Node.js server to sign in and manage listings.';
    document.querySelector('#admin-login-form').hidden=false;
    document.querySelector('#admin-login-error').textContent=error.message;
    document.querySelector('#admin-login-error').hidden=false;
  }
}

function populateStateOptions(){
  stateSelect.innerHTML=`<option value="">${t('allIndia','All India')}</option>`+availableStates.map(state=>`<option value="${escapeHtml(state.name)}">${escapeHtml(state.name)}</option>`).join('');
}

async function loadBackendData(){
  try{
    const [stateResponse,profileResponse]=await Promise.all([fetch('/api/states'),fetch('/api/profiles')]);
    if(!stateResponse.ok||!profileResponse.ok)throw new Error('API unavailable');
    availableStates=await stateResponse.json();
    people=await profileResponse.json();
    backendOnline=true;
    populateStateOptions();
    render();
    if(document.body.classList.contains('admin-mode')&&currentUser?.role==='admin'&&!document.querySelector('#admin-dashboard').hidden)renderAdmin();
  }catch{
    backendOnline=false;
    availableStates=[];
    stateSelect.innerHTML=`<option value="">${t('allIndia','All India')}</option>`;
    render();
  }
}

document.querySelector('#search-form').addEventListener('submit',event=>{event.preventDefault();showAll=false;render();document.querySelector('#profiles').scrollIntoView({behavior:'smooth',block:'start'})});
document.querySelectorAll('.filter-chip').forEach(button=>button.addEventListener('click',()=>{document.querySelector('.filter-chip.active')?.classList.remove('active');button.classList.add('active');activeFilter=button.dataset.filter;showAll=false;render()}));
document.querySelector('#sort-button').addEventListener('click',event=>{sortByBudget=!sortByBudget;event.currentTarget.querySelector('span').textContent=sortByBudget?t('lowestBudget','Lowest budget'):t('highestBudget','Highest budget');render()});
document.querySelector('#show-more').addEventListener('click',()=>{showAll=!showAll;render()});
document.querySelector('#reset-search').addEventListener('click',()=>{cityInput.value='';stateSelect.value='';budgetSelect.value='';moveSelect.value='';activeFilter='all';document.querySelectorAll('.filter-chip').forEach(button=>button.classList.toggle('active',button.dataset.filter==='all'));render()});
grid.addEventListener('click',async event=>{const saveButton=event.target.closest('[data-save]');if(saveButton){const id=Number(saveButton.dataset.save),wasSaved=saved.has(id);wasSaved?saved.delete(id):saved.add(id);render();if(currentUser){try{const result=await requestJson('/api/auth/me/favorites',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({favorites:[...saved]})});saved=new Set(result.favorites);currentUser.favorites=result.favorites;render()}catch(error){wasSaved?saved.add(id):saved.delete(id);render();showToast(error.message);return}}else{try{localStorage.setItem('roommate-today-saved',JSON.stringify([...saved]))}catch{}}showToast(wasSaved?'Removed from your shortlist.':'Roommate saved to your shortlist.');return}const profileButton=event.target.closest('[data-profile]');if(profileButton)profileModal(people.find(person=>person.id===Number(profileButton.dataset.profile)))});
document.querySelector('#admin-nav-link').addEventListener('click',event=>{event.preventDefault();setAdminView(!document.body.classList.contains('admin-mode'))});
document.querySelector('#admin-search').addEventListener('input',renderAdmin);
document.querySelector('#admin-view').addEventListener('click',async event=>{
  if(event.target.closest('[data-exit-admin]')){setAdminView(false);return}
  if(event.target.closest('[data-add-profile]')){adminProfileForm();return}
  const edit=event.target.closest('[data-edit-profile]');
  if(edit){adminProfileForm(people.find(person=>person.id===Number(edit.dataset.editProfile)));return}
  const toggle=event.target.closest('[data-toggle-profile]');
  if(toggle){const profile=people.find(person=>person.id===Number(toggle.dataset.toggleProfile));if(profile){profile.active=profile.active===false;try{await persistProfiles();await loadBackendData();renderAdmin();showToast(profile.active?'Profile reactivated.':'Profile paused and hidden from search.')}catch(error){await loadBackendData();showToast(error.message)}}}
});
document.querySelector('#auth-nav-button').addEventListener('click',async()=>{
  if(!currentUser){renderAuthForm('login');return}
  try{await requestJson('/api/auth/logout',{method:'POST'});currentUser=null;await refreshAuthStatus();await loadBackendData();if(document.body.classList.contains('admin-mode'))await loadAdminAccess();showToast('You have signed out.')}catch(error){showToast(error.message)}
});
document.querySelector('.modal-close').addEventListener('click',closeModal);
document.querySelector('#modal').addEventListener('click',event=>{if(event.target.id==='modal')closeModal()});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector('#modal').hidden)closeModal()});
document.querySelector('#modal-content').addEventListener('submit',async event=>{
  if(event.target.id==='booking-form'){
    event.preventDefault();await startBooking(event.target);return;
  }
  if(event.target.id==='auth-form'){
    event.preventDefault();const form=event.target,mode=form.dataset.mode,data=Object.fromEntries(new FormData(form).entries()),errorNode=document.querySelector('#auth-error');
    try{const result=await requestJson(mode==='register'?'/api/auth/register':'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});currentUser=result.user;await refreshAuthStatus();await loadBackendData();closeModal();showToast(mode==='register'?'Your account is ready.':'Welcome back.');}
    catch(error){errorNode.textContent=error.message;errorNode.hidden=false;}
    return;
  }
  if(event.target.id==='admin-profile-form'){
    event.preventDefault();
    const form=new FormData(event.target),id=Number(form.get('id'));
    const existing=people.find(person=>person.id===id);
    const nextId=existing?existing.id:Math.max(Date.now(),...people.map(person=>Number(person.id)||0))+1;
    const profile={id:nextId,name:String(form.get('name')).trim(),age:Number(form.get('age'))||18,job:String(form.get('job')).trim(),area:String(form.get('area')).trim(),city:String(form.get('city')).trim(),state:String(form.get('state')),price:Number(form.get('price'))||0,bookingAmount:Number(form.get('bookingAmount'))||0,prebookingAmount:Number(form.get('prebookingAmount'))||0,bookingTerms:String(form.get('bookingTerms')).trim(),move:String(form.get('move')),style:String(form.get('style')),tags:String(form.get('tags')).split(',').map(tag=>tag.trim()).filter(Boolean),bio:String(form.get('bio')).trim(),about:String(form.get('about')).trim(),sample:form.get('sample')==='on',color:existing?.color||`v${(nextId%6)+1}`,active:existing?existing.active!==false:true};
    if(existing)people=people.map(person=>person.id===id?profile:person);else people.push(profile);
    try{await persistProfiles();await loadBackendData();closeModal();renderAdmin();showToast(existing?'Listing updated.':'Listing published.')}catch(error){await loadBackendData();const note=document.createElement('p');note.className='form-error';note.setAttribute('role','alert');note.textContent=error.message;event.target.prepend(note)}
  }
});
document.querySelector('#modal-content').addEventListener('click',event=>{const demoButton=event.target.closest('[data-demo-booking]');if(demoButton){showDemoCheckout(demoButton.dataset.demoBooking);return}const switcher=event.target.closest('[data-auth-mode]');if(switcher)renderAuthForm(switcher.dataset.authMode)});
document.querySelector('#admin-login-form').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,error=document.querySelector('#admin-login-error');error.hidden=true;
  try{const result=await requestJson('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))});currentUser=result.user;await refreshAuthStatus();if(currentUser?.role!=='admin'){await loadAdminAccess();error.textContent='This account does not have administrator access.';error.hidden=false;return}await loadAdminAccess();showToast('Admin session started.')}
  catch(reason){error.textContent=reason.message;error.hidden=false;}
});
document.querySelector('#admin-setup-form').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,error=document.querySelector('#admin-setup-error'),data=Object.fromEntries(new FormData(form).entries());error.hidden=true;
  if(data.password!==data.confirmPassword){error.textContent='The passwords do not match.';error.hidden=false;return}
  delete data.confirmPassword;
  try{const result=await requestJson('/api/auth/setup-admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});currentUser=result.user;await refreshAuthStatus();await loadAdminAccess();showToast('Administrator account created.')}
  catch(reason){error.textContent=reason.message;error.hidden=false;}
});
const menuToggle=document.querySelector('.menu-toggle'),nav=document.querySelector('.main-nav');menuToggle.addEventListener('click',()=>{const open=nav.classList.toggle('open');menuToggle.setAttribute('aria-expanded',String(open));menuToggle.textContent=open?'×':'☰'});nav.querySelectorAll('a').forEach(link=>link.addEventListener('click',()=>{nav.classList.remove('open');menuToggle.setAttribute('aria-expanded','false');menuToggle.textContent='☰';if(link.id!=='admin-nav-link'&&document.body.classList.contains('admin-mode'))setAdminView(false,false)}));
async function initializeApp(){
  initializeLanguage();
  await Promise.all([refreshAuthStatus(),loadPaymentConfig()]);
  await loadBackendData();
  if(location.hash==='#admin')setAdminView(true,false);
}
initializeApp();
