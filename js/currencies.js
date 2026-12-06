// Currency list, search, exchange rates and formatting.

// [code, name, countries/keywords...]. Popular currencies first (used as a tie-break).
const RAW = [
  ['USD', 'US Dollar', 'United States', 'USA', 'America', 'Ecuador', 'El Salvador', 'Puerto Rico'],
  ['EUR', 'Euro', 'Europe', 'Eurozone', 'Germany', 'France', 'Italy', 'Spain', 'Netherlands', 'Belgium',
    'Austria', 'Ireland', 'Portugal', 'Finland', 'Greece', 'Croatia', 'Slovakia', 'Slovenia', 'Estonia',
    'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Cyprus', 'Bulgaria', 'Monaco', 'Montenegro', 'Kosovo'],
  ['JPY', 'Japanese Yen', 'Japan'],
  ['GBP', 'British Pound', 'United Kingdom', 'UK', 'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  ['AUD', 'Australian Dollar', 'Australia'],
  ['CAD', 'Canadian Dollar', 'Canada'],
  ['SGD', 'Singapore Dollar', 'Singapore'],
  ['CNY', 'Chinese Yuan', 'China', 'Renminbi', 'RMB'],
  ['HKD', 'Hong Kong Dollar', 'Hong Kong'],
  ['KRW', 'South Korean Won', 'South Korea', 'Korea'],
  ['TWD', 'New Taiwan Dollar', 'Taiwan'],
  ['NZD', 'New Zealand Dollar', 'New Zealand'],
  ['CHF', 'Swiss Franc', 'Switzerland', 'Liechtenstein'],
  ['MYR', 'Malaysian Ringgit', 'Malaysia'],
  ['THB', 'Thai Baht', 'Thailand'],
  ['IDR', 'Indonesian Rupiah', 'Indonesia', 'Bali'],
  ['PHP', 'Philippine Peso', 'Philippines'],
  ['VND', 'Vietnamese Dong', 'Vietnam'],
  ['INR', 'Indian Rupee', 'India'],
  ['PKR', 'Pakistani Rupee', 'Pakistan'],
  ['LKR', 'Sri Lankan Rupee', 'Sri Lanka'],
  ['BDT', 'Bangladeshi Taka', 'Bangladesh'],
  ['NPR', 'Nepalese Rupee', 'Nepal'],
  ['KHR', 'Cambodian Riel', 'Cambodia'],
  ['LAK', 'Lao Kip', 'Laos'],
  ['MMK', 'Myanmar Kyat', 'Myanmar', 'Burma'],
  ['MOP', 'Macanese Pataca', 'Macau', 'Macao'],
  ['MNT', 'Mongolian Tugrik', 'Mongolia'],
  ['BND', 'Brunei Dollar', 'Brunei'],
  ['MVR', 'Maldivian Rufiyaa', 'Maldives'],
  ['FJD', 'Fijian Dollar', 'Fiji'],
  ['XPF', 'CFP Franc', 'French Polynesia', 'Tahiti', 'New Caledonia'],
  ['SEK', 'Swedish Krona', 'Sweden'],
  ['NOK', 'Norwegian Krone', 'Norway'],
  ['DKK', 'Danish Krone', 'Denmark', 'Greenland', 'Faroe Islands'],
  ['ISK', 'Icelandic Krona', 'Iceland'],
  ['PLN', 'Polish Zloty', 'Poland'],
  ['CZK', 'Czech Koruna', 'Czech Republic', 'Czechia'],
  ['HUF', 'Hungarian Forint', 'Hungary'],
  ['RON', 'Romanian Leu', 'Romania'],
  ['RSD', 'Serbian Dinar', 'Serbia'],
  ['UAH', 'Ukrainian Hryvnia', 'Ukraine'],
  ['RUB', 'Russian Ruble', 'Russia'],
  ['TRY', 'Turkish Lira', 'Turkey', 'Türkiye'],
  ['GEL', 'Georgian Lari', 'Georgia'],
  ['AMD', 'Armenian Dram', 'Armenia'],
  ['AZN', 'Azerbaijani Manat', 'Azerbaijan'],
  ['KZT', 'Kazakhstani Tenge', 'Kazakhstan'],
  ['UZS', 'Uzbekistani Som', 'Uzbekistan'],
  ['ILS', 'Israeli New Shekel', 'Israel'],
  ['AED', 'UAE Dirham', 'United Arab Emirates', 'UAE', 'Dubai', 'Abu Dhabi'],
  ['SAR', 'Saudi Riyal', 'Saudi Arabia'],
  ['QAR', 'Qatari Riyal', 'Qatar'],
  ['KWD', 'Kuwaiti Dinar', 'Kuwait'],
  ['BHD', 'Bahraini Dinar', 'Bahrain'],
  ['OMR', 'Omani Rial', 'Oman'],
  ['JOD', 'Jordanian Dinar', 'Jordan'],
  ['EGP', 'Egyptian Pound', 'Egypt'],
  ['MAD', 'Moroccan Dirham', 'Morocco'],
  ['TND', 'Tunisian Dinar', 'Tunisia'],
  ['ZAR', 'South African Rand', 'South Africa'],
  ['NGN', 'Nigerian Naira', 'Nigeria'],
  ['KES', 'Kenyan Shilling', 'Kenya'],
  ['TZS', 'Tanzanian Shilling', 'Tanzania'],
  ['UGX', 'Ugandan Shilling', 'Uganda'],
  ['GHS', 'Ghanaian Cedi', 'Ghana'],
  ['ETB', 'Ethiopian Birr', 'Ethiopia'],
  ['MUR', 'Mauritian Rupee', 'Mauritius'],
  ['XOF', 'West African CFA Franc', 'Senegal', 'Ivory Coast', "Côte d'Ivoire", 'Mali', 'Burkina Faso', 'Benin', 'Togo', 'Niger'],
  ['XAF', 'Central African CFA Franc', 'Cameroon', 'Gabon', 'Chad', 'Congo'],
  ['MXN', 'Mexican Peso', 'Mexico'],
  ['BRL', 'Brazilian Real', 'Brazil'],
  ['ARS', 'Argentine Peso', 'Argentina'],
  ['CLP', 'Chilean Peso', 'Chile'],
  ['COP', 'Colombian Peso', 'Colombia'],
  ['PEN', 'Peruvian Sol', 'Peru'],
  ['UYU', 'Uruguayan Peso', 'Uruguay'],
  ['CRC', 'Costa Rican Colón', 'Costa Rica'],
  ['GTQ', 'Guatemalan Quetzal', 'Guatemala'],
  ['DOP', 'Dominican Peso', 'Dominican Republic'],
  ['JMD', 'Jamaican Dollar', 'Jamaica'],
  ['BSD', 'Bahamian Dollar', 'Bahamas'],
  ['XCD', 'East Caribbean Dollar', 'Antigua', 'Dominica', 'Grenada', 'Saint Lucia', 'St Lucia', 'Saint Kitts', 'Saint Vincent'],
];

export const CURRENCIES = RAW.map(([code, name, ...countries], i) => ({ code, name, countries, rank: i }));
const BY_CODE = new Map(CURRENCIES.map(c => [c.code, c]));
const POPULAR = ['USD', 'EUR', 'JPY', 'GBP', 'AUD', 'SGD', 'CNY'];

export const findCurrency = code => BY_CODE.get(code) || { code, name: code, countries: [], rank: 999 };

const norm = s => String(s).toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();

function score(c, q) {
  const code = c.code.toLowerCase();
  if (code === q) return 100;
  const names = [c.name, ...c.countries].map(norm);
  if (names.some(n => n === q)) return 90;
  if (code.startsWith(q)) return 80;
  if (names.some(n => n.startsWith(q))) return 70;
  if (names.some(n => n.split(/[\s'-]+/).some(w => w.startsWith(q)))) return 60;
  if (names.some(n => n.includes(q))) return 40;
  return 0;
}

// Best `limit` matches. Favourites that match come first.
// `allowed` (optional) limits results to codes we have exchange rates for.
export function searchCurrencies(query, favs = [], limit = 5, allowed = null) {
  const q = norm(query || '');
  const out = [];
  for (const c of CURRENCIES) {
    if (allowed && !allowed(c.code)) continue;
    let s;
    if (q) s = score(c, q);
    else s = favs.includes(c.code) ? 1 : POPULAR.includes(c.code) ? 0.5 - POPULAR.indexOf(c.code) / 100 : 0;
    if (!s) continue;
    if (favs.includes(c.code)) s += 1000;
    out.push([s, c]);
  }
  out.sort((a, b) => b[0] - a[0] || a[1].rank - b[1].rank);
  return out.slice(0, limit).map(x => x[1]);
}

// ---- Exchange rates (free, no key: open.er-api.com). Cached for 6 hours. ----
const RATES_KEY = 'budget.rates';
const RATES_TTL = 6 * 3600 * 1000;

// Last downloaded rates, without using the network (for low data mode).
export function cachedRates() {
  try { return JSON.parse(localStorage.getItem(RATES_KEY) || 'null'); } catch { return null; }
}

export async function loadRates(force = false) {
  const cached = cachedRates();
  if (!force && cached && Date.now() - cached.fetched < RATES_TTL) return cached;
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    const j = await res.json();
    if (j.result !== 'success' || !j.rates) throw new Error('bad rates');
    const data = { rates: j.rates, updated: (j.time_last_update_unix || 0) * 1000, fetched: Date.now() };
    localStorage.setItem(RATES_KEY, JSON.stringify(data));
    return data;
  } catch {
    return cached; // may be null when offline on first visit
  }
}

// Rates are "units per 1 USD".
export function convert(amount, from, to, rates) {
  if (from === to) return amount;
  if (!rates || !rates[from] || !rates[to]) return null;
  return (amount / rates[from]) * rates[to];
}

const fmtCache = new Map();
export function fmt(n, cur) {
  if (n == null || Number.isNaN(n)) return '—';
  let f = fmtCache.get(cur);
  if (!f) {
    try { f = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }); }
    catch { f = { format: v => `${v.toFixed(2)} ${cur}` }; }
    fmtCache.set(cur, f);
  }
  return f.format(n);
}
