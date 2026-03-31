import 'dotenv/config';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

// ==================== SINGLE INSTANCE LOCK ====================
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PID_FILE = path.join(__dirname, 'bot.pid');
try {
  if (fs.existsSync(PID_FILE)) {
    const oldPid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim());
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid, 0); process.kill(oldPid, 'SIGKILL'); console.log(`[lock] Killed old instance PID ${oldPid}`); } catch {}
    }
  }
} catch {}
fs.writeFileSync(PID_FILE, String(process.pid));
process.on('exit', () => { try { fs.unlinkSync(PID_FILE); } catch {} });
// ============================================================

import TelegramBot from 'node-telegram-bot-api';
import { t, getRoleLabel } from './i18n.mjs';
import {
  getUser, getAllUsers, setUser, getUserRole, banUser, unbanUser, isUserBanned,
  setUserPermissions, getUserPermissions, hasPermission,
  getUserSettings, setUserSettings,
  getUserAiConfig, setUserAiConfig,
  getAdminAiKeys, setAdminAiKey,
  getAccounts, getAccount, saveAccount, deleteAccount, generateAccountId,
  logError, getErrorLog, clearErrorLog,
  getSurveySites, addSurveySite, removeSurveySite,
  logSurveyResult, getSurveyHistory,
  getPendingUsers, addPendingUser, removePendingUser, isPendingUser,
} from './db.mjs';
import { saveProxy, loadProxy, clearProxy, verifyProxy } from './proxy.mjs';
import { solveSurvey } from './surveySolver.mjs';
import { generateAIProfile, AI_PROVIDERS } from './aiSolver.mjs';
import { getProfile, saveProfile, formatProfileForDisplay, PROFILE_FIELDS } from './profile.mjs';

const TOKEN = process.env.BOT_TOKEN;
const OWNER_ID = parseInt(process.env.ADMIN_ID || '0');

if (!TOKEN) { console.error('❌ BOT_TOKEN is required'); process.exit(1); }
if (!OWNER_ID) { console.error('❌ ADMIN_ID is required'); process.exit(1); }

const bot = new TelegramBot(TOKEN, { polling: true });
const states = {};
const surveys = {};

console.log(`🤖 Bot started | Owner: ${OWNER_ID}`);

// ==================== HELPERS ====================
function escHtml(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function getLang(userId) { return getUserSettings(userId).language || 'ar'; }
function tr(userId, key, ...args) { return t(getLang(userId), key, ...args); }
function isOwner(userId) { return Number(userId) === OWNER_ID; }
function isAdmin(userId) {
  if (isOwner(userId)) return true;
  return getUser(userId)?.role === 'admin';
}
function canAccess(userId) {
  if (isOwner(userId)) return true;
  const user = getUser(userId);
  if (!user) return false;
  if (isUserBanned(userId, OWNER_ID)) return false;
  return true;
}
function resolveAiConfig(userId) {
  const userConfig = getUserAiConfig(userId);
  const adminKeys = getAdminAiKeys();
  const provider = userConfig.provider || 'openai';
  const providerInfo = AI_PROVIDERS[provider] || AI_PROVIDERS.openai;
  const model = userConfig.model || providerInfo.defaultModel;
  const apiKey = userConfig.apiKey || adminKeys[provider] || process.env.OPENAI_API_KEY || null;
  return { provider, model, apiKey };
}
function formatElapsed(ms) {
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}
async function safeSend(chatId, text, opts = {}) {
  try { return await bot.sendMessage(chatId, text, { parse_mode: 'HTML', ...opts }); }
  catch (e) { console.error('[safeSend]', chatId, e.message); }
}

// ==================== PROFILE SECTIONS HELPERS ====================
function getProfileSections() {
  const sections = [];
  const seen = new Set();
  for (const f of PROFILE_FIELDS) {
    if (!seen.has(f.section)) { seen.add(f.section); sections.push(f.section); }
  }
  return sections;
}

// ==================== MENUS ====================
function userMainMenu(userId) {
  const lang = getLang(userId);
  const rows = [
    [t(lang,'menu_solve')],
    [t(lang,'menu_profile'), t(lang,'menu_accounts')],
    [t(lang,'menu_proxy'), t(lang,'menu_settings')],
    [t(lang,'menu_reports'), t(lang,'menu_sites')],
    [t(lang,'menu_help')],
  ];
  if (isAdmin(userId)) rows.push([t(lang,'menu_admin')]);
  return { keyboard: rows, resize_keyboard: true };
}

async function showProfileMenu(chatId, userId) {
  const lang = getLang(userId);
  const profile = getProfile(userId) || {};
  const filled = Object.values(profile).filter(v => v && String(v).trim()).length;
  const total = PROFILE_FIELDS.length;
  const pct = Math.round((filled / total) * 100);
  const text = `${t(lang,'profile_title')}\n\n📊 الاكتمال: ${filled}/${total} (${pct}%)\n\n${filled === 0 ? t(lang,'profile_empty') : `<i>الملف الشخصي مُعبَّأ جزئياً</i>`}`;
  const kb = [
    [{ text: t(lang,'profile_edit'), callback_data: 'profile_edit' }],
    [{ text: t(lang,'profile_ai_gen'), callback_data: 'profile_ai_gen' }],
    [{ text: t(lang,'back'), callback_data: 'back_main' }],
  ];
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showAccountsMenu(chatId, userId) {
  const lang = getLang(userId);
  const accounts = getAccounts(userId);
  const selectedId = getUserSettings(userId).selectedAccountId;
  let text = t(lang,'accounts_title') + '\n\n';
  if (accounts.length === 0) { text += t(lang,'accounts_empty'); }
  else {
    text += accounts.map(a => `${a.id === selectedId ? '✅' : '○'} <b>${escHtml(a.name)}</b> <code>${a.id}</code>`).join('\n');
  }
  const kb = [];
  for (const a of accounts) {
    kb.push([
      { text: `▶️ ${a.name}`, callback_data: `acc_select_${a.id}` },
      { text: '🤖 AI', callback_data: `acc_ai_${a.id}` },
      { text: '🗑', callback_data: `acc_del_${a.id}` },
    ]);
  }
  kb.push([{ text: t(lang,'account_add'), callback_data: 'acc_add' }]);
  kb.push([{ text: t(lang,'back'), callback_data: 'back_main' }]);
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showProxyMenu(chatId, userId) {
  const lang = getLang(userId);
  const proxy = loadProxy();
  const text = t(lang,'proxy_title') + '\n\n' + (proxy ? t(lang,'proxy_current', proxy.full) : t(lang,'proxy_none'));
  const kb = [
    [{ text: t(lang,'proxy_add'), callback_data: 'proxy_add' }],
    ...(proxy ? [[{ text: t(lang,'proxy_check'), callback_data: 'proxy_check' }, { text: t(lang,'proxy_delete'), callback_data: 'proxy_delete' }]] : []),
    [{ text: t(lang,'back'), callback_data: 'back_main' }],
  ];
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showSettingsMenu(chatId, userId) {
  const lang = getLang(userId);
  const s = getUserSettings(userId);
  const solveLang = s.solveLanguage === 'ar' ? '🇸🇦 العربية' : '🇬🇧 English';
  const minTime = s.minSurveyTime ? `${s.minSurveyTime} دقيقة` : 'بدون حد';
  const text = t(lang,'settings_title') + `\n\n🌐 لغة البوت: ${s.language === 'ar' ? '🇸🇦 العربية' : '🇬🇧 English'}\n📝 لغة الحل: ${solveLang}\n⏱ الحد الأدنى: ${minTime}`;
  const kb = [
    [{ text: t(lang,'settings_language'), callback_data: 'set_lang' }],
    [{ text: t(lang,'settings_solve_lang'), callback_data: 'set_solve_lang' }],
    [{ text: t(lang,'settings_min_time'), callback_data: 'set_min_time' }],
    [{ text: t(lang,'settings_ai'), callback_data: 'ai_settings' }],
    [{ text: t(lang,'back'), callback_data: 'back_main' }],
  ];
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showAiSettingsMenu(chatId, userId) {
  const lang = getLang(userId);
  const userCfg = getUserAiConfig(userId);
  const adminKeys = getAdminAiKeys();
  const provider = userCfg.provider || 'openai';
  const providerInfo = AI_PROVIDERS[provider] || AI_PROVIDERS.openai;

  // مصدر المفتاح
  let keyStatus;
  if (userCfg.apiKey) keyStatus = `✅ ${t(lang,'key_personal')}`;
  else if (adminKeys[provider]) keyStatus = `✅ ${t(lang,'key_admin')}`;
  else keyStatus = `❌ ${t(lang,'key_none')}`;

  const text = t(lang,'ai_settings_title') +
    `\n\n${t(lang,'ai_provider_label')}: <b>${providerInfo.flag} ${providerInfo.name}</b>` +
    `\n${t(lang,'ai_model_label')}: <code>${userCfg.model || providerInfo.defaultModel}</code>` +
    `\n${t(lang,'ai_key_status')}: ${keyStatus}`;

  const kb = [
    [{ text: t(lang,'ai_change_provider'), callback_data: 'ai_select_provider' }],
    [{ text: t(lang,'ai_key_add_btn'), callback_data: 'ai_key_add' }],
    ...(userCfg.apiKey ? [[{ text: t(lang,'ai_key_del_btn'), callback_data: 'ai_key_del' }]] : []),
    [{ text: t(lang,'back'), callback_data: 'settings_back' }],
  ];
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showAiProviderMenu(chatId, userId) {
  const lang = getLang(userId);
  const currentProvider = getUserAiConfig(userId).provider || 'openai';
  const text = t(lang,'ai_select_provider_title') + '\n\n' + t(lang,'ai_select_provider_desc');
  const kb = Object.entries(AI_PROVIDERS).map(([key, p]) => [{
    text: `${key === currentProvider ? '✅ ' : ''}${p.flag} ${p.name} — ${p.defaultModel}`,
    callback_data: `ai_provider_${key}`
  }]);
  kb.push([{ text: t(lang,'back'), callback_data: 'ai_settings' }]);
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showReportsMenu(chatId, userId) {
  const lang = getLang(userId);
  const kb = [
    [{ text: t(lang,'report_survey'), callback_data: 'report_my_surveys' }],
    ...(isAdmin(userId) ? [[{ text: t(lang,'report_bot'), callback_data: 'report_bot_errors' }]] : []),
    [{ text: t(lang,'back'), callback_data: 'back_main' }],
  ];
  return safeSend(chatId, t(lang,'reports_title'), { reply_markup: { inline_keyboard: kb } });
}

async function showSitesMenu(chatId, userId) {
  const lang = getLang(userId);
  const sites = getSurveySites();
  let text = t(lang,'sites_title') + '\n\n';
  if (sites.length === 0) { text += 'لا توجد مواقع.'; }
  else { text += sites.map((s,i) => `${i+1}. <b>${escHtml(s.name)}</b>\n   🔗 ${escHtml(s.url)}${s.notes ? `\n   📝 ${escHtml(s.notes)}` : ''}`).join('\n\n'); }
  const kb = [];
  if (hasPermission(userId, OWNER_ID, 'canSites') || isOwner(userId)) {
    kb.push([{ text: t(lang,'sites_add'), callback_data: 'sites_add' }]);
    if (sites.length > 0) {
      const delRow = sites.slice(0,5).map(s => ({ text: `🗑 ${s.name}`, callback_data: `sites_del_${s.id}` }));
      kb.push(delRow);
    }
  }
  kb.push([{ text: t(lang,'back'), callback_data: 'back_main' }]);
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showAdminMenu(chatId, userId) {
  const lang = getLang(userId);
  const allUsers = getAllUsers();
  const total = Object.keys(allUsers).length;
  const pending = Object.keys(getPendingUsers()).length;
  const text = t(lang,'admin_title') + `\n\n👥 المستخدمون: ${total}${pending > 0 ? `\n⏳ طلبات الانتظار: <b>${pending}</b>` : ''}`;
  const kb = [
    [{ text: t(lang,'admin_users'), callback_data: 'admin_users' }],
    [{ text: `⏳ ${t(lang,'admin_pending')}${pending > 0 ? ` (${pending})` : ''}`, callback_data: 'admin_pending' }],
    [{ text: t(lang,'admin_ai_keys'), callback_data: 'admin_ai_keys' }],
    [{ text: t(lang,'admin_stats'), callback_data: 'admin_stats' }, { text: t(lang,'admin_bot_log'), callback_data: 'admin_bot_log' }],
    [{ text: t(lang,'admin_broadcast'), callback_data: 'admin_broadcast' }],
    [{ text: t(lang,'back'), callback_data: 'back_main' }],
  ];
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

async function showUsersPanel(chatId, userId) {
  const lang = getLang(userId);
  const kb = [
    [{ text: t(lang,'admin_add_user'), callback_data: 'admin_add_user' }],
    [{ text: t(lang,'admin_ban'), callback_data: 'admin_ban_user' }, { text: t(lang,'admin_unban'), callback_data: 'admin_unban_user' }],
    [{ text: t(lang,'admin_set_admin'), callback_data: 'admin_make_admin' }, { text: t(lang,'admin_remove_admin'), callback_data: 'admin_demote' }],
    [{ text: t(lang,'admin_permissions'), callback_data: 'admin_perms' }],
    [{ text: t(lang,'admin_list_users'), callback_data: 'admin_list_users' }],
    [{ text: t(lang,'back'), callback_data: 'admin_back' }],
  ];
  return safeSend(chatId, t(lang,'admin_users'), { reply_markup: { inline_keyboard: kb } });
}

async function showAdminAiKeysMenu(chatId, userId) {
  const lang = getLang(userId);
  const adminKeys = getAdminAiKeys();
  let text = t(lang,'admin_ai_keys_title') + '\n\n';
  for (const [k, p] of Object.entries(AI_PROVIDERS)) {
    const has = !!adminKeys[k];
    text += `${p.flag} ${p.name}: ${has ? '✅ مفعّل' : '❌ غير مضاف'}\n`;
  }
  const kb = Object.entries(AI_PROVIDERS).map(([k, p]) => [{
    text: `${adminKeys[k] ? '🔄' : '➕'} ${p.flag} ${p.name}`,
    callback_data: `admin_ai_set_${k}`
  }]);
  kb.push([{ text: t(lang,'back'), callback_data: 'admin_back' }]);
  return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

// ==================== /start ====================
bot.onText(/\/start/, async (msg) => {
  const userId = msg.from.id;
  const chatId = msg.chat.id;
  const lang = getLang(userId);

  if (isOwner(userId)) {
    const role = getUserRole(userId, OWNER_ID);
    return safeSend(chatId, t(lang,'start_msg', getRoleLabel(lang, role)), { reply_markup: userMainMenu(userId) });
  }

  if (isUserBanned(userId, OWNER_ID)) {
    const user = getUser(userId);
    return safeSend(chatId, user?.banInfo?.reason ? t(lang,'banned_reason', user.banInfo.reason) : t(lang,'banned'));
  }

  const existingUser = getUser(userId);
  if (existingUser) {
    const role = getUserRole(userId, OWNER_ID);
    return safeSend(chatId, t(lang,'start_msg', getRoleLabel(lang, role)), { reply_markup: userMainMenu(userId) });
  }

  // مستخدم جديد - نظام الموافقة
  if (isPendingUser(userId)) {
    return safeSend(chatId, t(lang,'pending_already'));
  }

  const info = {
    userId: String(userId),
    name: [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || 'Unknown',
    username: msg.from.username || '',
  };
  addPendingUser(userId, info);

  const ownerLang = getLang(OWNER_ID);
  const usernameDisplay = info.username ? `@${escHtml(info.username)}` : '-';
  await safeSend(OWNER_ID,
    t(ownerLang, 'admin_new_user_request', escHtml(info.name), info.userId, usernameDisplay),
    {
      reply_markup: { inline_keyboard: [
        [
          { text: `✅ ${t(ownerLang,'approve_btn')}`, callback_data: `user_approve_${userId}` },
          { text: `❌ ${t(ownerLang,'reject_btn')}`, callback_data: `user_reject_${userId}` },
        ]
      ]}
    }
  );
  return safeSend(chatId, t(lang,'pending_msg'));
});

bot.onText(/\/help/, async (msg) => {
  if (!canAccess(msg.from.id) && !isOwner(msg.from.id)) return;
  await safeSend(msg.chat.id, tr(msg.from.id,'help_text'));
});

bot.onText(/\/status/, async (msg) => {
  const userId = msg.from.id;
  if (!canAccess(userId) && !isOwner(userId)) return;
  const active = Object.values(surveys).filter(s => s.userId === userId);
  if (active.length === 0) return safeSend(msg.chat.id, tr(userId,'no_active_survey'));
  const list = active.map(s => `🔗 ${escHtml(s.url)}\n⏱ ${formatElapsed(Date.now()-s.startTime)}`).join('\n\n');
  await safeSend(msg.chat.id, tr(userId,'active_surveys', list));
});

bot.onText(/\/cancel/, async (msg) => {
  const userId = msg.from.id;
  if (!canAccess(userId) && !isOwner(userId)) return;
  const active = Object.values(surveys).filter(s => s.userId === userId);
  if (active.length === 0) return safeSend(msg.chat.id, tr(userId,'no_active_survey'));
  active.forEach(s => { s.cancelled = true; if (s.waitForInput) { s.waitForInput('cancel'); s.waitForInput = null; } });
  await safeSend(msg.chat.id, tr(userId,'survey_cancelled'));
});

// ==================== MESSAGE ROUTER ====================
bot.on('message', async (msg) => {
  const userId = msg.from.id;
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  if (!text || !msg.from || text.startsWith('/')) return;

  // فحص الصلاحية
  if (!canAccess(userId) && !isOwner(userId)) {
    if (isUserBanned(userId, OWNER_ID)) return safeSend(chatId, tr(userId,'banned'));
    if (isPendingUser(userId)) return safeSend(chatId, tr(userId,'pending_already'));
    return safeSend(chatId, tr(userId,'unauthorized'));
  }

  const lang = getLang(userId);

  // حالة انتظار إدخال
  const state = states[userId];
  if (state) return handleState(userId, chatId, text, msg, state);

  // أزرار القائمة الرئيسية
  if (text === t(lang,'menu_solve')) {
    if (!hasPermission(userId, OWNER_ID, 'canSolve') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    states[userId] = { action: 'solve_url' };
    return safeSend(chatId, tr(userId,'send_url'));
  }
  if (text === t(lang,'menu_profile')) {
    if (!hasPermission(userId, OWNER_ID, 'canProfile') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    return showProfileMenu(chatId, userId);
  }
  if (text === t(lang,'menu_accounts')) {
    if (!hasPermission(userId, OWNER_ID, 'canAccounts') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    return showAccountsMenu(chatId, userId);
  }
  if (text === t(lang,'menu_proxy')) {
    if (!hasPermission(userId, OWNER_ID, 'canProxy') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    return showProxyMenu(chatId, userId);
  }
  if (text === t(lang,'menu_settings')) return showSettingsMenu(chatId, userId);
  if (text === t(lang,'menu_reports')) {
    if (!hasPermission(userId, OWNER_ID, 'canReports') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    return showReportsMenu(chatId, userId);
  }
  if (text === t(lang,'menu_sites')) {
    return showSitesMenu(chatId, userId);
  }
  if (text === t(lang,'menu_help')) return safeSend(chatId, tr(userId,'help_text'));
  if (text === t(lang,'menu_admin')) {
    if (!isAdmin(userId)) return safeSend(chatId, tr(userId,'no_permission'));
    return showAdminMenu(chatId, userId);
  }

  // إذا أرسل رابطاً مباشرة
  if (text.startsWith('http://') || text.startsWith('https://')) {
    if (!hasPermission(userId, OWNER_ID, 'canSolve') && !isOwner(userId))
      return safeSend(chatId, tr(userId,'no_permission'));
    return startSurvey(userId, chatId, text);
  }

  return safeSend(chatId, tr(userId,'unknown_command'));
});

// ==================== SURVEY RUNNER ====================
async function startSurvey(userId, chatId, url) {
  if (surveys[userId]) return safeSend(chatId, tr(userId,'survey_active'));

  const settings = getUserSettings(userId);
  const selectedAccId = settings.selectedAccountId;
  const account = selectedAccId ? getAccount(selectedAccId) : null;
  const profile = account ? account.profile : getProfile(userId);
  const proxy = loadProxy();
  const aiConfig = resolveAiConfig(userId);
  const lang = getLang(userId);

  const statusMsg = await safeSend(chatId, tr(userId,'survey_start', url), {
    reply_markup: { inline_keyboard: [[{ text: tr(userId,'cancel_survey_btn'), callback_data: 'cancel_survey_now' }]] }
  });

  const surveyState = { userId, chatId, url, startTime: Date.now(), cancelled: false, waitForInput: null };
  surveys[userId] = surveyState;

  try {
    const result = await solveSurvey({
      url, profile, proxy: proxy?.full, aiConfig,
      solveLanguage: settings.solveLanguage || 'en',
      minTimeMs: (settings.minSurveyTime || 0) * 60000,
      onProgress: async (msg) => {
        if (statusMsg) {
          const elapsed = formatElapsed(Date.now() - surveyState.startTime);
          await bot.editMessageText(tr(userId,'survey_progress', url, msg, elapsed), {
            chat_id: chatId, message_id: statusMsg.message_id, parse_mode: 'HTML',
          }).catch(() => {});
        }
      },
      onCaptcha: async () => {
        await safeSend(chatId, tr(userId,'captcha_detected'), {
          reply_markup: { inline_keyboard: [
            [{ text: tr(userId,'captcha_continue'), callback_data: `captcha_done_${userId}` }],
            [{ text: tr(userId,'captcha_cancel'), callback_data: 'cancel_survey_now' }],
          ]}
        });
        await safeSend(chatId, tr(userId,'captcha_waiting'));
        return new Promise(resolve => { surveyState.waitForInput = resolve; });
      },
      isCancelled: () => surveyState.cancelled,
    });

    logSurveyResult(userId, selectedAccId, url, result);

    if (surveyState.cancelled) {
      await safeSend(chatId, tr(userId,'survey_cancelled'), { reply_markup: userMainMenu(userId) });
    } else if (result.success) {
      await safeSend(chatId, tr(userId,'survey_done', result.finalUrl || url), { reply_markup: userMainMenu(userId) });
    } else {
      const reason = result.error || result.errors?.join(', ') || 'خطأ غير محدد';
      await safeSend(chatId, tr(userId,'survey_failed', escHtml(reason)), { reply_markup: userMainMenu(userId) });
      logError(userId, url, reason);
    }
  } catch (err) {
    logError(userId, url, err.message);
    if (err.message?.startsWith('QUOTA_EXCEEDED')) {
      await safeSend(chatId, tr(userId,'quota_error'), { reply_markup: userMainMenu(userId) });
    } else {
      await safeSend(chatId, tr(userId,'survey_error', escHtml(err.message)), { reply_markup: userMainMenu(userId) });
    }
  } finally {
    delete surveys[userId];
  }
}

// ==================== CALLBACK QUERY ====================
bot.on('callback_query', async (q) => {
  const userId = q.from.id;
  const chatId = q.message.chat.id;
  const data = q.data;
  const lang = getLang(userId);
  await bot.answerCallbackQuery(q.id).catch(() => {});

  // --- نظام الموافقة (يعمل حتى قبل التحقق من الصلاحية) ---
  if (data.startsWith('user_approve_') && isAdmin(userId)) {
    const targetId = data.slice(13);
    if (!getUser(targetId)) setUser(targetId, { role: 'user' });
    removePendingUser(targetId);
    await safeSend(chatId, t(lang,'user_approved_admin', targetId));
    try { await safeSend(parseInt(targetId), t(getLang(targetId),'user_approved')); } catch {}
    return;
  }
  if (data.startsWith('user_reject_') && isAdmin(userId)) {
    const targetId = data.slice(12);
    removePendingUser(targetId);
    await safeSend(chatId, t(lang,'user_rejected_admin', targetId));
    try { await safeSend(parseInt(targetId), t(getLang(targetId),'user_rejected')); } catch {}
    return;
  }

  if (!canAccess(userId) && !isOwner(userId)) return;

  // --- إلغاء الاستبيان ---
  if (data === 'cancel_survey_now') {
    const s = surveys[userId];
    if (s) { s.cancelled = true; if (s.waitForInput) { s.waitForInput('cancel'); s.waitForInput = null; } }
    return safeSend(chatId, tr(userId,'survey_cancelled'));
  }
  if (data.startsWith('captcha_done_')) {
    const targetId = parseInt(data.slice(13));
    const s = surveys[targetId];
    if (s?.waitForInput) { s.waitForInput('continue'); s.waitForInput = null; }
    return;
  }

  // --- Back ---
  if (data === 'back_main') {
    const role = getUserRole(userId, OWNER_ID);
    return safeSend(chatId, t(lang,'start_msg', getRoleLabel(lang, role)), { reply_markup: userMainMenu(userId) });
  }
  if (data === 'admin_back') return showAdminMenu(chatId, userId);
  if (data === 'settings_back') return showSettingsMenu(chatId, userId);
  if (data === 'ai_settings') return showAiSettingsMenu(chatId, userId);

  // --- Profile ---
  if (data === 'profile_edit') {
    const sections = getProfileSections();
    const kb = sections.map((sec, idx) => [{ text: sec, callback_data: `pfsec_${idx}` }]);
    kb.push([{ text: t(lang,'back'), callback_data: 'back_main' }]);
    return safeSend(chatId, t(lang,'profile_select_section'), { reply_markup: { inline_keyboard: kb } });
  }
  if (data.startsWith('pfsec_')) {
    const secIdx = parseInt(data.slice(6));
    const sections = getProfileSections();
    const secName = sections[secIdx];
    if (!secName) return;
    const fields = PROFILE_FIELDS.filter(f => f.section === secName);
    const profile = getProfile(userId) || {};
    const kb = fields.map(f => {
      const val = profile[f.key];
      const label = val ? `✅ ${f.label}` : `○ ${f.label}`;
      const fieldIdx = PROFILE_FIELDS.indexOf(f);
      return [{ text: label, callback_data: `pf_${fieldIdx}` }];
    });
    kb.push([{ text: t(lang,'back'), callback_data: 'profile_edit' }]);
    return safeSend(chatId, `✏️ <b>${escHtml(secName)}</b>`, { reply_markup: { inline_keyboard: kb } });
  }
  if (data.startsWith('pf_') && !data.startsWith('pfv_') && !data.startsWith('pfsec_')) {
    const fieldIdx = parseInt(data.slice(3));
    const field = PROFILE_FIELDS[fieldIdx];
    if (!field) return;
    // FIX: use field.choices (not field.options)
    if (field.choices) {
      const kb = field.choices.map((opt, oi) => [{ text: opt, callback_data: `pfv_${fieldIdx}_${oi}` }]);
      kb.push([{ text: t(lang,'back'), callback_data: 'profile_edit' }]);
      return safeSend(chatId, `اختر قيمة لـ <b>${escHtml(field.label)}</b>:`, { reply_markup: { inline_keyboard: kb } });
    }
    states[userId] = { action: 'profile_set_field', fieldIdx };
    return safeSend(chatId, `✏️ أرسل قيمة لـ <b>${escHtml(field.label)}</b>:`);
  }
  // FIX: pfv uses field_index|option_index format to avoid ambiguity with underscores
  if (data.startsWith('pfv_')) {
    const rest = data.slice(4); // "fieldIdx_optIdx"
    const parts = rest.split('_');
    const fieldIdx = parseInt(parts[0]);
    const optIdx = parseInt(parts[1]);
    const field = PROFILE_FIELDS[fieldIdx];
    if (!field || !field.choices) return;
    const value = field.choices[optIdx];
    if (!value) return;
    const profile = getProfile(userId) || {};
    profile[field.key] = value;
    saveProfile(userId, profile);
    await safeSend(chatId, t(lang,'profile_saved'));
    return showProfileMenu(chatId, userId);
  }
  if (data === 'profile_ai_gen') {
    await safeSend(chatId, t(lang,'profile_ai_generating'));
    try {
      const aiConfig = resolveAiConfig(userId);
      const aiProfile = await generateAIProfile('', aiConfig);
      const current = getProfile(userId) || {};
      saveProfile(userId, { ...current, ...aiProfile });
      await safeSend(chatId, `${t(lang,'profile_ai_done')}\n\n${formatProfileForDisplay(aiProfile)}`);
    } catch (err) {
      if (err.message?.startsWith('QUOTA_EXCEEDED')) await safeSend(chatId, t(lang,'quota_error'));
      else await safeSend(chatId, t(lang,'profile_ai_error', escHtml(err.message)));
    }
    return showProfileMenu(chatId, userId);
  }

  // --- Accounts ---
  if (data === 'acc_add') {
    states[userId] = { action: 'acc_name' };
    return safeSend(chatId, t(lang,'account_name_ask'));
  }
  if (data.startsWith('acc_select_')) {
    const accId = data.slice(11);
    setUserSettings(userId, { selectedAccountId: accId });
    const acc = getAccount(accId);
    await safeSend(chatId, t(lang,'account_selected', escHtml(acc?.name || accId)));
    return showAccountsMenu(chatId, userId);
  }
  if (data.startsWith('acc_del_')) {
    const accId = data.slice(8);
    deleteAccount(accId);
    const s = getUserSettings(userId);
    if (s.selectedAccountId === accId) setUserSettings(userId, { selectedAccountId: null });
    await safeSend(chatId, t(lang,'account_deleted'));
    return showAccountsMenu(chatId, userId);
  }
  if (data.startsWith('acc_ai_')) {
    const accId = data.slice(7);
    const acc = getAccount(accId);
    if (!acc) return;
    await safeSend(chatId, t(lang,'profile_ai_generating'));
    try {
      const aiConfig = resolveAiConfig(userId);
      const aiProfile = await generateAIProfile('', aiConfig);
      acc.profile = aiProfile;
      saveAccount(acc);
      await safeSend(chatId, `${t(lang,'profile_ai_done')}\n\n${formatProfileForDisplay(aiProfile)}`);
    } catch (err) {
      if (err.message?.startsWith('QUOTA_EXCEEDED')) await safeSend(chatId, t(lang,'quota_error'));
      else await safeSend(chatId, t(lang,'profile_ai_error', escHtml(err.message)));
    }
    return showAccountsMenu(chatId, userId);
  }

  // --- Proxy ---
  if (data === 'proxy_add') { states[userId] = { action: 'proxy_input' }; return safeSend(chatId, t(lang,'proxy_ask')); }
  if (data === 'proxy_check') {
    const proxy = loadProxy();
    if (!proxy) return safeSend(chatId, t(lang,'proxy_none'));
    await safeSend(chatId, t(lang,'proxy_checking'));
    const res = await verifyProxy(proxy.full);
    return safeSend(chatId, res.ok ? t(lang,'proxy_ok', res.msg || proxy.full) : t(lang,'proxy_fail', res.error));
  }
  if (data === 'proxy_delete') { clearProxy(); return safeSend(chatId, t(lang,'proxy_deleted')); }

  // --- Settings ---
  if (data === 'set_lang') {
    return safeSend(chatId, '🌐 اختر لغة البوت:', {
      reply_markup: { inline_keyboard: [
        [{ text: t(lang,'lang_ar'), callback_data: 'lang_ar' }, { text: t(lang,'lang_en'), callback_data: 'lang_en' }],
        [{ text: t(lang,'back'), callback_data: 'settings_back' }],
      ]}
    });
  }
  if (data === 'lang_ar') { setUserSettings(userId, { language: 'ar' }); return safeSend(chatId, '✅ اللغة: العربية'); }
  if (data === 'lang_en') { setUserSettings(userId, { language: 'en' }); return safeSend(chatId, '✅ Language: English'); }
  if (data === 'set_solve_lang') {
    return safeSend(chatId, t(lang,'settings_solve_lang') + ':', {
      reply_markup: { inline_keyboard: [
        [{ text: t(lang,'solve_lang_en'), callback_data: 'slang_en' }, { text: t(lang,'solve_lang_ar'), callback_data: 'slang_ar' }],
        [{ text: t(lang,'back'), callback_data: 'settings_back' }],
      ]}
    });
  }
  if (data === 'slang_en') { setUserSettings(userId, { solveLanguage: 'en' }); return safeSend(chatId, '✅ لغة الحل: English'); }
  if (data === 'slang_ar') { setUserSettings(userId, { solveLanguage: 'ar' }); return safeSend(chatId, '✅ لغة الحل: العربية'); }
  if (data === 'set_min_time') { states[userId] = { action: 'set_min_time' }; return safeSend(chatId, t(lang,'settings_min_time_ask')); }

  // --- AI Settings ---
  if (data === 'ai_select_provider') return showAiProviderMenu(chatId, userId);
  if (data.startsWith('ai_provider_')) {
    const provider = data.slice(12);
    if (!AI_PROVIDERS[provider]) return;
    const providerInfo = AI_PROVIDERS[provider];
    setUserAiConfig(userId, { provider, model: providerInfo.defaultModel });
    await safeSend(chatId, t(lang,'ai_provider_changed', providerInfo.flag + ' ' + providerInfo.name));
    return showAiSettingsMenu(chatId, userId);
  }
  if (data === 'ai_key_add') {
    const cfg = resolveAiConfig(userId);
    const providerInfo = AI_PROVIDERS[cfg.provider] || AI_PROVIDERS.openai;
    states[userId] = { action: 'set_ai_key', provider: cfg.provider };
    return safeSend(chatId, t(lang,'ai_key_ask', providerInfo.flag + ' ' + providerInfo.name, providerInfo.keyHint, providerInfo.keyLink), { disable_web_page_preview: true });
  }
  if (data === 'ai_key_del') {
    setUserAiConfig(userId, { apiKey: null });
    await safeSend(chatId, t(lang,'ai_key_deleted'));
    return showAiSettingsMenu(chatId, userId);
  }

  // --- Reports ---
  if (data === 'report_my_surveys') {
    const history = getSurveyHistory(userId, 20);
    if (history.length === 0) return safeSend(chatId, t(lang,'report_empty'));
    let text = `${t(lang,'report_survey_title')}\n\n`;
    history.forEach((r, i) => {
      const status = r.result?.success ? '✅' : '❌';
      text += `${i+1}. ${status} <code>${escHtml((r.url||'').slice(0, 60))}</code>\n`;
      text += `   ⏱ ${new Date(r.time).toLocaleString()} | صفحات: ${r.result?.pages || '?'}\n`;
      if (r.result?.errors?.length > 0) text += `   ⚠️ ${r.result.errors.length} مشكلة\n`;
      text += '\n';
    });
    return safeSend(chatId, text, { reply_markup: { inline_keyboard: [[{ text: t(lang,'back'), callback_data: 'back_main' }]] } });
  }
  if (data === 'report_bot_errors') {
    if (!isAdmin(userId)) return safeSend(chatId, t(lang,'no_permission'));
    const logs = getErrorLog(null, null, 20);
    if (logs.length === 0) return safeSend(chatId, t(lang,'report_empty'));
    let text = `${t(lang,'report_bot_title')}\n\n`;
    logs.forEach((l, i) => { text += `${i+1}. [${l.type}] <code>${l.userId}</code>\n   ${escHtml(l.error.slice(0, 100))}\n   <i>${l.time}</i>\n\n`; });
    return safeSend(chatId, text.slice(0, 4000), { reply_markup: { inline_keyboard: [
      [{ text: t(lang,'report_clear'), callback_data: 'report_clear_all' }],
      [{ text: t(lang,'back'), callback_data: 'back_main' }],
    ]}});
  }
  if (data === 'report_clear_all') {
    if (!isAdmin(userId)) return;
    clearErrorLog();
    return safeSend(chatId, t(lang,'report_cleared'));
  }

  // --- Sites ---
  if (data === 'sites_add') {
    if (!hasPermission(userId, OWNER_ID, 'canSites') && !isOwner(userId)) return safeSend(chatId, t(lang,'no_permission'));
    states[userId] = { action: 'sites_add_name' };
    return safeSend(chatId, t(lang,'sites_ask_name'));
  }
  if (data.startsWith('sites_del_')) {
    if (!hasPermission(userId, OWNER_ID, 'canSites') && !isOwner(userId)) return safeSend(chatId, t(lang,'no_permission'));
    removeSurveySite(data.slice(10));
    await safeSend(chatId, t(lang,'sites_removed'));
    return showSitesMenu(chatId, userId);
  }

  // --- Admin ---
  if (data === 'admin_users') return showUsersPanel(chatId, userId);
  if (data === 'admin_pending') {
    if (!isAdmin(userId)) return;
    const pending = getPendingUsers();
    const list = Object.values(pending);
    if (list.length === 0) return safeSend(chatId, t(lang,'pending_empty'));
    let text = t(lang,'pending_list_title');
    const kb = [];
    list.forEach((u, i) => {
      text += `${i+1}. <b>${escHtml(u.name)}</b> | <code>${u.userId}</code>${u.username ? ` | @${escHtml(u.username)}` : ''}\n`;
      kb.push([
        { text: `✅ ${u.name}`, callback_data: `user_approve_${u.userId}` },
        { text: `❌ رفض`, callback_data: `user_reject_${u.userId}` },
      ]);
    });
    kb.push([{ text: t(lang,'back'), callback_data: 'admin_back' }]);
    return safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
  }
  if (data === 'admin_ai_keys') return showAdminAiKeysMenu(chatId, userId);
  if (data.startsWith('admin_ai_set_')) {
    if (!isAdmin(userId)) return;
    const provider = data.slice(13);
    if (!AI_PROVIDERS[provider]) return;
    const providerInfo = AI_PROVIDERS[provider];
    states[userId] = { action: 'admin_set_ai_key', provider };
    return safeSend(chatId, t(lang,'admin_ai_key_ask', providerInfo.flag + ' ' + providerInfo.name, providerInfo.keyHint, providerInfo.keyLink), { disable_web_page_preview: true });
  }
  if (data === 'admin_add_user') { states[userId] = { action: 'admin_add_user' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_ban_user') { states[userId] = { action: 'admin_ban_userid' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_unban_user') { states[userId] = { action: 'admin_unban_userid' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_make_admin') { states[userId] = { action: 'admin_make_admin' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_demote') { states[userId] = { action: 'admin_demote' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_perms') { states[userId] = { action: 'admin_perms_userid' }; return safeSend(chatId, t(lang,'admin_ask_userid')); }
  if (data === 'admin_broadcast') { states[userId] = { action: 'admin_broadcast' }; return safeSend(chatId, t(lang,'admin_broadcast_ask')); }
  if (data === 'admin_list_users') {
    if (!isAdmin(userId)) return;
    const allUsers = getAllUsers();
    const list = Object.values(allUsers).slice(0, 30);
    let text = `📋 <b>المستخدمون (${list.length}):</b>\n\n`;
    list.forEach(u => {
      const role = u.role || 'user';
      const banned = u.banned ? ' 🚫' : '';
      text += `${role === 'admin' ? '⭐' : '👤'} <code>${u.userId}</code>${banned} — ${role}\n`;
    });
    return safeSend(chatId, text, { reply_markup: { inline_keyboard: [[{ text: t(lang,'back'), callback_data: 'admin_users' }]] } });
  }
  if (data === 'admin_bot_log') {
    if (!isAdmin(userId)) return;
    const logs = getErrorLog(null, null, 30);
    if (logs.length === 0) return safeSend(chatId, t(lang,'report_empty'));
    let text = `${t(lang,'report_bot_title')}\n\n`;
    logs.forEach((l, i) => { text += `${i+1}. [${l.type}] <code>${l.userId}</code> — ${escHtml(l.error.slice(0,120))}\n<i>${l.time}</i>\n\n`; });
    return safeSend(chatId, text.slice(0, 4000), { reply_markup: { inline_keyboard: [[{ text: t(lang,'back'), callback_data: 'admin_back' }]] } });
  }
  if (data === 'admin_stats') {
    if (!isAdmin(userId)) return;
    const allUsers = getAllUsers();
    const total = Object.keys(allUsers).length;
    const admins = Object.values(allUsers).filter(u => u.role === 'admin').length;
    const banned = Object.values(allUsers).filter(u => u.banned).length;
    const pending = Object.keys(getPendingUsers()).length;
    const history = getSurveyHistory(null, 100);
    const successful = history.filter(h => h.result?.success).length;
    return safeSend(chatId, `📊 <b>إحصائيات البوت</b>\n\n👥 المستخدمون: ${total}\n⭐ الأدمن: ${admins}\n🚫 المحظورون: ${banned}\n⏳ انتظار الموافقة: ${pending}\n📋 الاستبيانات المسجلة: ${history.length}\n✅ الناجحة: ${successful}\n🔄 النشطة حالياً: ${Object.keys(surveys).length}`, {
      reply_markup: { inline_keyboard: [[{ text: t(lang,'back'), callback_data: 'admin_back' }]] }
    });
  }

  // --- Permissions panel ---
  if (data.startsWith('perm_toggle_')) {
    const rest = data.slice(12);
    const lastUnderscore = rest.lastIndexOf('_');
    const targetId = rest.slice(0, lastUnderscore);
    const perm = rest.slice(lastUnderscore + 1);
    if (!isAdmin(userId)) return;
    const current = getUserPermissions(targetId, OWNER_ID);
    setUserPermissions(targetId, { [perm]: !current[perm] });
    return showPermPanel(chatId, userId, targetId);
  }
});

async function showPermPanel(chatId, adminId, targetId) {
  const lang = getLang(adminId);
  const perms = getUserPermissions(targetId, OWNER_ID);
  const permKeys = [
    { key: 'canSolve', label: t(lang,'perm_solve') },
    { key: 'canProxy', label: t(lang,'perm_proxy') },
    { key: 'canProfile', label: t(lang,'perm_profile') },
    { key: 'canReports', label: t(lang,'perm_reports') },
    { key: 'canAccounts', label: t(lang,'perm_accounts') },
    { key: 'canSites', label: t(lang,'perm_sites') },
  ];
  const text = `🔧 <b>صلاحيات المستخدم <code>${targetId}</code>:</b>`;
  const kb = permKeys.map(p => [{
    text: `${perms[p.key] ? '✅' : '❌'} ${p.label}`,
    callback_data: `perm_toggle_${targetId}_${p.key}`
  }]);
  kb.push([{ text: t(lang,'back'), callback_data: 'admin_users' }]);
  await safeSend(chatId, text, { reply_markup: { inline_keyboard: kb } });
}

// ==================== STATE HANDLER ====================
async function handleState(userId, chatId, text, msg, state) {
  const lang = getLang(userId);
  delete states[userId];

  switch (state.action) {
    case 'solve_url': {
      if (!text.startsWith('http')) {
        await safeSend(chatId, '❌ الرابط غير صحيح. يجب أن يبدأ بـ http:// أو https://');
        return;
      }
      return startSurvey(userId, chatId, text);
    }
    case 'profile_set_field': {
      const field = PROFILE_FIELDS[state.fieldIdx];
      if (!field) return;
      const profile = getProfile(userId) || {};
      profile[field.key] = text;
      saveProfile(userId, profile);
      await safeSend(chatId, t(lang,'profile_saved'));
      return showProfileMenu(chatId, userId);
    }
    case 'acc_name': {
      const accId = generateAccountId();
      const profile = getProfile(userId) || {};
      saveAccount({ id: accId, userId, name: text, profile: { ...profile }, proxy: null, createdAt: new Date().toISOString() });
      await safeSend(chatId, t(lang,'account_created', escHtml(text)));
      return showAccountsMenu(chatId, userId);
    }
    case 'proxy_input': {
      await safeSend(chatId, t(lang,'proxy_checking'));
      const result = await verifyProxy(text);
      if (result.ok) {
        saveProxy(result.parsed);
        await safeSend(chatId, t(lang,'proxy_ok', result.msg || text));
      } else {
        await safeSend(chatId, t(lang,'proxy_fail', result.error));
      }
      return showProxyMenu(chatId, userId);
    }
    case 'set_min_time': {
      const mins = parseInt(text);
      if (isNaN(mins) || mins < 0) return safeSend(chatId, '❌ رقم غير صحيح، أرسل رقماً صحيحاً.');
      setUserSettings(userId, { minSurveyTime: mins });
      return safeSend(chatId, t(lang,'settings_min_time_saved', mins));
    }
    case 'set_ai_key': {
      const trimmed = text.trim();
      if (trimmed.length < 10) {
        await safeSend(chatId, t(lang,'ai_key_invalid'));
        return showAiSettingsMenu(chatId, userId);
      }
      // FIX: save only the apiKey, preserving provider and model
      setUserAiConfig(userId, { apiKey: trimmed });
      await safeSend(chatId, t(lang,'ai_key_saved'));
      return showAiSettingsMenu(chatId, userId);
    }
    case 'sites_add_name': {
      states[userId] = { action: 'sites_add_url', name: text };
      return safeSend(chatId, t(lang,'sites_ask_url'));
    }
    case 'sites_add_url': {
      states[userId] = { action: 'sites_add_notes', name: state.name, url: text };
      return safeSend(chatId, t(lang,'sites_ask_notes'));
    }
    case 'sites_add_notes': {
      addSurveySite({ name: state.name, url: state.url, notes: text === '-' ? '' : text });
      await safeSend(chatId, t(lang,'sites_added', escHtml(state.name)));
      return showSitesMenu(chatId, userId);
    }
    case 'admin_add_user': {
      if (!isAdmin(userId)) return;
      const targetId = text.trim();
      if (!getUser(targetId)) setUser(targetId, { role: 'user' });
      removePendingUser(targetId);
      return safeSend(chatId, t(lang,'admin_user_added', targetId));
    }
    case 'admin_ban_userid': {
      if (!isAdmin(userId)) return;
      states[userId] = { action: 'admin_ban_reason', targetId: text.trim() };
      return safeSend(chatId, t(lang,'admin_ask_reason'));
    }
    case 'admin_ban_reason': {
      if (!isAdmin(userId)) return;
      banUser(state.targetId, userId, text === '-' ? '' : text, true);
      return safeSend(chatId, t(lang,'admin_user_banned', state.targetId));
    }
    case 'admin_unban_userid': {
      if (!isAdmin(userId)) return;
      unbanUser(text.trim());
      return safeSend(chatId, t(lang,'admin_user_unbanned', text.trim()));
    }
    case 'admin_make_admin': {
      if (!isOwner(userId)) return safeSend(chatId, t(lang,'no_permission'));
      const tid = text.trim();
      setUser(tid, { role: 'admin' });
      return safeSend(chatId, t(lang,'admin_set_admin_done', tid));
    }
    case 'admin_demote': {
      if (!isAdmin(userId)) return;
      const tid = text.trim();
      setUser(tid, { role: 'user' });
      return safeSend(chatId, t(lang,'admin_remove_admin_done', tid));
    }
    case 'admin_perms_userid': {
      if (!isAdmin(userId)) return;
      const tid = text.trim();
      if (!getUser(tid)) setUser(tid, { role: 'user' });
      return showPermPanel(chatId, userId, tid);
    }
    case 'admin_broadcast': {
      if (!isAdmin(userId)) return;
      const allUsers = getAllUsers();
      let sent = 0;
      for (const uid of Object.keys(allUsers)) {
        try { await bot.sendMessage(uid, `📢 ${text}`, { parse_mode: 'HTML' }); sent++; } catch {}
        await new Promise(r => setTimeout(r, 50));
      }
      return safeSend(chatId, t(lang,'admin_broadcast_done', sent));
    }
    case 'admin_set_ai_key': {
      if (!isAdmin(userId)) return;
      const trimmed = text.trim();
      if (trimmed.length < 10) {
        await safeSend(chatId, t(lang,'ai_key_invalid'));
        return showAdminAiKeysMenu(chatId, userId);
      }
      setAdminAiKey(state.provider, trimmed);
      const pInfo = AI_PROVIDERS[state.provider];
      await safeSend(chatId, t(lang,'admin_ai_key_saved', pInfo.flag + ' ' + pInfo.name));
      return showAdminAiKeysMenu(chatId, userId);
    }
    default:
      return safeSend(chatId, tr(userId,'unknown_command'));
  }
}

// ==================== ERROR HANDLING ====================
bot.on('polling_error', (err) => {
  console.error('[polling_error]', err.code, err.message);
  if (err.code !== 'ETELEGRAM') logError(0, '', err.message, 'polling');
});

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('[unhandledRejection]', msg);
  logError(0, '', msg, 'system');
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err.message);
  logError(0, '', err.message, 'system');
});
