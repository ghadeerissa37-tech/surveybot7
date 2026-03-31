import fetch from 'node-fetch';

// ==================== مزودو الذكاء الاصطناعي ====================
export const AI_PROVIDERS = {
  groq: {
    name: 'Groq (مجاني 🆓)',
    flag: '⚡',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768', 'gemma2-9b-it'],
    defaultModel: 'llama-3.3-70b-versatile',
    keyLink: 'https://console.groq.com/keys',
    keyHint: 'gsk_...',
    keyDesc: 'يبدأ بـ gsk_',
    free: true,
  },
  openrouter: {
    name: 'OpenRouter (نماذج مجانية 🆓)',
    flag: '🌐',
    models: [
      'meta-llama/llama-3.1-8b-instruct:free',
      'google/gemma-2-9b-it:free',
      'mistralai/mistral-7b-instruct:free',
      'microsoft/phi-3-mini-128k-instruct:free',
      'deepseek/deepseek-r1:free',
    ],
    defaultModel: 'meta-llama/llama-3.1-8b-instruct:free',
    keyLink: 'https://openrouter.ai/keys',
    keyHint: 'sk-or-...',
    keyDesc: 'يبدأ بـ sk-or-',
    free: true,
  },
  openai: {
    name: 'OpenAI (ChatGPT)',
    flag: '🟢',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-3.5-turbo'],
    defaultModel: 'gpt-4o-mini',
    keyLink: 'https://platform.openai.com/api-keys',
    keyHint: 'sk-...',
    keyDesc: 'يبدأ بـ sk-',
  },
  gemini: {
    name: 'Google Gemini',
    flag: '🔵',
    models: ['gemini-1.5-flash', 'gemini-2.0-flash', 'gemini-1.5-pro'],
    defaultModel: 'gemini-1.5-flash',
    keyLink: 'https://aistudio.google.com/apikey',
    keyHint: 'AIza...',
    keyDesc: 'يبدأ بـ AIza',
  },
  claude: {
    name: 'Anthropic Claude',
    flag: '🟣',
    models: ['claude-3-haiku-20240307', 'claude-3-5-sonnet-20241022', 'claude-3-opus-20240229'],
    defaultModel: 'claude-3-haiku-20240307',
    keyLink: 'https://console.anthropic.com/settings/keys',
    keyHint: 'sk-ant-...',
    keyDesc: 'يبدأ بـ sk-ant-',
  },
  mistral: {
    name: 'Mistral AI',
    flag: '🟠',
    models: ['mistral-small-latest', 'mistral-medium-latest', 'open-mistral-7b'],
    defaultModel: 'mistral-small-latest',
    keyLink: 'https://console.mistral.ai/api-keys/',
    keyHint: 'مفتاح Mistral...',
    keyDesc: 'مفتاح API من Mistral',
  },
  deepseek: {
    name: 'DeepSeek',
    flag: '🔴',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    defaultModel: 'deepseek-chat',
    keyLink: 'https://platform.deepseek.com/api_keys',
    keyHint: 'sk-...',
    keyDesc: 'يبدأ بـ sk-',
  },
};

// ==================== OpenAI-Compatible (OpenAI, Mistral, DeepSeek) ====================
async function callOpenAICompat(baseUrl, apiKey, model, messages, maxTokens, temperature) {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature }),
  });
  if (!res.ok) {
    const errText = await res.text().then(t => t.slice(0, 400));
    if (res.status === 429 || errText.includes('quota') || errText.includes('billing') || errText.includes('insufficient'))
      throw new Error(`QUOTA_EXCEEDED:${errText}`);
    throw new Error(`AI API ${res.status}: ${errText}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

// ==================== Google Gemini ====================
async function callGemini(apiKey, model, messages, maxTokens, temperature) {
  const contents = messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const systemMsg = messages.find(m => m.role === 'system');
  const body = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens, temperature },
  };
  if (systemMsg) body.systemInstruction = { parts: [{ text: systemMsg.content }] };

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  if (!res.ok) {
    const errText = await res.text().then(t => t.slice(0, 400));
    if (res.status === 429 || errText.includes('quota') || errText.includes('RESOURCE_EXHAUSTED'))
      throw new Error(`QUOTA_EXCEEDED:${errText}`);
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
}

// ==================== Anthropic Claude ====================
async function callClaude(apiKey, model, messages, maxTokens, temperature) {
  const systemMsg = messages.find(m => m.role === 'system');
  const chatMessages = messages.filter(m => m.role !== 'system');
  const body = { model, messages: chatMessages, max_tokens: maxTokens, temperature };
  if (systemMsg) body.system = systemMsg.content;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().then(t => t.slice(0, 400));
    if (res.status === 429 || errText.includes('quota') || errText.includes('credit'))
      throw new Error(`QUOTA_EXCEEDED:${errText}`);
    throw new Error(`Claude API ${res.status}: ${errText}`);
  }
  const data = await res.json();
  return data.content?.[0]?.text?.trim() || '';
}

// ==================== callAI الموحّد ====================
async function callAI(messages, maxTokens = 120, temperature = 0.3, aiConfig = null) {
  const provider = aiConfig?.provider || 'openai';
  const model = aiConfig?.model || AI_PROVIDERS[provider]?.defaultModel || 'gpt-4o-mini';
  const apiKey = aiConfig?.apiKey;

  if (!apiKey) throw new Error('No AI API key configured. أضف مفتاحك من الإعدادات.');

  switch (provider) {
    case 'groq':
      return callOpenAICompat('https://api.groq.com/openai/v1', apiKey, model, messages, maxTokens, temperature);
    case 'openrouter':
      return callOpenAICompat('https://openrouter.ai/api/v1', apiKey, model, messages, maxTokens, temperature);
    case 'openai':
      return callOpenAICompat('https://api.openai.com/v1', apiKey, model, messages, maxTokens, temperature);
    case 'gemini':
      return callGemini(apiKey, model, messages, maxTokens, temperature);
    case 'claude':
      return callClaude(apiKey, model, messages, maxTokens, temperature);
    case 'mistral':
      return callOpenAICompat('https://api.mistral.ai/v1', apiKey, model, messages, maxTokens, temperature);
    case 'deepseek':
      return callOpenAICompat('https://api.deepseek.com/v1', apiKey, model, messages, maxTokens, temperature);
    default:
      throw new Error(`Unknown AI provider: ${provider}`);
  }
}

// ==================== بناء ملخص الملف الشخصي ====================
function buildProfileSummary(profile, lang = 'en') {
  if (!profile) return lang === 'en' ? 'No profile data - answer randomly but reasonably' : 'لا توجد بيانات - أجب بشكل عشوائي معقول';
  const fields = {
    age: 'Age', gender: 'Gender', marital_status: 'Marital Status',
    education_level: 'Education Level', employment_status: 'Employment Status',
    country: 'Country', city: 'City', nationality: 'Nationality',
    annual_income_before_tax: 'Annual Income', work_field: 'Work Field',
    profession: 'Profession', family_size: 'Family Size', children_count: 'Number of Children',
    hobbies: 'Hobbies', diet_type: 'Diet Type', phone_type: 'Phone Type',
    health_status: 'Health Status', smokes: 'Smoking', owns_car: 'Owns Car',
    prefers_online: 'Prefers Online Shopping', ethnicity: 'Ethnicity',
    housing: 'Housing Type', pets: 'Pets', income_range: 'Income Range',
    name: 'Name', email: 'Email',
  };
  return Object.entries(fields)
    .filter(([k]) => profile[k])
    .map(([k, label]) => `${label}: ${profile[k]}`)
    .join('\n') || 'Empty profile - answer randomly but reasonably';
}

// ==================== تحليل السؤال ====================
export async function analyzeQuestion(questionText, options, profile, lang = 'en', aiConfig = null) {
  if (!aiConfig?.apiKey) return { type: 'uncertain', answer: null, error: 'No AI key' };

  const profileSummary = buildProfileSummary(profile, lang);
  const hasOptions = options && options.length > 0;

  const prompt = `You are a real human filling out an online survey. Based on the profile below, answer the question naturally.

PROFILE:
${profileSummary}

QUESTION: ${questionText}
${hasOptions ? `OPTIONS:\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : '(open text question)'}

RULES:
- If options exist, reply with ONLY the option number (e.g. "2")
- If open text, reply with a SHORT natural answer (1-10 words)
- If the question is a CAPTCHA or requires human verification, reply: CAPTCHA
- If the question is too ambiguous, reply: UNCERTAIN
- Do NOT explain. Just the answer.

ANSWER:`;

  try {
    const answer = await callAI([{ role: 'user', content: prompt }], 80, 0.25, aiConfig);
    if (/CAPTCHA/i.test(answer)) return { type: 'captcha', answer: null };
    if (/UNCERTAIN/i.test(answer)) return { type: 'uncertain', answer: null };

    const numMatch = answer.match(/^(\d+)/);
    if (numMatch && hasOptions) {
      const idx = parseInt(numMatch[1]) - 1;
      if (idx >= 0 && idx < options.length) return { type: 'choice', answer: options[idx], index: idx };
      return { type: 'choice', answer: options[0], index: 0 };
    }
    return { type: 'text', answer: answer.slice(0, 200) };
  } catch (err) {
    console.error('[analyzeQuestion]', err.message);
    if (err.message.startsWith('QUOTA_EXCEEDED')) throw err;
    if (hasOptions) return { type: 'choice', answer: options[0], index: 0 };
    return { type: 'text', answer: 'N/A' };
  }
}

// ==================== توليد ملف شخصي بالذكاء الاصطناعي ====================
export async function generateAIProfile(hints = '', aiConfig = null) {
  if (!aiConfig?.apiKey) throw new Error('No AI API key configured. أضف مفتاحك من الإعدادات.');

  const prompt = `Generate a realistic, detailed, fictional survey respondent profile in JSON.
The profile should be believable and consistent. Vary demographics naturally.
${hints ? `User hints: ${hints}` : ''}

Return ONLY a JSON object with these fields:
{
  "name": "Full Name",
  "age": 25,
  "gender": "Male/Female",
  "marital_status": "Single/Married/Divorced/Widowed",
  "education_level": "High School/Bachelor/Master/PhD/Some College/Trade School",
  "employment_status": "Employed Full-time/Part-time/Self-Employed/Unemployed/Student/Retired",
  "profession": "Job title",
  "work_field": "Industry sector",
  "country": "Country",
  "city": "City",
  "nationality": "Nationality",
  "ethnicity": "Ethnic background",
  "annual_income_before_tax": "Income range e.g. $30,000 - $45,000",
  "income_range": "Low/Middle/Upper-Middle/High",
  "family_size": 3,
  "children_count": 1,
  "housing": "Own/Rent/With Parents",
  "hobbies": "comma-separated list of 3-5 hobbies",
  "diet_type": "Omnivore/Vegetarian/Vegan/Pescatarian/Halal/Kosher",
  "phone_type": "iPhone/Android/Samsung/Other",
  "health_status": "Excellent/Good/Fair/Poor",
  "smokes": "Yes/No/Former Smoker",
  "owns_car": "Yes/No",
  "pets": "None/Dog/Cat/Multiple Pets",
  "prefers_online": "Yes/No/Sometimes",
  "email": "realistic.email@example.com"
}`;

  const raw = await callAI([{ role: 'user', content: prompt }], 800, 0.9, aiConfig);
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('AI did not return valid JSON');
  return JSON.parse(match[0]);
}

export function isCaptchaElement(elementText, elementType) {
  const keywords = ['captcha', 'recaptcha', 'hcaptcha', 'verify', 'robot', 'human verification'];
  return keywords.some(kw => (elementText + ' ' + elementType).toLowerCase().includes(kw));
}
